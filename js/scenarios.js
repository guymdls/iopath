/*
 * IOPath — AI Workload → NAND I/O Journey Simulator
 * Scenario data (DATA owner). Classic script: assigns window.IOPATH_SCENARIOS.
 *
 * Spec sources checked for every opcode / field / bit / offset / log ID / feature ID:
 *   NVMe Base 2.4 · NVM Command Set 1.3 · NVMe over PCIe Transport 1.4 · NVMe-MI 2.2 · OCP Datacenter NVMe SSD 2.7
 * Items outside those specs are labelled: "Linux kernel", "NVIDIA GDS", "ONFI", "PCIe Base", "vendor FTL".
 *
 * Visual conventions used by every scenario:
 *   - NAND cube = one 4 KiB mapping unit (die 0–3 · block 0–5 · page slot 0–7); PPA text "D1·B2·P3".
 *   - I/O queue pair SQ1/CQ1, 8 visual slots (real queue: 1,024 entries, OCP NVMe-CFG-5).
 *   - BAR0 = 0xFB40_0000, CAP.DSTRD = 0 (OCP NVMe-CFG-9) → SQ1TDBL @ 1008h, CQ1HDBL @ 100Ch.
 *   - SQ1 ring IOVA 0xFFF8_0000 → PA 0x1_2F40_0000; CQ1 ring IOVA 0xFFF7_0000 → PA 0x1_2F3F_0000.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ helpers */
  function L() {
    var out = [];
    for (var i = 0; i < arguments.length; i++) {
      var a = arguments[i];
      if (Array.isArray(a)) { out = out.concat(L.apply(null, a)); } else if (a) { out.push(a); }
    }
    return out;
  }
  var DIES = [0, 1, 2, 3];
  function nset(die, block, page, st, tag) { return { op: 'nand.set', die: die, block: block, page: page, st: st, tag: tag === undefined ? null : tag }; }
  function nfill(die, block, from, to, st, tag) { return { op: 'nand.fill', die: die, block: block, from: from, to: to, st: st, tag: tag === undefined ? null : tag }; }
  function set4(block, page, st, tag) { return DIES.map(function (d) { return nset(d, block, page, st, tag); }); }
  function fill4(block, from, to, st, tag) { return DIES.map(function (d) { return nfill(d, block, from, to, st, tag); }); }
  function erase(die, block) { return { op: 'nand.erase', die: die, block: block }; }
  function erase4(block) { return DIES.map(function (d) { return erase(d, block); }); }
  /* masks: one string per die, one char per page: V = valid, I = invalid, E/- = leave erased */
  function masks(block, rows, tag) {
    var out = [];
    rows.forEach(function (row, die) {
      for (var p = 0; p < row.length; p++) {
        var c = row.charAt(p);
        if (c === 'V') { out.push(nset(die, block, p, 'valid', tag)); }
        else if (c === 'I') { out.push(nset(die, block, p, 'invalid', tag)); }
      }
    });
    return out;
  }
  function sqput(slot, label, color) { var o = { op: 'sq.put', slot: slot, label: label }; if (color) { o.color = color; } return o; }
  function sqclr(slot) { return { op: 'sq.clear', slot: slot }; }
  function cqput(slot, label, phase) { return { op: 'cq.put', slot: slot, label: label, phase: phase }; }
  function cqclr(slot) { return { op: 'cq.clear', slot: slot }; }
  function sqh(v) { return { op: 'sq.head', value: v }; }
  function sqt(v) { return { op: 'sq.tail', value: v }; }
  function cqh(v) { return { op: 'cq.head', value: v }; }
  function cqt(v) { return { op: 'cq.tail', value: v }; }
  function db(reg, v) { return { op: 'db', reg: reg, value: v }; }
  function wput(idx, label, tag) { return { op: 'wbuf.put', idx: idx, label: label, tag: tag || 'host' }; }
  function wclr(idx) { return { op: 'wbuf.clear', idx: idx }; }
  function l2p(lba, ppa, old, note) { var o = { op: 'l2p.set', lba: lba, ppa: ppa }; if (old) { o.old = old; } if (note) { o.note = note; } return o; }
  function l2pr(lba, ppa) { return { op: 'l2p.read', lba: lba, ppa: ppa }; }
  function tlb(iova, pa, hit) { return { op: 'iotlb', iova: iova, pa: pa, hit: hit }; }
  function ruh(r, ru, ptr) { return { op: 'ruh.set', ruh: r, ru: ru, ptr: ptr }; }
  function cnt(key, add) { return { op: 'count', key: key, add: add }; }
  function cset(key, value) { return { op: 'count', key: key, set: value }; }
  function lat(bucket) { return { op: 'latency', bucket: bucket }; }
  function pwr(v) { return { op: 'power', value: v }; }
  function plp(v) { return { op: 'plp', value: v }; }
  function note(t) { return { op: 'note', text: t }; }
  /* queue pair parked at slot n (head == tail == n), doorbells matching */
  function qpark(n) { return [sqh(n), sqt(n), cqh(n), cqt(n), db('SQ1TDBL', n), db('CQ1HDBL', n)]; }

  /* host → SSD and SSD → host hop lists (direct-attached drive) */
  var H2D_MMIO = ['drv', 'cpu', 'rc', 'pcie', 'ssd_bar'];

  var S = [];

  /* ======================================================================
   * 1 · Standard LBA — LLM checkpoint shard write, 16 KiB
   * ==================================================================== */
  S.push({
    id: 'std-write',
    group: 'Standard LBA',
    title: 'Checkpoint Shard Write — Standard LBA (16 KiB)',
    workload: { name: 'LLM training checkpoint save', stack: 'PyTorch DCP → io_uring O_DIRECT → blk-mq → nvme.ko', io: '16 KiB Write · QD1 shown (real: 128 KiB–1 MiB at QD32+)' },
    summary: 'One 16 KiB checkpoint write traced end to end: SQE and PRP List built in host DRAM, doorbell, SQE fetch through the IOMMU, PRP-driven DMA into the power-loss-protected write buffer, early completion, MSI-X, and the background NAND program.',
    accent: '#2563EB',
    init: L(
      qpark(3),
      fill4(0, 0, 4, 'valid', 'host'),
      fill4(1, 0, 7, 'valid', 'host'),
      cset('freeBlocks', 16)
    ),
    steps: [
      {
        id: 'w01', phase: 'Workload',
        title: 'DCP checkpoint writer emits a 16 KiB shard extent',
        actors: ['app'], focus: ['app', 'uring'],
        packets: [{ path: ['app', 'uring'], kind: 'data_w', label: 'shard bytes · 16 KiB' }],
        detail: "PyTorch Distributed Checkpoint (DCP) serializes one tensor shard and hands the bytes to its storage writer; here a custom StorageWriter backend uses io_uring with `O_DIRECT`, so the page cache is bypassed and the user buffer itself becomes the DMA source. `O_DIRECT` needs buffer address, file offset and length aligned to the logical block size (4 KiB). Real checkpoints issue many 128 KiB–1 MiB writes at high queue depth; one 16 KiB write is traced so every hop stays visible.",
        spec: 'Linux kernel · PyTorch DCP',
        fields: [
          { k: 'Buffer (user VA)', v: '0x7F3A_2C40_0000 (2 MiB hugepage, pinned)' },
          { k: 'Length', v: '16,384 B = 4 × 4 KiB logical blocks' },
          { k: 'File offset', v: '0x0000_0002_0040_0000' },
          { k: 'open() flags', v: 'O_WRONLY | O_DIRECT' }
        ],
        ops: [], ms: 2000
      },
      {
        id: 'w02', phase: 'Host Stack',
        title: 'io_uring SQE → VFS maps the file offset to LBA 0x40_2000',
        actors: ['uring', 'blk'], focus: ['app', 'uring', 'blk'],
        packets: [
          { path: ['app', 'uring'], kind: 'sqe', label: 'io_uring SQE · IORING_OP_WRITE (not NVMe)' },
          { path: ['uring', 'blk'], kind: 'map', label: 'bio · sector 0x0201_0000' }
        ],
        detail: "The app fills an `io_uring_sqe` (opcode `IORING_OP_WRITE`, fd, buffer, len 16384, offset) in the shared ring and calls `io_uring_enter()`, or an SQPOLL kernel thread picks it up with no syscall. The filesystem's direct-I/O path (iomap) resolves the file offset to an on-disk extent and builds a bio. The block layer counts in 512 B sectors, so LBA 0x40_2000 of a 4 KiB-formatted namespace is sector 0x0201_0000.",
        spec: 'Linux kernel (io_uring, iomap direct I/O)',
        fields: [
          { k: 'io_uring opcode', v: 'IORING_OP_WRITE' },
          { k: 'user_data', v: '0x0000_0000_0000_0117' },
          { k: 'bio sector', v: '0x0201_0000 (512 B units)' },
          { k: 'Namespace LBA', v: '0x0000_0000_0040_2000 (LBADS = 12 → 4 KiB)' }
        ],
        ops: []
      },
      {
        id: 'w03', phase: 'Host Stack',
        title: 'blk-mq allocates tag 0x027 on this CPU’s hardware queue',
        actors: ['blk', 'drv'], focus: ['blk', 'drv'],
        packets: [{ path: ['blk', 'drv'], kind: 'map', label: 'request · tag 0x027 → hctx 1 → SQ1' }],
        detail: "blk-mq maps the submitting CPU to a hardware context, and nvme.ko creates one I/O SQ/CQ pair per hardware context, so this CPU always submits to SQ1/CQ1 without cross-CPU locking. A driver tag (0x027) from the hctx tag set becomes the low bits of the NVMe Command Identifier; recent kernels add a 4-bit generation counter in CID bits 15:12 to catch stale completions. `nvme_queue_rq()` now owns the request.",
        spec: 'Linux kernel (blk-mq, drivers/nvme/host/pci.c)',
        fields: [
          { k: 'CPU → hctx', v: 'CPU 6 → hctx 1 → SQ1 / CQ1' },
          { k: 'Driver tag', v: '0x027' },
          { k: 'CID', v: '0x3027 (gen 3 · tag 0x027)' },
          { k: 'SQ1 depth', v: '1,024 entries (OCP NVMe-CFG-5: ≥ 1,024)' }
        ],
        ops: []
      },
      {
        id: 'w04', phase: 'Submission',
        title: 'Driver DMA-maps the buffer and writes a PRP List page',
        actors: ['drv', 'iommu', 'dram_prp'], focus: ['drv', 'iommu', 'dram_prp'],
        packets: [
          { path: ['drv', 'cpu', 'iommu'], kind: 'map', label: 'dma_map · IOVA 0xFFE0_0000 (2 MiB)' },
          { path: ['drv', 'cpu', 'dram_prp'], kind: 'map', label: 'PRP List · 3 entries' }
        ],
        detail: "With the IOMMU on, `dma_map_sg()` allocates I/O virtual addresses and installs IOVA→PA entries; because the buffer is one physically contiguous 2 MiB hugepage, a single 2 MiB IOMMU mapping covers it. PRP entries still describe 4 KiB memory pages (CC.MPS = 0): a 16 KiB transfer at offset 0 crosses more than one page boundary, so PRP1 points at page 0 and PRP2 must be a PRP List pointer. The driver takes a page from its DMA pool and writes the three remaining page addresses into it (offset 0 in every entry after the first).",
        spec: 'NVMe Base 2.4 §4.3.1 · Fig 93 (PRP2) · Fig 111',
        fields: [
          { k: 'PRP1', v: '0x0000_0000_FFE0_0000 (page 0)' },
          { k: 'PRP2', v: '0x0000_0000_FFF6_4000 → PRP List' },
          { k: 'PRP List [0..2]', v: '…FFE0_1000 · …FFE0_2000 · …FFE0_3000' },
          { k: 'IOMMU mapping', v: 'IOVA 0xFFE0_0000 → PA 0x0000_0012_4C00_0000 (2 MiB)' },
          { k: 'CC.MPS', v: '0h → 4 KiB memory page' }
        ],
        ops: []
      },
      {
        id: 'w05', phase: 'Submission',
        title: 'nvme.ko writes the 64-byte Write SQE into SQ1 slot 3',
        actors: ['drv', 'dram_sq'], focus: ['drv', 'dram_sq'],
        packets: [{ path: ['drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · CID 0x3027 · OPC 01h · 64 B' }],
        detail: "The driver copies the 64-byte command into the slot at the current SQ1 tail (slot 3). CDW0 carries OPC 01h (Write), PSDT 00b (PRPs) and the CID; CDW10/11 hold the 64-bit SLBA and CDW12 bits 15:00 hold NLB, a 0's-based count, so 3 means four 4 KiB logical blocks. DTYPE (CDW12 bits 23:20) and FUA (bit 30) stay 0.",
        spec: 'NVMe Base 2.4 §4.1.1 · Fig 92–93 · NVM Cmd Set 1.3 §3.3.6 · Fig 70–71',
        fields: [
          { k: 'CDW0', v: '0x3027_0001 (CID 3027h · PSDT 00b · OPC 01h)' },
          { k: 'NSID', v: '0x0000_0001' },
          { k: 'PRP1 / PRP2', v: '0x…FFE0_0000 / 0x…FFF6_4000' },
          { k: 'CDW10–11 SLBA', v: '0x0000_0000_0040_2000' },
          { k: 'CDW12', v: '0x0000_0003 (NLB = 3 → 4 LBAs · FUA 0 · DTYPE 0)' },
          { k: 'Slot address', v: 'IOVA 0xFFF8_00C0 (SQ1 base + 3 × 64)' }
        ],
        ops: [sqput(3, 'W · CID 3027')]
      },
      {
        id: 'w06', phase: 'Doorbell',
        title: 'MMIO write SQ1TDBL = 4 at BAR0 + 1008h',
        actors: ['drv', 'cpu', 'rc', 'pcie', 'ssd_bar'], focus: ['cpu', 'pcie', 'ssd_bar'],
        packets: [{ path: H2D_MMIO, kind: 'doorbell', label: 'MWr 1 DW · SQ1TDBL ← 4' }],
        detail: "After a write barrier orders the SQE store before the MMIO, the driver writes the new tail (4) to the SQ1 Tail Doorbell, a posted PCIe Memory Write to BAR0. The offset is 1000h + (2y × (4 << CAP.DSTRD)) with y = 1, and OCP mandates CAP.DSTRD = 0, giving 1008h. Writing the tail is the act of submission: the controller now knows slot 3 holds a new command.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.1 · Fig 5 · OCP DSSD 2.7 §4.3 NVMe-CFG-9',
        fields: [
          { k: 'Offset', v: '1000h + (2·1 × (4 << 0)) = 1008h' },
          { k: 'MMIO address', v: '0xFB40_1008 (BAR0 = 0xFB40_0000)' },
          { k: 'Value', v: '0x0000_0004 (SQT, bits 15:00)' },
          { k: 'TLP', v: 'MWr · 1 DW · posted' },
          { k: 'CAP.DSTRD', v: '0h (4-byte doorbell stride)' }
        ],
        ops: [sqt(4), db('SQ1TDBL', 4)]
      },
      {
        id: 'w07', phase: 'Fetch',
        title: 'Controller fetches the SQE: 64 B MRd via Root Complex + IOMMU',
        actors: ['ssd_fetch', 'pcie', 'rc', 'iommu', 'dram_sq'], focus: ['ssd_fetch', 'rc', 'iommu', 'dram_sq'],
        packets: [
          { path: ['ssd_fetch', 'pcie', 'rc', 'iommu', 'dram_sq'], kind: 'tlp', label: 'MRd 16 DW · IOVA 0xFFF8_00C0' },
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch'], kind: 'sqe', label: 'CplD · SQE 64 B' }
        ],
        detail: "Arbitration (round-robin by default, OCP NVMe-CFG-1) selects SQ1 and the fetch engine issues a 16-DW Memory Read for SQ1 base + 3 × 64. The ring page's IOTLB entry had been evicted, so the IOMMU walks its page table (miss) and caches IOVA 0xFFF8_0000 → PA 0x1_2F40_0000; the root complex returns the SQE in a Completion-with-Data TLP, and later fetches from this page hit. The controller's internal SQ1 head moves to 4; the host only learns that through SQHD in the CQE.",
        spec: 'NVMe PCIe Transport 1.4 §3.4 · Fig 8 step 3 · NVMe Base 2.4 §3.3.1.2',
        fields: [
          { k: 'TLP', v: 'MRd · Length 16 DW · Requester 41:00.0' },
          { k: 'IOVA → PA', v: '0xFFF8_00C0 → 0x0000_0001_2F40_00C0' },
          { k: 'IOTLB', v: 'miss → page walk → entry filled' },
          { k: 'Arbitration', v: 'Round Robin (OCP NVMe-CFG-1)' },
          { k: 'Internal SQ1 head', v: '3 → 4' }
        ],
        ops: [tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', false), sqh(4)]
      },
      {
        id: 'w08', phase: 'Fetch',
        title: 'Firmware decodes OPC 01h · NSID 1 · SLBA · NLB=3 → 16 KiB',
        actors: ['ssd_fetch', 'ssd_fw'], focus: ['ssd_fetch', 'ssd_fw'],
        packets: [{ path: ['ssd_fetch', 'ssd_fw'], kind: 'sqe', label: 'decode · SQID 1 · CID 0x3027' }],
        detail: "Firmware validates the command: NSID 1 is active, SLBA + NLB stays inside the namespace, and 16 KiB is well under MDTS (OCP requires MDTS of at least 256 KiB). PSDT 00b selects PRPs, and because the transfer spans more than two memory pages, PRP2 is interpreted as a PRP List pointer. A command context keyed by (SQID 1, CID 3027h) is created and the write goes to the DMA engine.",
        spec: 'NVM Cmd Set 1.3 §3.3.6 · Fig 71 · NVMe Base 2.4 Fig 93 · OCP DSSD 2.7 NVMe-CFG-2',
        fields: [
          { k: 'OPC', v: '01h Write (bits 01:00 = 01b → host to controller)' },
          { k: 'LBA range', v: '0x40_2000 – 0x40_2003' },
          { k: 'Transfer size', v: '(NLB + 1) × 4,096 = 16,384 B' },
          { k: 'Data pointer', v: 'PRP1 + PRP List (3 entries)' },
          { k: 'MDTS check', v: 'pass (MDTS ≥ 256 KiB)' }
        ],
        ops: []
      },
      {
        id: 'w09', phase: 'Translate',
        title: 'DMA engine reads 24 B of PRP List; IOTLB miss on the list page',
        actors: ['ssd_dma', 'iommu', 'dram_prp'], focus: ['ssd_dma', 'iommu', 'dram_prp'],
        packets: [
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'dram_prp'], kind: 'tlp', label: 'MRd 6 DW · IOVA 0xFFF6_4000' },
          { path: ['dram_prp', 'iommu', 'rc', 'pcie', 'ssd_dma'], kind: 'map', label: 'CplD · 3 PRP entries' }
        ],
        detail: "The PRP walker fetches only what it needs: 3 entries × 8 B from the list page. That page was just taken from the driver's DMA pool, so the IOMMU misses and walks its page table again. The DMA engine now holds four page addresses, PRP1 plus three list entries, one per 4 KiB of payload.",
        spec: 'NVMe Base 2.4 §4.3.1 · Fig 113',
        fields: [
          { k: 'Request', v: 'MRd 6 DW @ IOVA 0xFFF6_4000' },
          { k: 'Entries', v: 'FFE0_1000h · FFE0_2000h · FFE0_3000h' },
          { k: 'IOTLB', v: 'miss → PA 0x0000_0001_2E11_4000' }
        ],
        ops: [tlb('0x0000_0000_FFF6_4000', '0x0000_0001_2E11_4000', false)]
      },
      {
        id: 'w10', phase: 'DMA',
        title: 'Payload pull: 32 MRd TLPs fetch 16 KiB from the user buffer',
        actors: ['ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], focus: ['ssd_dma', 'rc', 'iommu', 'dram_buf'],
        packets: [
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], kind: 'tlp', label: 'MRd × 32 (MRRS 512 B)' },
          { path: ['dram_buf', 'iommu', 'rc', 'pcie', 'ssd_dma', 'ssd_wbuf'], kind: 'data_w', label: 'CplD × 64 (MPS 256 B) · 16 KiB' }
        ],
        detail: "The DMA engine splits the 16 KiB into Memory Read requests no larger than Max_Read_Request_Size (512 B here), and the root complex answers with completions no larger than Max_Payload_Size (256 B). Page 0 misses in the IOTLB, but because the IOMMU mapped the hugepage with a single 2 MiB entry, pages 1–3 hit that same entry. The payload streams straight into the controller's write buffer.",
        spec: 'NVMe PCIe Transport 1.4 §3.4 · PCIe Base (MRRS / MPS)',
        fields: [
          { k: 'Requests', v: '32 × MRd 512 B' },
          { k: 'Completions', v: '64 × CplD 256 B' },
          { k: 'IOVA → PA', v: '0xFFE0_0000 → 0x0000_0012_4C00_0000 (2 MiB page)' },
          { k: 'IOTLB', v: 'page 0 miss · pages 1–3 hit (same 2 MiB entry)' },
          { k: 'Link', v: 'PCIe Gen5 x4 ≈ 15.75 GB/s per direction' }
        ],
        ops: [
          tlb('0x0000_0000_FFE0_0000', '0x0000_0012_4C00_0000', false),
          tlb('0x0000_0000_FFE0_1000', '0x0000_0012_4C00_1000', true)
        ]
      },
      {
        id: 'w11', phase: 'Buffer',
        title: 'Data lands in the PLP-protected write buffer (cells 0–3)',
        actors: ['ssd_wbuf', 'ssd_plp'], focus: ['ssd_wbuf', 'ssd_plp'],
        packets: [{ path: ['ssd_dma', 'ssd_wbuf'], kind: 'data_w', label: '4 × 4 KiB → cells 0–3' }],
        detail: "The four logical blocks occupy write-buffer cells 0–3 in controller DRAM. Hold-up capacitors guarantee this DRAM can be flushed to NAND if power fails, so OCP treats the cache as non-volatile: all acknowledged data must be protected (PLP-1), the drive reports no volatile write cache, and FUA or Flush must not cost performance (NVMe-IO-3). That guarantee is what lets the completion be posted now, milliseconds before the NAND program finishes.",
        spec: 'OCP DSSD 2.7 §7.8 PLP-1 · §4.5 NVMe-IO-3',
        fields: [
          { k: 'Cells', v: '0–3 ← LBA 0x40_2000 … 0x40_2003' },
          { k: 'Volatile Write Cache', v: 'not present (buffer is power-safe)' },
          { k: 'PLP health check', v: 'every 15 min by default (PLP-7, FID C6h)' }
        ],
        ops: [
          wput(0, 'LBA 40_2000'), wput(1, 'LBA 40_2001'), wput(2, 'LBA 40_2002'), wput(3, 'LBA 40_2003'),
          cnt('hostWriteB', 16384)
        ]
      },
      {
        id: 'w12', phase: 'FTL',
        title: 'FTL stripes PPAs over dies 0–3, updates L2P; old copies invalid',
        actors: ['ssd_ftl', 'ssd_dram', 'nand'], focus: ['ssd_ftl', 'ssd_dram', 'nand'],
        packets: [{ path: ['ssd_ftl', 'ssd_dram'], kind: 'map', label: 'L2P[0x40_2000..03] ← new PPAs' }],
        detail: "The FTL stripes the four 4 KiB mapping units over dies 0–3 at the open block's write pointer (block 0, page 5) so they can be programmed in parallel. The L2P table in SSD DRAM (about 4 B per 4 KiB, roughly 1 GB per TB) is updated and journaled; until the program completes, reads of these LBAs are served from the buffer. These LBAs held the previous checkpoint at D2·B1·P4–P7, which now become invalid garbage for GC to reclaim.",
        spec: 'Vendor FTL (not defined by NVMe)',
        fields: [
          { k: 'LBA 0x40_2000', v: 'D0·B0·P5 (was D2·B1·P4)' },
          { k: 'LBA 0x40_2001', v: 'D1·B0·P5 (was D2·B1·P5)' },
          { k: 'LBA 0x40_2002', v: 'D2·B0·P5 (was D2·B1·P6)' },
          { k: 'LBA 0x40_2003', v: 'D3·B0·P5 (was D2·B1·P7)' },
          { k: 'Invalidated', v: '4 units in block 1 (die 2)' }
        ],
        ops: [
          l2p('0x40_2000', 'D0·B0·P5', 'D2·B1·P4', 'overwrite'),
          l2p('0x40_2001', 'D1·B0·P5', 'D2·B1·P5', 'overwrite'),
          l2p('0x40_2002', 'D2·B0·P5', 'D2·B1·P6', 'overwrite'),
          l2p('0x40_2003', 'D3·B0·P5', 'D2·B1·P7', 'overwrite'),
          nfill(2, 1, 4, 7, 'invalid', 'host')
        ]
      },
      {
        id: 'w13', phase: 'Completion',
        title: 'CQE posted to CQ1 slot 3: SQHD=4 · Phase=1 · Status=0',
        actors: ['ssd_fw', 'ssd_dma', 'dram_cq'], focus: ['ssd_dma', 'iommu', 'dram_cq'],
        packets: [{ path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'MWr 16 B · CQE CID 0x3027 · P=1' }],
        detail: "The controller writes a 16-byte completion entry into the next CQ1 slot with a posted Memory Write. DW2 reports SQID 1 and SQ Head 4, telling the host slot 3 is consumed and reusable; DW3 carries the CID, Status 0 (success) and Phase Tag 1, the inverse of the 0 the host initialised the ring with, which marks the entry as new. The CQ ring page is hot in the IOTLB.",
        spec: 'NVMe Base 2.4 §4.2.1 · Fig 97–99 · §4.2.4',
        fields: [
          { k: 'DW0 / DW1', v: '0x0000_0000 / 0x0000_0000' },
          { k: 'DW2', v: '0x0001_0004 (SQID 1 · SQHD 4)' },
          { k: 'DW3', v: '0x0001_3027 (Status 0 · P 1 · CID 3027h)' },
          { k: 'Address', v: 'IOVA 0xFFF7_0030 (CQ1 base + 3 × 16)' },
          { k: 'IOTLB', v: 'hit' }
        ],
        ops: [
          tlb('0x0000_0000_FFF7_0000', '0x0000_0001_2F3F_0000', true),
          cqput(3, 'CID 3027 ✓ SQHD 4', 1), cqt(4), sqclr(3)
        ]
      },
      {
        id: 'w14', phase: 'Interrupt',
        title: 'MSI-X vector 1: a Memory Write to the CPU’s local APIC',
        actors: ['ssd_dma', 'rc', 'iommu', 'cpu'], focus: ['ssd_dma', 'rc', 'cpu'],
        packets: [{ path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'cpu'], kind: 'irq', label: 'MSI-X · MWr 0xFEE0_2000 ← 0x45' }],
        detail: "CQ1 was created with interrupts enabled and Interrupt Vector 1 (Create I/O CQ CDW11 bits 31:16), so the controller writes MSI-X table entry 1's message data to its message address. An MSI-X message is just a Memory Write TLP into the 0xFEE0_xxxx range; with VT-d interrupt remapping, the IOMMU validates and translates it before the local APIC raises the vector on CPU 6. Interrupt coalescing could merge several completions into one message; it is off here.",
        spec: 'NVMe PCIe Transport 1.4 §3.2 · Fig 7 · §3.5',
        fields: [
          { k: 'Vector', v: 'IV = 1 (CQ1)' },
          { k: 'Message address', v: '0x0000_0000_FEE0_2000 (x86 LAPIC, APIC ID 2)' },
          { k: 'Message data', v: '0x0000_0045' },
          { k: 'Coalescing', v: 'off' }
        ],
        ops: []
      },
      {
        id: 'w15', phase: 'Completion',
        title: 'nvme_irq reaps the CQE and writes CQ1HDBL = 4 (BAR0 + 100Ch)',
        actors: ['cpu', 'drv', 'dram_cq', 'ssd_bar'], focus: ['drv', 'dram_cq', 'ssd_bar'],
        packets: [
          { path: ['dram_cq', 'cpu', 'drv'], kind: 'cqe', label: 'P == 1 ✓ · CID 0x3027 → tag 0x027' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · CQ1HDBL ← 4' }
        ],
        detail: "The handler reads slot 3, sees Phase Tag 1 equal to its expected phase, maps CID 3027h back to tag 0x027 and completes the request; it stops at slot 4, whose phase bit is still 0. It then writes the new head (4) to the CQ1 Head Doorbell at 1000h + ((2y + 1) × (4 << CAP.DSTRD)) = 100Ch, returning the slot to the controller. The expected phase flips to 0 only when the head wraps around the ring.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.2 · Fig 6 · §3.4 steps 7–8',
        fields: [
          { k: 'Offset', v: '1000h + ((2·1 + 1) × 4) = 100Ch' },
          { k: 'MMIO write', v: '0xFB40_100C ← 0x0000_0004' },
          { k: 'SQHD seen', v: '4 → SQ slot 3 reusable' },
          { k: 'Driver', v: 'tag 0x027 → blk_mq_complete_request()' }
        ],
        ops: [cqh(4), db('CQ1HDBL', 4), cqclr(3)]
      },
      {
        id: 'w16', phase: 'Host Stack',
        title: 'io_uring posts res = 16384; the shard write is already durable',
        actors: ['drv', 'blk', 'uring', 'app'], focus: ['blk', 'uring', 'app'],
        packets: [{ path: ['drv', 'blk', 'uring', 'app'], kind: 'cqe', label: 'io_uring CQE · res 16384' }],
        detail: "The block layer ends the bio and io_uring posts an `io_uring_cqe` with `res = 16384` and the original `user_data`. Because the drive's buffer is power-loss protected, this completion already means durable even though NAND has not been programmed yet. Host-visible latency is in the 10–20 µs range.",
        spec: 'Linux kernel (io_uring)',
        fields: [
          { k: 'res', v: '16384' },
          { k: 'user_data', v: '0x0000_0000_0000_0117' },
          { k: 'Latency', v: 'fetch → CQE ≈ 9 µs · app-visible ≈ 14 µs' }
        ],
        ops: []
      },
      {
        id: 'w17', phase: 'NAND',
        title: 'Background: LDPC encode + ONFI multi-plane program on dies 0–3',
        actors: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], focus: ['ssd_ecc', 'ssd_onfi', 'nand'],
        packets: [{ path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'nand', label: '80h…11h / 80h…10h · tPROG ≈ 1.5 ms' }],
        detail: "In the background the controller LDPC-encodes each codeword (parity goes in the page's spare area) and issues ONFI program sequences on four dies at once; a multi-plane program queues plane 0 with 80h…11h and starts both planes with 80h…10h. Real firmware fills a whole multi-plane page stripe from many buffered writes, so these four units share their pages with other data. TLC tPROG is on the order of 1–2 ms per die, overlapped across dies.",
        spec: 'ONFI (outside provided specs) · vendor FTL',
        fields: [
          { k: 'Targets', v: 'D0·B0·P5 · D1·B0·P5 · D2·B0·P5 · D3·B0·P5' },
          { k: 'Parallelism', v: '4 dies × 2 planes' },
          { k: 'Status poll', v: '70h Read Status → FAIL = 0' }
        ],
        ops: set4(0, 5, 'prog', 'host'), ms: 2600
      },
      {
        id: 'w18', phase: 'Telemetry',
        title: 'Program done: pages valid, buffer freed, OCP C0h counts bytes',
        actors: ['nand', 'ssd_wbuf', 'ssd_telem'], focus: ['nand', 'ssd_wbuf', 'ssd_telem'],
        packets: [{ path: ['ssd_onfi', 'ssd_telem'], kind: 'log', label: 'C0h PMUW += 16 KiB' }],
        detail: "Every die reports pass, so the pages become valid, the L2P now points at NAND and write-buffer cells 0–3 are released. OCP C0h Physical Media Units Written (bytes 15:0) counts every byte written to the media, user data and metadata, which is why it can be used to compute write amplification. The OCP Latency Monitor counts only outliers: Active Threshold A defaults to 05h (30 ms), and this write took about 9 µs from fetch to CQE, so no C3h Write bucket counter moves.",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-1 · §4.8.9 LMDATA-5 · §22.2',
        fields: [
          { k: 'C0h SMART-1', v: '+16,384 B (user data; metadata adds more)' },
          { k: 'WAF (this I/O)', v: '1.00' },
          { k: 'C3h Write class', v: '9 µs < Threshold A (30 ms) → no bucket' },
          { k: 'Write buffer', v: 'cells 0–3 released' }
        ],
        ops: L(
          set4(0, 5, 'valid', 'host'),
          wclr('all'),
          cnt('nandWriteB', 16384), cnt('c0hMediaWritten', 16384),
          note('C3h: 9 µs < Threshold A (30 ms) — no Write bucket increment')
        )
      }
    ],
    outcome: [
      { k: 'Host bytes', v: '16 KiB (4 LBAs, NLB = 3)' },
      { k: 'NAND bytes', v: '16 KiB → WAF 1.00' },
      { k: 'Completion latency', v: '≈ 9 µs fetch→CQE (before NAND program)' },
      { k: 'IOMMU', v: '3 IOTLB misses · 2 hits' },
      { k: 'PCIe TLPs', v: '1 doorbell · 1 + 1 + 32 MRd · 1 CQE · 1 MSI-X · 1 CQ doorbell' },
      { k: 'OCP', v: 'C0h PMUW +16 KiB · C3h unchanged (below Threshold A)' }
    ]
  });

  /* ======================================================================
   * 2 · Standard LBA — dataloader random read, 4 KiB
   * ==================================================================== */
  S.push({
    id: 'std-read',
    group: 'Standard LBA',
    title: 'Dataloader Random Read — Standard LBA (4 KiB)',
    workload: { name: 'Training dataloader random sample', stack: 'PyTorch DataLoader → io_uring O_DIRECT → blk-mq → nvme.ko', io: '4 KiB Read · QD1 shown (real: QD64+ random)' },
    summary: 'A single 4 KiB random read: PRP1-only SQE, L2P lookup in SSD DRAM, ONFI page read and tR, LDPC decode, and the data written into host memory with posted TLPs before the CQE.',
    accent: '#2563EB',
    init: L(
      qpark(4),
      fill4(0, 0, 7, 'valid', 'host'),
      fill4(2, 0, 7, 'valid', 'host'),
      cset('freeBlocks', 16)
    ),
    steps: [
      {
        id: 'r01', phase: 'Workload',
        title: 'Dataloader worker draws a random sample → one 4 KiB read',
        actors: ['app'], focus: ['app', 'uring'],
        packets: [{ path: ['app', 'uring'], kind: 'sqe', label: 'io_uring SQE · IORING_OP_READ · 4 KiB' }],
        detail: "A DataLoader worker takes the next index from a shuffling sampler; the sample sits inside a packed shard file, so it becomes one 4 KiB `O_DIRECT` read at a random offset. Small random reads are the classic training I/O pattern, so IOPS and tail latency matter more than bandwidth.",
        spec: 'Linux kernel · PyTorch DataLoader',
        fields: [
          { k: 'Sample', v: 'index 18,402,113 → shard-0731' },
          { k: 'Size', v: '4,096 B' },
          { k: 'Buffer', v: 'IOVA 0xFFD2_7000 (4 KiB-aligned)' }
        ],
        ops: []
      },
      {
        id: 'r02', phase: 'Host Stack',
        title: 'bio for sector 0x518B_E040 → blk-mq tag 0x011 on hctx 1',
        actors: ['uring', 'blk', 'drv'], focus: ['uring', 'blk', 'drv'],
        packets: [
          { path: ['uring', 'blk'], kind: 'map', label: 'bio · sector 0x518B_E040' },
          { path: ['blk', 'drv'], kind: 'map', label: 'request · tag 0x011 → SQ1' }
        ],
        detail: "The filesystem's direct-I/O path maps the file offset to LBA 0x0A31_7C08, which the block layer expresses as 512 B sector 0x518B_E040 (LBA × 8). blk-mq allocates tag 0x011 on the CPU's hardware context, which nvme.ko serves with SQ1/CQ1.",
        spec: 'Linux kernel (iomap direct I/O, blk-mq)',
        fields: [
          { k: 'LBA', v: '0x0000_0000_0A31_7C08' },
          { k: 'bio sector', v: '0x518B_E040 (512 B units)' },
          { k: 'CID', v: '0x1011 (gen 1 · tag 0x011)' }
        ],
        ops: []
      },
      {
        id: 'r03', phase: 'Submission',
        title: 'Read SQE into slot 4: OPC 02h · NLB=0 · PRP1 only',
        actors: ['drv', 'dram_sq'], focus: ['drv', 'dram_sq'],
        packets: [{ path: ['drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · CID 0x1011 · OPC 02h' }],
        detail: "A single 4 KiB memory page starting at offset 0 does not cross a page boundary, so only PRP1 is used; PRP2 is reserved and no PRP List is needed. NLB = 0 is the 0's-based encoding of one logical block. The SQE goes into SQ1 slot 4.",
        spec: 'NVM Cmd Set 1.3 §3.3.4 · Fig 53–54 · NVMe Base 2.4 Fig 93',
        fields: [
          { k: 'CDW0', v: '0x1011_0002 (CID 1011h · PSDT 00b · OPC 02h)' },
          { k: 'NSID', v: '0x0000_0001' },
          { k: 'PRP1', v: '0x0000_0000_FFD2_7000' },
          { k: 'PRP2', v: '0 (reserved — no page crossing)' },
          { k: 'CDW10–11 SLBA', v: '0x0000_0000_0A31_7C08' },
          { k: 'CDW12', v: '0x0000_0000 (NLB = 0 → 1 LBA)' }
        ],
        ops: [sqput(4, 'R · CID 1011')]
      },
      {
        id: 'r04', phase: 'Doorbell',
        title: 'SQ1TDBL ← 5 (MMIO 0xFB40_1008)',
        actors: ['drv', 'cpu', 'rc', 'pcie', 'ssd_bar'], focus: ['cpu', 'pcie', 'ssd_bar'],
        packets: [{ path: H2D_MMIO, kind: 'doorbell', label: 'MWr · SQ1TDBL ← 5' }],
        detail: "The posted doorbell write moves the SQ1 tail from 4 to 5, submitting exactly one command. Same register as before: 1000h + (2 × 1 × (4 << CAP.DSTRD)) = 1008h with CAP.DSTRD = 0.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.1 · Fig 5',
        fields: [
          { k: 'Value', v: '0x0000_0005' },
          { k: 'Commands added', v: '5 − 4 = 1' }
        ],
        ops: [sqt(5), db('SQ1TDBL', 5)]
      },
      {
        id: 'r05', phase: 'Fetch',
        title: 'SQE fetch: 64 B MRd, IOTLB hit on the warm ring page',
        actors: ['ssd_fetch', 'rc', 'iommu', 'dram_sq'], focus: ['ssd_fetch', 'iommu', 'dram_sq'],
        packets: [
          { path: ['ssd_fetch', 'pcie', 'rc', 'iommu', 'dram_sq'], kind: 'tlp', label: 'MRd 16 DW · IOVA 0xFFF8_0100' },
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch'], kind: 'sqe', label: 'CplD · SQE 64 B' }
        ],
        detail: "The fetch engine reads slot 4 (SQ1 base + 4 × 64 = 0xFFF8_0100). The ring page was translated moments ago, so the IOTLB hits and no page walk is needed. The internal SQ head advances to 5.",
        spec: 'NVMe PCIe Transport 1.4 §3.4 · Fig 8',
        fields: [
          { k: 'IOVA → PA', v: '0xFFF8_0100 → 0x0000_0001_2F40_0100' },
          { k: 'IOTLB', v: 'hit' }
        ],
        ops: [tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', true), sqh(5)]
      },
      {
        id: 'r06', phase: 'FTL',
        title: 'L2P lookup in SSD DRAM: LBA 0x0A31_7C08 → D1·B2·P3',
        actors: ['ssd_fw', 'ssd_ftl', 'ssd_dram'], focus: ['ssd_ftl', 'ssd_dram'],
        packets: [
          { path: ['ssd_fetch', 'ssd_fw', 'ssd_ftl'], kind: 'sqe', label: 'decode OPC 02h' },
          { path: ['ssd_ftl', 'ssd_dram', 'ssd_ftl'], kind: 'map', label: 'L2P[0x0A31_7C08] → D1·B2·P3' }
        ],
        detail: "Firmware decodes OPC 02h, first checks the write buffer for a newer copy of the LBA (miss), then reads the 4-byte L2P entry from SSD DRAM: die 1, block 2, page 3, plus the codeword offset inside the physical page. The read is queued to die 1's channel scheduler.",
        spec: 'Vendor FTL (not defined by NVMe)',
        fields: [
          { k: 'Write-buffer check', v: 'miss' },
          { k: 'L2P entry', v: 'D1·B2·P3 (channel 1, die 1)' }
        ],
        ops: [l2pr('0x0A31_7C08', 'D1·B2·P3')]
      },
      {
        id: 'r07', phase: 'NAND',
        title: 'ONFI page read 00h–30h on die 1; tR ≈ 60 µs',
        actors: ['ssd_onfi', 'nand'], focus: ['ssd_onfi', 'nand'],
        packets: [{ path: ['ssd_ftl', 'ssd_onfi', 'nand'], kind: 'nand', label: '00h · 5 addr · 30h → tR' }],
        detail: "The channel controller sends 00h, five address cycles (column, page, block, LUN) and 30h; the die goes busy while it senses the word line into its page register. TLC tR is typically 40–80 µs and dominates a 4 KiB read's latency. Only the needed 4 KiB codeword plus parity is then clocked out over the NV-DDR/Toggle bus.",
        spec: 'ONFI (outside provided specs)',
        fields: [
          { k: 'Command', v: '00h → address ×5 → 30h' },
          { k: 'tR', v: '≈ 60 µs (TLC, typical)' },
          { k: 'Transfer out', v: '4 KiB + parity @ 2,400 MT/s' }
        ],
        ops: [nset(1, 2, 3, 'read', 'host')], ms: 2400
      },
      {
        id: 'r08', phase: 'NAND',
        title: 'LDPC hard decode succeeds (soft-decode retry path standing by)',
        actors: ['nand', 'ssd_onfi', 'ssd_ecc'], focus: ['ssd_onfi', 'ssd_ecc'],
        packets: [{ path: ['nand', 'ssd_onfi', 'ssd_ecc'], kind: 'data_r', label: 'codeword 4 KiB + parity' }],
        detail: "The LDPC decoder fixes the raw bit errors in one hard-decision pass, the common case. If that failed, firmware would escalate: read-retry with shifted read-reference voltages, soft-bit reads feeding soft-decision LDPC, and finally die-level XOR recovery. OCP C0h counts these as Soft ECC Error Count (SMART-7) and XOR Recovery Count (SMART-5).",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-5 · SMART-7',
        fields: [
          { k: 'Decode', v: 'hard-decision · 1 pass' },
          { k: 'Escalation path', v: 'read-retry → soft LDPC → XOR' },
          { k: 'C0h', v: 'Soft ECC Error Count unchanged' }
        ],
        ops: [nset(1, 2, 3, 'valid', 'host'), cnt('c0hMediaRead', 4096)]
      },
      {
        id: 'r09', phase: 'DMA',
        title: 'DMA writes 4 KiB into the host buffer: 16 × MWr 256 B',
        actors: ['ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], focus: ['ssd_dma', 'iommu', 'dram_buf'],
        packets: [{ path: ['ssd_ecc', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], kind: 'data_r', label: 'MWr × 16 · 4 KiB' }],
        detail: "Read data flows controller → host as posted Memory Write TLPs of at most Max_Payload_Size (256 B), so no completions are needed. The IOMMU translates IOVA 0xFFD2_7000; this freshly mapped page misses the IOTLB once. The host CPU is not involved in the copy.",
        spec: 'NVMe PCIe Transport 1.4 §3.4 · PCIe Base (MPS)',
        fields: [
          { k: 'TLPs', v: '16 × MWr 256 B (posted)' },
          { k: 'IOVA → PA', v: '0xFFD2_7000 → 0x0000_0013_0A5E_7000' },
          { k: 'IOTLB', v: 'miss → walk → fill' }
        ],
        ops: [tlb('0x0000_0000_FFD2_7000', '0x0000_0013_0A5E_7000', false), cnt('hostReadB', 4096)]
      },
      {
        id: 'r10', phase: 'Completion',
        title: 'CQE to CQ1 slot 4, ordered behind the data writes',
        actors: ['ssd_dma', 'dram_cq'], focus: ['ssd_dma', 'dram_cq'],
        packets: [{ path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'MWr 16 B · CID 0x1011 · P=1' }],
        detail: "PCIe ordering does not let a posted write pass an earlier posted write on the same path, so the CQE cannot overtake the data: once the host sees the new phase bit, the 4 KiB is already in memory. DW2 = SQID 1 / SQHD 5, DW3 = CID 1011h / P 1 / Status 0.",
        spec: 'NVMe Base 2.4 §4.2.1 · Fig 98–99 · PCIe Base (ordering)',
        fields: [
          { k: 'DW2', v: '0x0001_0005 (SQID 1 · SQHD 5)' },
          { k: 'DW3', v: '0x0001_1011 (Status 0 · P 1 · CID 1011h)' },
          { k: 'Address', v: 'IOVA 0xFFF7_0040 (CQ1 base + 4 × 16)' }
        ],
        ops: [cqput(4, 'CID 1011 ✓ SQHD 5', 1), cqt(5), sqclr(4)]
      },
      {
        id: 'r11', phase: 'Interrupt',
        title: 'MSI-X vector 1 → CPU 6',
        actors: ['ssd_dma', 'rc', 'cpu'], focus: ['rc', 'cpu'],
        packets: [{ path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'cpu'], kind: 'irq', label: 'MSI-X · MWr 0xFEE0_2000 ← 0x45' }],
        detail: "The same vector as CQ1's write path fires; the interrupt-remapping unit in the IOMMU delivers it to CPU 6's local APIC. A polled queue (io_uring IOPOLL) could skip the interrupt entirely and spin on the phase bit instead.",
        spec: 'NVMe PCIe Transport 1.4 §3.5',
        fields: [{ k: 'Vector', v: '1 (CQ1)' }, { k: 'Alternative', v: 'IOPOLL: no interrupt, poll phase bit' }],
        ops: []
      },
      {
        id: 'r12', phase: 'Completion',
        title: 'Driver reaps CQE 4 and writes CQ1HDBL ← 5',
        actors: ['drv', 'dram_cq', 'ssd_bar'], focus: ['drv', 'dram_cq', 'ssd_bar'],
        packets: [
          { path: ['dram_cq', 'cpu', 'drv'], kind: 'cqe', label: 'P == 1 ✓ · CID 0x1011' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · CQ1HDBL ← 5' }
        ],
        detail: "The phase bit matches, CID 1011h maps back to tag 0x011, and the request completes. The CQ1 Head Doorbell (100Ch) is written with 5, freeing slot 4.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.2 · Fig 6',
        fields: [{ k: 'MMIO write', v: '0xFB40_100C ← 0x0000_0005' }],
        ops: [cqh(5), db('CQ1HDBL', 5), cqclr(4)]
      },
      {
        id: 'r13', phase: 'Host Stack',
        title: 'io_uring res = 4096 → sample decoded into the training batch',
        actors: ['blk', 'uring', 'app'], focus: ['uring', 'app'],
        packets: [{ path: ['drv', 'blk', 'uring', 'app'], kind: 'cqe', label: 'io_uring CQE · res 4096' }],
        detail: "io_uring returns `res = 4096`; the worker decodes the sample and collates the batch in pinned host memory, from which the GPU later pulls it with a host-to-device copy (the GPUDirect Storage scenario removes this bounce). Host-visible latency is about 80–100 µs, dominated by tR.",
        spec: 'Linux kernel (io_uring) · PyTorch DataLoader',
        fields: [{ k: 'res', v: '4096' }, { k: 'Latency', v: 'fetch → CQE ≈ 85 µs' }],
        ops: []
      },
      {
        id: 'r14', phase: 'Telemetry',
        title: 'OCP C0h counts media reads; C3h stays quiet below 30 ms',
        actors: ['ssd_telem'], focus: ['ssd_telem'],
        packets: [{ path: ['ssd_ecc', 'ssd_telem'], kind: 'log', label: 'C0h PMUR += 4 KiB' }],
        detail: "C0h Physical Media Units Read (bytes 31:16) grows by the bytes read from the media. The Latency Monitor times each command from SQ fetch to CQE write; 85 µs is far below Active Threshold A (default 05h = 30 ms, and the smallest settable value is 5 ms), so no Read bucket counter changes. C3h is an outlier detector, not a histogram of normal I/O.",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-2 · §4.8.9 LMDATA-5 · §22.2',
        fields: [
          { k: 'C0h SMART-2', v: '+4,096 B' },
          { k: 'C3h Read class', v: '85 µs < Threshold A → no bucket' }
        ],
        ops: [note('C3h: 85 µs < Threshold A (30 ms) — no Read bucket increment')]
      }
    ],
    outcome: [
      { k: 'Host bytes read', v: '4 KiB (NLB = 0)' },
      { k: 'Media bytes read', v: '4 KiB codeword (C0h SMART-2)' },
      { k: 'Latency', v: '≈ 85 µs fetch→CQE (tR dominated)' },
      { k: 'IOMMU', v: '1 hit (SQ ring) · 1 miss (data page)' },
      { k: 'Data pointer', v: 'PRP1 only — no PRP List' },
      { k: 'OCP C3h', v: 'unchanged (below Threshold A)' }
    ]
  });

  /* ======================================================================
   * 3 · Flexible Data Placement (DTYPE = 02h) — 3 AI streams into isolated RUs
   * ==================================================================== */
  S.push({
    id: 'fdp-write',
    group: 'Placement Modes',
    title: 'Flexible Data Placement (DTYPE 02h) — 3 AI Streams into Segregated RUs',
    workload: { name: 'LLM training: checkpoint + KV spill + audit log', stack: 'PyTorch / KV runtime → io_uring → nvme.ko (DTYPE 02h, DSPEC = PID)', io: '3 × 16 KiB Writes · PHNDL 0 / 1 / 2 → RUH 0 / 1 / 2' },
    summary: 'Three concurrent AI host streams share one LBA namespace without mixing on flash: each `OPC 01h` Write carries `CDW12.DTYPE = 02h` and a Placement Identifier in `CDW13.DSPEC`, steering hot checkpoints, medium KV spills, and cold audit logs into separate Reclaim Units.',
    accent: '#7C3AED',
    init: L(
      qpark(1),
      fill4(0, 0, 3, 'valid', 'ruh0'),
      fill4(2, 0, 2, 'valid', 'ruh1'),
      fill4(4, 0, 1, 'valid', 'ruh2'),
      ruh('ruh0', 'RU 0.0 (D0–3·B0)', 'P4'),
      ruh('ruh1', 'RU 0.2 (D0–3·B2)', 'P3'),
      ruh('ruh2', 'RU 0.4 (D0–3·B4)', 'P2'),
      cset('freeBlocks', 12)
    ),
    steps: [
      {
        id: 'f01', phase: 'Workload',
        title: 'Three AI writers with distinct lifetimes share NSID 1',
        actors: ['app'], focus: ['app', 'uring'],
        packets: [{ path: ['app', 'uring'], kind: 'data_w', label: '3 streams · ckpt / kv / audit · 48 KiB' }],
        detail: "An AI training node writes three starkly different data classes to the same NVMe namespace: rolling model checkpoints overwritten every 10 minutes (stream 0), attention KV-cache / embedding spills retained for ~2 hours (stream 1), and append-only training provenance logs kept for weeks (stream 2). At startup the host queried `Get Log Page` `LID 20h` (FDP Configurations) and `LID 21h` (Reclaim Unit Handle Usage), discovering an OCP Single Reclaim Group configuration (`NRG = 1`, `RGIF = 0`, `≥ 8` RUHs, `FDPA.FDPVWC = 0b`).",
        spec: 'NVMe Base 2.4 §5.2.13.1.29–30 · §8.1.12 · OCP DSSD 2.7 §6.1.2 FDPSRG-1..4',
        fields: [
          { k: 'Stream #0 (hot)', v: 'Checkpoint shard · lifetime ~10 min → PHNDL 0' },
          { k: 'Stream #1 (medium)', v: 'Embedding / KV spill · lifetime ~2 h → PHNDL 1' },
          { k: 'Stream #2 (cold)', v: 'Compliance audit log · multi-week → PHNDL 2' },
          { k: 'LID 20h config', v: 'NRG = 1 · RGIF = 0 · NRUH = 8 · FDPVWC = 0b' },
          { k: 'RUH isolation', v: 'RUHT 1h (Initially) or 2h (Persistently Isolated)' }
        ],
        ops: []
      },
      {
        id: 'f02', phase: 'Host Stack',
        title: 'io_uring passes placement hints → 16-bit Placement Identifiers (PID)',
        actors: ['uring', 'blk', 'drv'], focus: ['uring', 'blk', 'drv'],
        packets: [
          { path: ['uring', 'blk'], kind: 'map', label: '3 × 16 KiB bios + write placement hints' },
          { path: ['blk', 'drv'], kind: 'map', label: 'PID 0000h · 0001h · 0002h → SQ1' }
        ],
        detail: "Applications attach placement IDs via `io_uring` passthrough (`IORING_OP_URING_CMD` on `/dev/ngXnY`) or kernel write-lifetime hints mapped to FDP Placement Handles retrieved from `LID 21h`, avoiding separate partitions or filesystems per stream. Because `NRG = 1` and `RGIF = 0` (zero bits reserved for Reclaim Group ID), all 16 bits of the Placement Identifier (`PID`) carry the namespace-scoped Placement Handle (`PHNDL 0000h`, `0001h`, `0002h`).",
        spec: 'NVMe Base 2.4 §5.2.13.1.29 Fig 296–297 · Linux kernel (io_uring / nvme)',
        fields: [
          { k: 'PID format (RGIF=0)', v: 'bits 15:00 = PHNDL (RGID omitted when NRG = 1)' },
          { k: 'Checkpoint PID', v: '0x0000 (PHNDL 0)' },
          { k: 'KV spill PID', v: '0x0001 (PHNDL 1)' },
          { k: 'Audit log PID', v: '0x0002 (PHNDL 2)' }
        ],
        ops: []
      },
      {
        id: 'f03', phase: 'Submission',
        title: 'Driver writes three Write SQEs (DTYPE = 02h, DSPEC = PID) into SQ1 slots 1–3',
        actors: ['drv', 'dram_sq', 'dram_prp'], focus: ['drv', 'dram_sq', 'dram_prp'],
        packets: [
          { path: ['drv', 'cpu', 'dram_prp'], kind: 'map', label: '3 × PRP Lists (4 pages each)' },
          { path: ['drv', 'cpu', 'dram_sq'], kind: 'sqe', label: '3 × SQE · OPC 01h · DTYPE 02h' }
        ],
        detail: "For each 16 KiB `Write (OPC 01h)`, `nvme.ko` sets `CDW12.DTYPE = 02h` (bits `23:20`, Data Placement Directive) and `CDW12.NLB = 3` (4 × 4 KiB blocks), placing the 16-bit `PID` in `CDW13.DSPEC` (bits `31:16`). All three writes address ordinary LBAs inside NSID 1; FDP changes physical media placement without altering LBA semantics or read commands.",
        spec: 'NVM Cmd Set 1.3 §3.3.6 Fig 71–72 · NVMe Base 2.4 §8.1.9 Fig 702',
        fields: [
          { k: 'Slot 1 (CID 4101h)', v: 'SLBA 0x40_3000 · NLB 3 · DTYPE 02h · DSPEC 0000h' },
          { k: 'Slot 2 (CID 4102h)', v: 'SLBA 0x62_9100 · NLB 3 · DTYPE 02h · DSPEC 0001h' },
          { k: 'Slot 3 (CID 4103h)', v: 'SLBA 0x91_0040 · NLB 3 · DTYPE 02h · DSPEC 0002h' },
          { k: 'CDW12', v: '0x0020_0003 (DTYPE = 02h in bits 23:20 · NLB = 3)' },
          { k: 'CDW13', v: 'DSPEC bits 31:16 = 0000h / 0001h / 0002h' }
        ],
        ops: [
          sqput(1, 'W · PID 0 ckpt', '#2563EB'),
          sqput(2, 'W · PID 1 kv', '#7C3AED'),
          sqput(3, 'W · PID 2 log', '#0D9488')
        ]
      },
      {
        id: 'f04', phase: 'Doorbell',
        title: 'Batched doorbell SQ1TDBL ← 4 submits all three tagged writes',
        actors: ['drv', 'cpu', 'rc', 'pcie', 'ssd_bar'], focus: ['cpu', 'pcie', 'ssd_bar'],
        packets: [{ path: H2D_MMIO, kind: 'doorbell', label: 'MWr 1 DW · SQ1TDBL ← 4 (+3 cmds)' }],
        detail: "Using `io_uring` batching (`blk_plug`), the driver rings `SQ1TDBL` (`BAR0 + 1008h`) once after writing all three SQEs, advancing the tail from 1 to 4 in a single posted 4-byte PCIe Memory Write.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.1 · OCP DSSD 2.7 NVMe-CFG-9',
        fields: [
          { k: 'MMIO address', v: '0xFB40_1008 (SQ1TDBL)' },
          { k: 'Tail update', v: '1 → 4 (3 commands submitted in 1 MMIO)' }
        ],
        ops: [sqt(4), db('SQ1TDBL', 4)]
      },
      {
        id: 'f05', phase: 'Fetch',
        title: 'Controller burst-fetches 192 B (3 × SQE) from SQ1 slots 1–3',
        actors: ['ssd_fetch', 'pcie', 'rc', 'iommu', 'dram_sq'], focus: ['ssd_fetch', 'iommu', 'dram_sq'],
        packets: [
          { path: ['ssd_fetch', 'pcie', 'rc', 'iommu', 'dram_sq'], kind: 'tlp', label: 'MRd 48 DW · IOVA 0xFFF8_0040' },
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch'], kind: 'sqe', label: 'CplD · 3 × SQE (192 B)' }
        ],
        detail: "Seeing `tail - head = 3`, `ssd_fetch` issues one 192-byte Memory Read starting at slot 1 (`SQ1 base + 64`). The IOMMU translates the SQ1 ring IOVA and returns all three commands back-to-back, advancing internal `SQ1` head to 4.",
        spec: 'NVMe PCIe Transport 1.4 §3.4 · NVMe Base 2.4 §3.3.1.2',
        fields: [
          { k: 'MRd length', v: '48 DW (192 B = 3 contiguous SQEs)' },
          { k: 'IOVA → PA', v: '0xFFF8_0040 → 0x0000_0001_2F40_0040' },
          { k: 'Internal SQ1 head', v: '1 → 4' }
        ],
        ops: [tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', true), sqh(4)]
      },
      {
        id: 'f06', phase: 'FTL',
        title: 'FDP engine maps PHNDL 0/1/2 → RUH 0/1/2 → three active Reclaim Units',
        actors: ['ssd_fw', 'ssd_fdp'], focus: ['ssd_fw', 'ssd_fdp'],
        packets: [
          { path: ['ssd_fetch', 'ssd_fw', 'ssd_fdp'], kind: 'map', label: 'DTYPE 02h · PHNDL 0, 1, 2' }
        ],
        detail: "Firmware sees Data Placement enabled on NSID 1 with `DTYPE = 02h` and hands `DSPEC` to `ssd_fdp`. Each namespace maintains a Placement Handle → Reclaim Unit Handle table (`PHNDL 0 → RUH 0`, `PHNDL 1 → RUH 1`, `PHNDL 2 → RUH 2`), and each RUH references its own open physical Reclaim Unit (`RU 0.0` on block 0, `RU 0.2` on block 2, `RU 0.4` on block 4). Per NVMe Base `§8.1.12`, an out-of-range `PID` never aborts a write—it falls back to a default RUH and records a host event in `LID 23h` if enabled.",
        spec: 'NVMe Base 2.4 §8.1.12 · §5.2.13.1.32 (LID 23h)',
        fields: [
          { k: 'PHNDL 0 → RUH 0', v: 'RU 0.0 (superblock D0–3·B0, write ptr P4)' },
          { k: 'PHNDL 1 → RUH 1', v: 'RU 0.2 (superblock D0–3·B2, write ptr P3)' },
          { k: 'PHNDL 2 → RUH 2', v: 'RU 0.4 (superblock D0–3·B4, write ptr P2)' },
          { k: 'Invalid PID policy', v: 'non-fatal fallback + LID 23h Host FDP Event' }
        ],
        ops: []
      },
      {
        id: 'f07', phase: 'DMA',
        title: 'DMA pulls 48 KiB across three host buffers into tagged write-buffer cells',
        actors: ['ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf', 'ssd_wbuf'], focus: ['ssd_dma', 'iommu', 'dram_buf', 'ssd_wbuf'],
        packets: [
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], kind: 'tlp', label: 'MRd · 3 × 16 KiB payloads' },
          { path: ['dram_buf', 'iommu', 'rc', 'pcie', 'ssd_dma', 'ssd_wbuf'], kind: 'data_w', label: '48 KiB → cells 0–5 (tagged ruh0/1/2)' }
        ],
        detail: "`ssd_dma` walks the three PRP Lists, translates each source buffer IOVA through `iommu`, and stages the payloads in PLP-protected `ssd_wbuf` while preserving each command's `RUH` tag so write-buffer coalescing never merges data across different Reclaim Unit Handles.",
        spec: 'NVMe Base 2.4 §8.1.12 · OCP DSSD 2.7 §6.1.2 FDPSRG-3',
        fields: [
          { k: 'Total DMA pull', v: '49,152 B (3 × 16 KiB)' },
          { k: 'Buffer cells 0–1', v: 'Stream #0 ckpt (8 KiB/cell shown · tag ruh0)' },
          { k: 'Buffer cells 2–3', v: 'Stream #1 kv spill (tag ruh1)' },
          { k: 'Buffer cells 4–5', v: 'Stream #2 audit log (tag ruh2)' }
        ],
        ops: [
          tlb('0x0000_0000_FFE1_0000', '0x0000_0012_5000_0000', false),
          tlb('0x0000_0000_FFE4_0000', '0x0000_0012_5400_0000', false),
          tlb('0x0000_0000_FFE8_0000', '0x0000_0012_5800_0000', false),
          wput(0, 'ckpt 40_3000..01', 'ruh0'), wput(1, 'ckpt 40_3002..03', 'ruh0'),
          wput(2, 'kv 62_9100..01', 'ruh1'), wput(3, 'kv 62_9102..03', 'ruh1'),
          wput(4, 'log 91_0040..41', 'ruh2'), wput(5, 'log 91_0042..43', 'ruh2'),
          cnt('hostWriteB', 49152)
        ]
      },
      {
        id: 'f08', phase: 'FTL',
        title: 'FTL allocates PPAs from three separate Reclaim Units and updates L2P',
        actors: ['ssd_fdp', 'ssd_ftl', 'ssd_dram'], focus: ['ssd_fdp', 'ssd_ftl', 'ssd_dram'],
        packets: [
          { path: ['ssd_fdp', 'ssd_ftl', 'ssd_dram'], kind: 'map', label: 'L2P + RUH write pointers advance' }
        ],
        detail: "Instead of funnelling all three commands into one shared superblock, `ssd_ftl` advances three independent Reclaim Unit write pointers: `RU 0.0` allocates `D0–3·B0·P4` for the checkpoint, `RU 0.2` allocates `D0–3·B2·P3` for the KV spill, and `RU 0.4` allocates `D0–3·B4·P2` for the audit log. All 12 LBAs still live in the same unified `ssd_dram` L2P table, so readers need zero FDP awareness.",
        spec: 'NVMe Base 2.4 §8.1.12 · Vendor FTL',
        fields: [
          { k: 'RUH 0 allocation', v: '0x40_3000..03 → D0–3·B0·P4 (ptr P4 → P5)' },
          { k: 'RUH 1 allocation', v: '0x62_9100..03 → D0–3·B2·P3 (ptr P3 → P4)' },
          { k: 'RUH 2 allocation', v: '0x91_0040..43 → D0–3·B4·P2 (ptr P2 → P3)' }
        ],
        ops: [
          l2p('0x40_3000..03', 'D0–3·B0·P4', null, 'PHNDL 0 → RUH 0 (RU 0.0)'),
          l2p('0x62_9100..03', 'D0–3·B2·P3', null, 'PHNDL 1 → RUH 1 (RU 0.2)'),
          l2p('0x91_0040..43', 'D0–3·B4·P2', null, 'PHNDL 2 → RUH 2 (RU 0.4)'),
          ruh('ruh0', 'RU 0.0 (D0–3·B0)', 'P5'),
          ruh('ruh1', 'RU 0.2 (D0–3·B2)', 'P4'),
          ruh('ruh2', 'RU 0.4 (D0–3·B4)', 'P3')
        ]
      },
      {
        id: 'f09', phase: 'Completion',
        title: 'Controller posts three CQEs to CQ1 slots 1–3 and raises MSI-X',
        actors: ['ssd_fw', 'ssd_dma', 'dram_cq', 'cpu'], focus: ['ssd_dma', 'dram_cq', 'cpu'],
        packets: [
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: '3 × CQE · CID 4101..4103 · P=1' },
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'cpu'], kind: 'irq', label: 'MSI-X · vector 1 (coalesced)' }
        ],
        detail: "Because `ssd_wbuf` is backed by `ssd_plp` (`FDPA.FDPVWC = 0b`), the controller posts all three 16-byte CQEs (`SQHD = 4`, `Phase = 1`, `Status = 00h`) to `CQ1` slots 1–3 and delivers a single coalesced MSI-X interrupt to `cpu`.",
        spec: 'NVMe Base 2.4 §4.2.1 · NVMe PCIe Transport 1.4 §3.5',
        fields: [
          { k: 'CQ1 slots 1..3', v: 'CID 4101h, 4102h, 4103h · SQHD = 4 · P = 1' },
          { k: 'Interrupts', v: '1 MSI-X message covers all 3 completions' }
        ],
        ops: [
          cqput(1, 'CID 4101 ✓ RUH0', 1),
          cqput(2, 'CID 4102 ✓ RUH1', 1),
          cqput(3, 'CID 4103 ✓ RUH2', 1),
          cqt(4), sqclr(1), sqclr(2), sqclr(3)
        ]
      },
      {
        id: 'f10', phase: 'Host Stack',
        title: 'Driver reaps 3 CQEs with one CQ1HDBL ← 4 write; io_uring completes',
        actors: ['cpu', 'drv', 'dram_cq', 'ssd_bar', 'uring', 'app'], focus: ['app', 'uring', 'drv', 'dram_cq'],
        packets: [
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · CQ1HDBL ← 4' },
          { path: ['drv', 'blk', 'uring', 'app'], kind: 'cqe', label: '3 × io_uring CQE · res 16384' }
        ],
        detail: "`nvme_irq` scans `CQ1` slots 1–3 while `P == 1`, stops at slot 4 (`P == 0`), writes `CQ1HDBL = 4` (`BAR0 + 100Ch`) once, and completes all three `io_uring` requests back to the checkpoint, KV-spill, and audit-log tasks.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.2',
        fields: [
          { k: 'MMIO write', v: '0xFB40_100C ← 0x0000_0004 (3 CQEs freed)' },
          { k: 'io_uring', v: '3 × res = 16,384 B durable' }
        ],
        ops: [cqh(4), db('CQ1HDBL', 4), cqclr(1), cqclr(2), cqclr(3)]
      },
      {
        id: 'f11', phase: 'NAND',
        title: 'ONFI programs segregated Reclaim Units B0 (ruh0), B2 (ruh1), B4 (ruh2)',
        actors: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], focus: ['ssd_ecc', 'ssd_onfi', 'nand'],
        packets: [{ path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'nand', label: '80h…10h · B0·P4 / B2·P3 / B4·P2' }],
        detail: "`ssd_ecc` appends LDPC parity and `ssd_onfi` programs each stream into its dedicated physical superblock: hot checkpoints in `B0·P4`, medium KV spills in `B2·P3`, and cold audit records in `B4·P2`. No erase block ever mixes short-lived and long-lived pages.",
        spec: 'NVMe Base 2.4 §8.1.12 · ONFI',
        fields: [
          { k: 'RU 0.0 (B0·P4)', v: '4 × 4 KiB · tag ruh0 (checkpoint)' },
          { k: 'RU 0.2 (B2·P3)', v: '4 × 4 KiB · tag ruh1 (KV spill)' },
          { k: 'RU 0.4 (B4·P2)', v: '4 × 4 KiB · tag ruh2 (audit log)' }
        ],
        ops: L(
          set4(0, 4, 'prog', 'ruh0'),
          set4(2, 3, 'prog', 'ruh1'),
          set4(4, 2, 'prog', 'ruh2')
        ), ms: 2500
      },
      {
        id: 'f12', phase: 'Telemetry',
        title: 'FDP Statistics Log LID 22h updates HBMW & MBMW (WAF = 1.00)',
        actors: ['nand', 'ssd_wbuf', 'ssd_fdp', 'ssd_telem'], focus: ['ssd_fdp', 'ssd_telem', 'nand'],
        packets: [{ path: ['ssd_fdp', 'ssd_telem'], kind: 'log', label: 'LID 22h · HBMW +48 KiB · MBMW +48 KiB' }],
        detail: "All 12 mapping units commit as valid and `ssd_wbuf` releases cells 0–5. `Get Log Page` `LID 22h` (FDP Statistics, Fig 300) tracks `Host Bytes with Metadata Written (HBMW)` in bytes `15:00` and `Media Bytes with Metadata Written (MBMW)` in bytes `31:16` across the Endurance Group, giving fleet operators a standard NVMe `MBMW / HBMW` WAF gauge alongside OCP `LID C0h` `SMART-1`.",
        spec: 'NVMe Base 2.4 §5.2.13.1.31 Fig 300 (LID 22h) · OCP DSSD 2.7 SMART-1',
        fields: [
          { k: 'LID 22h [15:00] HBMW', v: '+49,152 B (host user data written)' },
          { k: 'LID 22h [31:16] MBMW', v: '+49,152 B (host + internal GC writes)' },
          { k: 'Endurance Group WAF', v: 'MBMW / HBMW = 1.00' },
          { k: 'LID 23h FDP Events', v: '0 warnings (all PIDs valid, RUs have space)' }
        ],
        ops: L(
          set4(0, 4, 'valid', 'ruh0'),
          set4(2, 3, 'valid', 'ruh1'),
          set4(4, 2, 'valid', 'ruh2'),
          wclr('all'),
          cnt('nandWriteB', 49152), cnt('c0hMediaWritten', 49152),
          note('LID 22h: HBMW = MBMW = 48 KiB (3 streams physically isolated across B0, B2, B4)')
        )
      }
    ],
    outcome: [
      { k: 'Host / NAND bytes', v: '48 KiB / 48 KiB → WAF 1.00' },
      { k: 'Directive encoding', v: 'CDW12.DTYPE = 02h · CDW13.DSPEC = PHNDL 0, 1, 2' },
      { k: 'Physical isolation', v: 'RU 0.0 (B0 ckpt) · RU 0.2 (B2 kv) · RU 0.4 (B4 log)' },
      { k: 'OCP FDP profile', v: '§6.1.2 Single Reclaim Group (NRG = 1, ≥ 8 RUHs)' },
      { k: 'FDP logs', v: 'LID 20h Config · 21h Usage · 22h Stats · 23h Events' }
    ]
  });

  /* ======================================================================
   * 4 · Zoned Namespaces (CSI = 02h) — Zone Append (7Dh) & Zone Reset (79h)
   * ==================================================================== */
  S.push({
    id: 'zns-append',
    group: 'Placement Modes',
    title: 'Zoned Namespaces (CSI 02h) — Zone Append (7Dh) & Zone Reset',
    workload: { name: 'Distributed checkpoint & WAL log engine', stack: 'ZNS storage engine → io_uring_cmd (/dev/ng0n2) → NVMe ZNS (CSI 02h)', io: '16 KiB Zone Append (7Dh) + Zone Mgmt Send Reset (79h / 04h)' },
    summary: 'Writers append concurrently to a sequential zone using `Zone Append (OPC 7Dh)` with `ZSLBA` (receiving the controller-assigned `ALBA` in `CQE DW0–1`), then reclaim an expired zone in one `Zone Management Send (79h, ZSA = 04h)` flash erase with zero FTL GC and minimal L2P DRAM.',
    accent: '#0D9488',
    init: L(
      qpark(2),
      fill4(0, 0, 7, 'valid', 'ruh0'),
      fill4(1, 0, 5, 'valid', 'host'),
      cset('freeBlocks', 16)
    ),
    steps: [
      {
        id: 'z01', phase: 'Workload',
        title: 'Parallel WAL / checkpoint workers append to Zone 1 without a WP lock',
        actors: ['app', 'uring'], focus: ['app', 'uring'],
        packets: [{ path: ['app', 'uring'], kind: 'data_w', label: '16 KiB WAL record → Zone 1 (ZSLBA 0x1_0000)' }],
        detail: "Namespace 2 belongs to the Zoned Namespace Command Set (`CSI = 02h`), dividing LBA space into fixed-size zones aligned to NAND erase-block stripes: Zone 0 (`ZSLBA = 0x0000_0000`, `D0–3·B0`) is `Full (ZSF)` with an older checkpoint, while Zone 1 (`ZSLBA = 0x0001_0000`, `D0–3·B1`) is `Implicitly Opened (ZSIO)` at write pointer `WP = 0x0001_0018`. Using `Zone Append`, multiple host threads queue concurrent writes to Zone 1 without serializing on a host write-pointer lock.",
        spec: 'NVMe ZNS Cmd Set 1.2 (CSI = 02h · Zone State Machine)',
        fields: [
          { k: 'CSI / NSID', v: '02h (Zoned Namespace Cmd Set) · NSID 2' },
          { k: 'Zone 0 (B0)', v: 'ZSLBA 0x0000_0000 · State ZSF (Full, old ckpt)' },
          { k: 'Zone 1 (B1)', v: 'ZSLBA 0x0001_0000 · State ZSIO · WP 0x0001_0018' },
          { k: 'ZSZE / ZCAP', v: '0x1_0000 stride · 32 mapping units shown per zone' }
        ],
        ops: []
      },
      {
        id: 'z02', phase: 'Submission',
        title: 'Driver writes Zone Append (OPC 7Dh) SQE specifying ZSLBA, not WP',
        actors: ['uring', 'drv', 'dram_sq', 'dram_prp'], focus: ['drv', 'dram_sq', 'dram_prp'],
        packets: [
          { path: ['uring', 'drv'], kind: 'sqe', label: 'io_uring_cmd · NVME_URING_CMD_IO' },
          { path: ['drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · OPC 7Dh · ZSLBA 0x1_0000 · NLB 3' }
        ],
        detail: "Unlike a conventional `Write (01h)` that must name the exact target `SLBA` (and fails with `Invalid Write` if out-of-order at `QD > 1`), `Zone Append (OPC 7Dh)` places the zone's base address `ZSLBA = 0x0001_0000` in `CDW10–11` and `NLB = 3` (16 KiB) in `CDW12` bits `15:00`. `PRP1` and a 3-entry `PRP List` in `dram_prp` describe the four 4 KiB buffer pages.",
        spec: 'NVMe ZNS Cmd Set 1.2 (OPC 7Dh Zone Append · CDW10–12)',
        fields: [
          { k: 'CDW0', v: '0x2204_007D (CID 2204h · PSDT 00b · OPC 7Dh)' },
          { k: 'NSID', v: '0x0000_0002 (CSI = 02h)' },
          { k: 'CDW10–11 ZSLBA', v: '0x0000_0000_0001_0000 (zone start, NOT target LBA)' },
          { k: 'CDW12', v: '0x0000_0003 (NLB = 3 → 4 LBAs · PIR/FUA = 0)' },
          { k: 'PRP1 / PRP2', v: '0x…FF80_0000 / 0x…FFF6_5000 (PRP List)' }
        ],
        ops: [sqput(2, 'ZA 7Dh · Z1', '#0D9488')]
      },
      {
        id: 'z03', phase: 'Doorbell',
        title: 'MMIO write SQ1TDBL ← 3 rings BAR0 + 1008h',
        actors: ['drv', 'cpu', 'rc', 'pcie', 'ssd_bar'], focus: ['cpu', 'pcie', 'ssd_bar'],
        packets: [{ path: H2D_MMIO, kind: 'doorbell', label: 'MWr · SQ1TDBL ← 3' }],
        detail: "A posted 1-DW MMIO store updates `SQ1TDBL` from 2 to 3, notifying the controller that slot 2 holds a new ZNS command.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.1',
        fields: [
          { k: 'Register', v: 'SQ1TDBL @ BAR0 + 1008h' },
          { k: 'Value', v: '0x0000_0003' }
        ],
        ops: [sqt(3), db('SQ1TDBL', 3)]
      },
      {
        id: 'z04', phase: 'Fetch',
        title: 'Controller fetches OPC 7Dh SQE and checks Zone 1 state & ZCAP',
        actors: ['ssd_fetch', 'ssd_fw', 'iommu', 'dram_sq'], focus: ['ssd_fetch', 'ssd_fw', 'dram_sq'],
        packets: [
          { path: ['ssd_fetch', 'pcie', 'rc', 'iommu', 'dram_sq'], kind: 'tlp', label: 'MRd 16 DW · slot 2' },
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch', 'ssd_fw'], kind: 'sqe', label: 'CplD · OPC 7Dh → validate Z1' }
        ],
        detail: "`ssd_fetch` reads the 64-byte SQE (`sqh = 3`) and `ssd_fw` validates ZNS rules: `ZSLBA` is aligned to `ZSZE`, Zone 1 is in an append-eligible state (`ZSE`, `ZSIO`, or `ZSEO`), the transfer is within `ZASL` (Zone Append Size Limit), and `WP + 4` does not exceed `ZSLBA + ZCAP` (otherwise status `Zone Boundary Error B8h` or `Zone Is Full B9h` would return).",
        spec: 'NVMe ZNS Cmd Set 1.2 (Zone Append validation · status B8h/B9h)',
        fields: [
          { k: 'Zone state', v: 'ZSIO (Implicitly Opened) · Active resource ok' },
          { k: 'Capacity check', v: 'WP offset 24 + 4 ≤ ZCAP (32) → pass' },
          { k: 'ZASL check', v: '16 KiB ≤ ZASL (256 KiB)' }
        ],
        ops: [tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', true), sqh(3)]
      },
      {
        id: 'z05', phase: 'DMA',
        title: 'DMA pulls 16 KiB payload via PRP List into PLP write buffer',
        actors: ['ssd_dma', 'iommu', 'dram_prp', 'dram_buf', 'ssd_wbuf'], focus: ['ssd_dma', 'iommu', 'dram_buf', 'ssd_wbuf'],
        packets: [
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'dram_prp'], kind: 'map', label: 'MRd · 3 PRP entries' },
          { path: ['dram_buf', 'iommu', 'rc', 'pcie', 'ssd_dma', 'ssd_wbuf'], kind: 'data_w', label: '16 KiB → cells 0–3' }
        ],
        detail: "`ssd_dma` reads the 24-byte PRP List from `dram_prp`, pulls the 16 KiB record from `dram_buf`, and stages the four 4 KiB blocks in `ssd_wbuf` cells 0–3.",
        spec: 'NVMe Base 2.4 §4.3.1 · NVMe PCIe Transport 1.4 §3.4',
        fields: [
          { k: 'Buffer IOVA → PA', v: '0xFF80_0000 → 0x0000_0015_1000_0000' },
          { k: 'Staged cells', v: 'cells 0–3 ← 4 × 4 KiB WAL payload' }
        ],
        ops: [
          tlb('0x0000_0000_FFF6_5000', '0x0000_0001_2E11_5000', false),
          tlb('0x0000_0000_FF80_0000', '0x0000_0015_1000_0000', false),
          wput(0, 'Z1 ALBA +0'), wput(1, 'Z1 ALBA +1'), wput(2, 'Z1 ALBA +2'), wput(3, 'Z1 ALBA +3'),
          cnt('hostWriteB', 16384)
        ]
      },
      {
        id: 'z06', phase: 'FTL',
        title: 'Zone FTL assigns ALBA = 0x0001_0018 & bumps WP — no 4K L2P table bloat',
        actors: ['ssd_ftl', 'ssd_dram'], focus: ['ssd_ftl', 'ssd_dram'],
        packets: [{ path: ['ssd_ftl', 'ssd_dram'], kind: 'map', label: 'ALBA ← 0x1_0018 · Z1.WP ← 0x1_001C' }],
        detail: "`ssd_ftl` atomically captures Zone 1's current Write Pointer (`0x0001_0018`) as this command's Assigned LBA (`ALBA`) and increments `WP` by 4 (`→ 0x0001_001C`). Because a zone maps 1:1 to physical erase-block stripe `D0–3·B1` and is never overwritten in place, `ssd_dram` holds a compact zone descriptor table (kilobytes) instead of ~1 GiB/TB of 4 KiB page-level L2P entries, and the drive needs zero GC over-provisioning.",
        spec: 'NVMe ZNS Cmd Set 1.2 · ZNS Zone-Block Mapping',
        fields: [
          { k: 'Assigned LBA (ALBA)', v: '0x0000_0000_0001_0018 (latched for CQE DW0–1)' },
          { k: 'New Zone 1 WP', v: '0x0000_0000_0001_001C (28 / 32 units filled)' },
          { k: 'Physical mapping', v: 'Zone 1 offset 18h..1Bh → D0–3·B1·P6 (direct offset)' },
          { k: 'SSD DRAM savings', v: 'Zone table (~KiBs) vs ~1 GiB/TB 4K L2P' }
        ],
        ops: [l2p('Z1·0x1_0018..1B', 'D0–3·B1·P6', null, 'Zone Append ALBA (direct zone→block map)')]
      },
      {
        id: 'z07', phase: 'NAND',
        title: 'Sequential ONFI program writes D0–3·B1·P6 across all 4 dies',
        actors: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], focus: ['ssd_ecc', 'ssd_onfi', 'nand'],
        packets: [{ path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'nand', label: '80h…10h · D0–3·B1·P6 sequential' }],
        detail: "`ssd_ecc` encodes LDPC parity and `ssd_onfi` programs wordline `P6` sequentially across dies 0–3 in Zone 1's dedicated erase block `B1`, guaranteeing monotonic wordline programming required by high-layer 3D TLC/QLC NAND.",
        spec: 'ONFI · ZNS sequential media model',
        fields: [
          { k: 'Target stripe', v: 'D0·B1·P6 · D1·B1·P6 · D2·B1·P6 · D3·B1·P6' },
          { k: 'Write amplification', v: '1.00 (strictly sequential, zero internal copies)' }
        ],
        ops: set4(1, 6, 'prog', 'host'), ms: 2400
      },
      {
        id: 'z08', phase: 'Completion',
        title: 'CQE DW0–1 returns controller-assigned ALBA = 0x0001_0018 to the host',
        actors: ['ssd_fw', 'ssd_dma', 'dram_cq', 'cpu', 'drv'], focus: ['ssd_dma', 'dram_cq', 'cpu'],
        packets: [
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'CQE · DW0–1 ALBA 0x1_0018 · P=1' },
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'cpu'], kind: 'irq', label: 'MSI-X · vector 1' }
        ],
        detail: "Unlike standard `Write (01h)` where `CQE DW0–1` are reserved `0`, `Zone Append` returns the 64-bit Assigned LBA (`ALBA`) in `CQE DW0` (bits `31:00` = `0x0001_0018`) and `DW1` (bits `63:32` = `0x0000_0000`). The WAL engine reads `CQE.result64` via `io_uring_cqe` to index where its record landed.",
        spec: 'NVMe ZNS Cmd Set 1.2 (Zone Append Completion Queue Entry DW0–1)',
        fields: [
          { k: 'CQE DW0 (ALBA lo)', v: '0x0001_0018' },
          { k: 'CQE DW1 (ALBA hi)', v: '0x0000_0000' },
          { k: 'CQE DW2 / DW3', v: 'SQID 1 · SQHD 3 · CID 2204h · P 1 · Status 00h' }
        ],
        ops: L(
          set4(1, 6, 'valid', 'host'),
          wclr('all'),
          cnt('nandWriteB', 16384), cnt('c0hMediaWritten', 16384),
          cqput(2, 'ZA ✓ ALBA 1_0018', 1), cqt(3), sqclr(2)
        )
      },
      {
        id: 'z09', phase: 'Submission',
        title: 'Old checkpoint expires → Zone Management Send (79h, ZSA = 04h Reset Zone)',
        actors: ['drv', 'dram_cq', 'dram_sq', 'ssd_bar'], focus: ['drv', 'dram_sq', 'ssd_bar'],
        packets: [
          { path: ['drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · OPC 79h · ZSA 04h · ZSLBA 0x0' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'CQ1HDBL ← 3 · SQ1TDBL ← 4' }
        ],
        detail: "After reaping slot 2 (`CQ1HDBL = 3`), the checkpoint manager retires the previous checkpoint generation occupying Zone 0 (`ZSLBA = 0x0000_0000`, state `ZSF Full`). Instead of unlinking files and waiting for background FTL GC, it submits `Zone Management Send (OPC 79h)` in `SQ1` slot 3 with `CDW10–11 SLBA = 0x0` and `CDW13` bits `07:00` `ZSA = 04h` (`Reset Zone`, bit 8 `Select All = 0`), then writes `SQ1TDBL = 4`.",
        spec: 'NVMe ZNS Cmd Set 1.2 (OPC 79h Zone Management Send · ZSA 04h Reset Zone)',
        fields: [
          { k: 'CDW0', v: '0x2205_0079 (CID 2205h · OPC 79h)' },
          { k: 'CDW10–11 SLBA', v: '0x0000_0000_0000_0000 (Zone 0 ZSLBA)' },
          { k: 'CDW13.ZSA', v: '04h (Reset Zone) · bit 8 Select All = 0b' }
        ],
        ops: [
          cqh(3), db('CQ1HDBL', 3), cqclr(2),
          sqput(3, 'ZMS 79h · Reset Z0', '#0D9488'),
          sqt(4), db('SQ1TDBL', 4)
        ]
      },
      {
        id: 'z10', phase: 'FTL',
        title: 'Controller fetches OPC 79h; Zone 0 transitions ZSF → ZSE (WP ← ZSLBA)',
        actors: ['ssd_fetch', 'ssd_fw', 'ssd_ftl', 'ssd_gc'], focus: ['ssd_fetch', 'ssd_fw', 'ssd_ftl', 'ssd_gc'],
        packets: [
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch', 'ssd_fw', 'ssd_ftl'], kind: 'sqe', label: 'OPC 79h · Z0 ZSF → ZSE' }
        ],
        detail: "`ssd_fetch` pulls slot 3 (`sqh = 4`) and `ssd_ftl` validates the transition `ZSF (Full) → ZSE (Empty)` on Zone 0, rewinding `Zone 0 WP` to `0x0000_0000`. Because the host owns zone lifetimes and guarantees zero live records remain in Zone 0, `ssd_gc` stays completely idle—no victim scan, no valid-page reads, and zero relocation writes.",
        spec: 'NVMe ZNS Cmd Set 1.2 (ZSF → ZSE Reset transition)',
        fields: [
          { k: 'State transition', v: 'ZSF (0Eh Full) → ZSE (01h Empty)' },
          { k: 'Zone 0 WP', v: '0x0000_0020 → 0x0000_0000 (rewound to ZSLBA)' },
          { k: 'Device GC work', v: '0 pages scanned · 0 B relocated' }
        ],
        ops: [sqh(4), l2p('Z0·0x0..1F', 'ERASED (ZSE)', 'D0–3·B0·P0–7', 'Zone Reset ZSA=04h (WP ← 0)')]
      },
      {
        id: 'z11', phase: 'NAND',
        title: 'ONFI block erase 60h–D0h reclaims all 4 dies of Zone 0 (B0) cleanly',
        actors: ['ssd_onfi', 'nand', 'ssd_dma', 'dram_cq'], focus: ['ssd_onfi', 'nand'],
        packets: [
          { path: ['ssd_ftl', 'ssd_onfi', 'nand'], kind: 'nand', label: '60h · B0 addr · D0h → tBERS (4 dies)' },
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'CQE · CID 2205h · Zone 0 ZSE' }
        ],
        detail: "`ssd_onfi` issues one multi-die block erase (`60h–D0h`, `tBERS ≈ 3.5 ms`) across `D0–3·B0`, returning 4 full erase blocks (`32 × 4 KiB = 128 KiB` shown) to `Empty` and posting the `Zone Management Send` completion to `CQ1` slot 3.",
        spec: 'NVMe ZNS Cmd Set 1.2 · ONFI Block Erase',
        fields: [
          { k: 'Erased blocks', v: 'D0·B0 · D1·B0 · D2·B0 · D3·B0 (+4 free blocks)' },
          { k: 'GC relocated bytes', v: '0 B → WAF = 1.00' }
        ],
        ops: L(
          erase4(0),
          cnt('freeBlocks', 4),
          cqput(3, 'ZMS Reset Z0 ✓', 1), cqt(4), sqclr(3)
        ), ms: 2500
      },
      {
        id: 'z12', phase: 'Completion',
        title: 'MSI-X & CQ1HDBL ← 4 complete Zone Reset; WAF holds at 1.00',
        actors: ['cpu', 'drv', 'dram_cq', 'ssd_bar', 'ssd_telem'], focus: ['drv', 'dram_cq', 'ssd_telem'],
        packets: [
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'cpu'], kind: 'irq', label: 'MSI-X · vector 1' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · CQ1HDBL ← 4' }
        ],
        detail: "The driver reaps `CQ1` slot 3 and writes `CQ1HDBL = 4`. Zone 0 is ready for fresh `Zone Append` traffic at predictable latency with `WAF = 1.00`, zero FTL garbage collection interference, and `OCP LID C0h` `SMART-1` equal to exact host bytes written.",
        spec: 'NVMe ZNS Cmd Set 1.2 · OCP DSSD 2.7 SMART-1',
        fields: [
          { k: 'Final Zone 0 / Zone 1', v: 'Z0 = ZSE (Empty, WP 0) · Z1 = ZSIO (WP 0x1_001C)' },
          { k: 'C0h SMART-1 vs Host', v: '16,384 B media / 16,384 B host → WAF 1.00' }
        ],
        ops: [
          cqh(4), db('CQ1HDBL', 4), cqclr(3),
          note('ZNS CSI 02h: ALBA returned in CQE DW0–1; Zone 0 reset with 0 B GC relocation (WAF 1.00)')
        ]
      }
    ],
    outcome: [
      { k: 'Append command', v: 'OPC 7Dh · ZSLBA 0x1_0000 → ALBA 0x1_0018 in CQE DW0–1' },
      { k: 'Zone Reset', v: 'OPC 79h (ZSA = 04h) · Z0 ZSF → ZSE · +4 free blocks' },
      { k: 'Host / NAND bytes', v: '16 KiB / 16 KiB → WAF 1.00 (0 B GC relocated)' },
      { k: 'SSD DRAM footprint', v: 'Zone-granularity map (no 4 B / 4 KiB L2P bloat)' }
    ]
  });

  /* ======================================================================
   * 5 · NVMe Key-Value Command Set (CSI = 01h) — Store (01h) & Retrieve (02h)
   * ==================================================================== */
  S.push({
    id: 'kv-cmd',
    group: 'Placement Modes',
    title: 'NVMe Key-Value Command Set (CSI 01h) — Native Store (01h) & Retrieve (02h)',
    workload: { name: 'AI feature store & checkpoint tensor metadata index', stack: 'Userspace KV client → io_uring_cmd (/dev/ng0n3) → NVMe KV (CSI 01h)', io: '16 B Key ("ckpt:step_048200") · 4 KiB Store (01h) + Retrieve (02h)' },
    summary: 'Variable-length tensor metadata is stored and fetched directly by a 16-byte inline key (`"ckpt:step_048200"`) packed inside the 64 B NVMe SQE—bypassing POSIX VFS, block-layer LBA allocation, and host LSM-tree compaction.',
    accent: '#2563EB',
    init: L(
      qpark(5),
      fill4(0, 0, 3, 'valid', 'host'),
      cset('freeBlocks', 20)
    ),
    steps: [
      {
        id: 'k01', phase: 'Workload',
        title: 'AI metadata service issues KV operations straight to /dev/ng0n3 (no VFS / LSM)',
        actors: ['app', 'uring', 'drv'], focus: ['app', 'uring', 'drv'],
        packets: [{ path: ['app', 'uring', 'drv'], kind: 'sqe', label: 'io_uring_cmd · Key "ckpt:step_048200" · 4 KiB val' }],
        detail: "Storing small KV objects over RocksDB + XFS + conventional LBA NVMe stacks three log-structured layers (WAL + LSM compaction, filesystem extent trees, and SSD L2P), multiplying write amplification `5–15×`. On an NVMe Key-Value namespace (`CSI = 01h`), the app submits passthrough commands via `/dev/ng0n3` (`IORING_OP_URING_CMD`), bypassing VFS and `blk-mq` LBA mapping completely.",
        spec: 'NVMe KV Cmd Set 1.1 (CSI = 01h) · Linux nvme-ng char device',
        fields: [
          { k: 'CSI / NSID', v: '01h (Key-Value Command Set) · NSID 3' },
          { k: 'Key (16 B ASCII)', v: '"ckpt:step_048200" (63 6B 70 74 3A 73 74 65 70 5F 30 34 38 32 30 30h)' },
          { k: 'Value payload', v: '4,096 B JSON/Protobuf shard manifest' },
          { k: 'KV opcode family', v: 'Store 01h · Retrieve 02h · List 06h · Delete 10h · Exist 14h' }
        ],
        ops: []
      },
      {
        id: 'k02', phase: 'Submission',
        title: 'KV Store (OPC 01h) packs all 16 key bytes inline across SQE Dwords',
        actors: ['drv', 'dram_sq'], focus: ['drv', 'dram_sq'],
        packets: [{ path: ['drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · KV Store 01h · inline 16 B key' }],
        detail: "In `CSI = 01h`, keys up to 16 bytes travel directly inside the 64-byte SQE (`CDW2–3` carry key bytes `0..7` and `CDW14–15` carry key bytes `8..15`), so no extra scatter-gather descriptor or DMA read is needed for the key. `CDW10` specifies the Value Size in bytes (`0x0000_1000` = 4,096 B), `CDW11` bits `07:00` encode Key Length (`10h` = 16 B) alongside conditional store flags (overwrite / idempotent / no-compress), and `PRP1` points to the value buffer.",
        spec: 'NVMe KV Cmd Set 1.1 (OPC 01h Store · inline Key Dwords & CDW10–11)',
        fields: [
          { k: 'CDW0 / NSID', v: '0x3105_0001 (CID 3105h · OPC 01h Store) · NSID 3' },
          { k: 'CDW2–3 (Key 0..7)', v: '"ckpt:ste" (inline in SQE)' },
          { k: 'CDW14–15 (Key 8..15)', v: '"p_048200" (inline in SQE)' },
          { k: 'CDW10 Value Size', v: '0x0000_1000 (4,096 B)' },
          { k: 'CDW11 KL / Opts', v: 'KL = 16 B · Opts = 00h (create or overwrite)' },
          { k: 'DPTR (PRP1)', v: '0x0000_0000_FF91_0000 (4 KiB value buffer)' }
        ],
        ops: [sqput(5, 'KV Store 01h')]
      },
      {
        id: 'k03', phase: 'Doorbell',
        title: 'SQ1TDBL ← 6 + controller fetches SQE & inline 16 B key in one 64 B MRd',
        actors: ['drv', 'ssd_bar', 'ssd_fetch', 'iommu', 'dram_sq'], focus: ['ssd_bar', 'ssd_fetch', 'dram_sq'],
        packets: [
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · SQ1TDBL ← 6' },
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch', 'ssd_fw'], kind: 'sqe', label: 'CplD · SQE 64 B (cmd + 16 B key)' }
        ],
        detail: "The host writes `SQ1TDBL = 6` (`BAR0 + 1008h`) and `ssd_fetch` reads slot 5 (`sqh = 6`). Because the 16-byte key sits inside the SQE Dwords, `ssd_fw` has the complete key the moment the 64-byte SQE arrives.",
        spec: 'NVMe PCIe Transport 1.4 §3.4 · NVMe KV Cmd Set 1.1',
        fields: [
          { k: 'Doorbell', v: 'SQ1TDBL @ 0xFB40_1008 ← 6' },
          { k: 'SQE fetch', v: '64 B MRd @ IOVA 0xFFF8_0140 (IOTLB hit)' }
        ],
        ops: [
          sqt(6), db('SQ1TDBL', 6),
          tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', true), sqh(6)
        ]
      },
      {
        id: 'k04', phase: 'DMA',
        title: 'DMA pulls 4,096 B value buffer via PRP1 into ssd_wbuf cell 0',
        actors: ['ssd_dma', 'iommu', 'dram_buf', 'ssd_wbuf'], focus: ['ssd_dma', 'iommu', 'dram_buf', 'ssd_wbuf'],
        packets: [
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], kind: 'tlp', label: 'MRd × 8 · IOVA 0xFF91_0000' },
          { path: ['dram_buf', 'iommu', 'rc', 'pcie', 'ssd_dma', 'ssd_wbuf'], kind: 'data_w', label: '4,096 B value → cell 0' }
        ],
        detail: "`ssd_dma` translates `PRP1` (`0xFF91_0000`) via `iommu` and pulls the 4,096 B value payload into PLP-backed `ssd_wbuf` cell 0. Variable-size values (e.g. `312 B` or `19,400 B`) transfer exact byte lengths without host 4 KiB zero-padding waste.",
        spec: 'NVMe KV Cmd Set 1.1 · NVMe Base 2.4 §4.3.1',
        fields: [
          { k: 'Value IOVA → PA', v: '0xFF91_0000 → 0x0000_0014_8810_0000' },
          { k: 'Transfer length', v: '4,096 B exact (byte-granular CDW10)' }
        ],
        ops: [
          tlb('0x0000_0000_FF91_0000', '0x0000_0014_8810_0000', false),
          wput(0, 'KV ckpt:048200'),
          cnt('hostWriteB', 4096)
        ]
      },
      {
        id: 'k05', phase: 'FTL',
        title: 'KV FTL hashes "ckpt:step_048200" into ssd_dram index (KeyHash → PPA + len)',
        actors: ['ssd_fw', 'ssd_ftl', 'ssd_dram'], focus: ['ssd_ftl', 'ssd_dram'],
        packets: [{ path: ['ssd_fw', 'ssd_ftl', 'ssd_dram'], kind: 'map', label: 'Hash(key) 0x9F4A…0B3D → D0·B0·P4, 4096 B' }],
        detail: "`ssd_ftl` hashes the 16-byte key (`0x9F4A_2C18_77E1_0B3D`) and inserts a compact KV index descriptor `(KeyHash, PPA D0·B0·P4, byte_offset 0, val_len 4096)` into `ssd_dram`. One device-level hash table replaces both the host filesystem's extent B-tree and a conventional dense LBA-to-PPA array.",
        spec: 'Vendor KV FTL · NVMe KV Cmd Set 1.1',
        fields: [
          { k: 'Key hash (64-bit)', v: '0x9F4A_2C18_77E1_0B3D' },
          { k: 'Index entry', v: 'D0·B0·P4 · len = 4,096 B' },
          { k: 'Host indirections', v: '0 (no inode, no extent tree, no LBA)' }
        ],
        ops: [l2p('ckpt:step_048200', 'D0·B0·P4 (4096B)', null, 'KV hash 0x9F4A…0B3D → PPA + len')]
      },
      {
        id: 'k06', phase: 'NAND',
        title: 'ONFI programs self-describing KV frame to D0·B0·P4; Store CQE posted',
        actors: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand', 'ssd_dma', 'dram_cq'], focus: ['ssd_onfi', 'nand', 'dram_cq'],
        packets: [
          { path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'nand', label: '80h…10h · key hdr + 4 KiB val → D0·B0·P4' },
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'CQE · CID 3105h · Store ✓' }
        ],
        detail: "`ssd_ecc` and `ssd_onfi` write the inline 16 B key header + 4,096 B value + LDPC parity into `D0·B0·P4` (storing the full key alongside the value lets firmware disambiguate hash collisions on read and rebuild the index on recovery), while `ssd_dma` posts the `KV Store` CQE to `CQ1` slot 5.",
        spec: 'NVMe KV Cmd Set 1.1 · ONFI',
        fields: [
          { k: 'NAND record', v: '[16 B key hdr | 4,096 B value | LDPC parity] @ D0·B0·P4' },
          { k: 'Store CQE', v: 'CQ1 slot 5 · CID 3105h · Status 00h' }
        ],
        ops: [
          nset(0, 0, 4, 'prog', 'host'),
          cqput(5, 'KV Store 01h ✓', 1), cqt(6), sqclr(5)
        ]
      },
      {
        id: 'k07', phase: 'Submission',
        title: 'Store reaped; reader queues KV Retrieve (OPC 02h) for "ckpt:step_048200"',
        actors: ['drv', 'dram_cq', 'dram_sq', 'nand'], focus: ['drv', 'dram_sq', 'dram_cq'],
        packets: [
          { path: ['dram_cq', 'cpu', 'drv'], kind: 'cqe', label: 'reap CID 3105h · CQ1HDBL ← 6' },
          { path: ['drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · KV Retrieve 02h · 16 B key' }
        ],
        detail: "Page `D0·B0·P4` finishes programming (`WAF = 1.00`), the host reaps `CQ1` slot 5, and an evaluation worker submits `KV Retrieve (OPC 02h)` in `SQ1` slot 6. The same 16 B key sits inline in `CDW2–3` and `CDW14–15`, `CDW10` sets Host Buffer Size (`0x0000_1000`), `CDW12` sets Value Offset `0`, and `PRP1` points to receive buffer `0xFF92_4000`.",
        spec: 'NVMe KV Cmd Set 1.1 (OPC 02h Retrieve · CDW10 Buffer Size · CDW12 Offset)',
        fields: [
          { k: 'CDW0 / NSID', v: '0x3106_0002 (CID 3106h · OPC 02h Retrieve) · NSID 3' },
          { k: 'Inline Key', v: '"ckpt:step_048200" (CDW2–3 + CDW14–15, KL = 16 B)' },
          { k: 'CDW10 / CDW12', v: 'Buffer Size = 4,096 B · Offset = 0 B' },
          { k: 'PRP1 (dest)', v: '0x0000_0000_FF92_4000' }
        ],
        ops: [
          nset(0, 0, 4, 'valid', 'host'), wclr(0),
          cnt('nandWriteB', 4096), cnt('c0hMediaWritten', 4096),
          cqh(6), db('CQ1HDBL', 6), cqclr(5),
          sqput(6, 'KV Retrieve 02h')
        ]
      },
      {
        id: 'k08', phase: 'Doorbell',
        title: 'SQ1TDBL ← 7 + controller fetches KV Retrieve SQE',
        actors: ['drv', 'ssd_bar', 'ssd_fetch', 'dram_sq'], focus: ['ssd_bar', 'ssd_fetch', 'dram_sq'],
        packets: [
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · SQ1TDBL ← 7' },
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch', 'ssd_fw'], kind: 'sqe', label: 'CplD · Retrieve SQE 64 B' }
        ],
        detail: "Doorbell `SQ1TDBL` advances to 7 and `ssd_fetch` pulls the 64-byte `Retrieve` SQE from `SQ1` slot 6 (`sqh = 7`).",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.1 · §3.4',
        fields: [
          { k: 'Doorbell', v: 'SQ1TDBL @ 0xFB40_1008 ← 7' },
          { k: 'Internal SQ1 head', v: '6 → 7' }
        ],
        ops: [sqt(7), db('SQ1TDBL', 7), sqh(7)]
      },
      {
        id: 'k09', phase: 'FTL',
        title: 'KV FTL probes ssd_dram hash index: KeyHash → D0·B0·P4 (4,096 B)',
        actors: ['ssd_fw', 'ssd_ftl', 'ssd_dram'], focus: ['ssd_ftl', 'ssd_dram'],
        packets: [{ path: ['ssd_ftl', 'ssd_dram', 'ssd_ftl'], kind: 'map', label: 'lookup 0x9F4A…0B3D → D0·B0·P4' }],
        detail: "`ssd_ftl` computes the 64-bit key hash and probes `ssd_dram` in O(1): bucket `0x9F4A…0B3D` hits `D0·B0·P4` (`len = 4,096 B`). Had the key been absent, `Retrieve` (or lightweight `Exist OPC 14h`) would complete immediately from DRAM with Command Specific Status `Key Does Not Exist (87h)` and zero NAND reads.",
        spec: 'NVMe KV Cmd Set 1.1 (Status 87h Key Does Not Exist) · Vendor KV FTL',
        fields: [
          { k: 'Hash probe', v: 'HIT → D0·B0·P4 · value length 4,096 B' },
          { k: 'Miss fast-path', v: '0 NAND reads → status 87h (Key Does Not Exist)' }
        ],
        ops: [l2pr('ckpt:step_048200', 'D0·B0·P4 (4096B)')]
      },
      {
        id: 'k10', phase: 'NAND',
        title: 'ONFI read 00h–30h on D0·B0·P4 + LDPC decode + exact 16 B key check',
        actors: ['ssd_onfi', 'nand', 'ssd_ecc', 'ssd_ftl'], focus: ['ssd_onfi', 'nand', 'ssd_ecc'],
        packets: [
          { path: ['ssd_ftl', 'ssd_onfi', 'nand'], kind: 'nand', label: '00h…30h · D0·B0·P4' },
          { path: ['nand', 'ssd_onfi', 'ssd_ecc'], kind: 'data_r', label: 'LDPC decode + verify 16 B key hdr' }
        ],
        detail: "`ssd_onfi` senses `D0·B0·P4` (`tR ≈ 60 µs`), `ssd_ecc` runs hard-decision LDPC decode, and the controller compares the on-media 16 B key header byte-for-byte against `\"ckpt:step_048200\"` before stripping the header and forwarding the 4,096 B value to `ssd_dma`.",
        spec: 'ONFI · Vendor KV FTL',
        fields: [
          { k: 'Key header match', v: '"ckpt:step_048200" == SQE key ✓ (no hash collision)' },
          { k: 'Payload extracted', v: '4,096 B value' }
        ],
        ops: [nset(0, 0, 4, 'read', 'host')], ms: 2300
      },
      {
        id: 'k11', phase: 'DMA',
        title: 'DMA writes 4,096 B value to dram_buf; CQE DW0 reports exact value size',
        actors: ['ssd_dma', 'iommu', 'dram_buf', 'dram_cq'], focus: ['ssd_dma', 'iommu', 'dram_buf', 'dram_cq'],
        packets: [
          { path: ['ssd_ecc', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], kind: 'data_r', label: 'MWr × 16 · 4,096 B value' },
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'CQE · DW0 = 0x1000 (4,096 B)' }
        ],
        detail: "Posted PCIe Memory Writes place the 4,096 B value directly into `dram_buf` (`0xFF92_4000`), followed by the 16-byte `Retrieve` CQE in `CQ1` slot 6. `CQE DW0` returns the total value length in bytes (`0x0000_1000` = 4,096 B) so callers reading variable-length values always learn the true object size.",
        spec: 'NVMe KV Cmd Set 1.1 (Retrieve CQE DW0 Total Value Size)',
        fields: [
          { k: 'Dest IOVA → PA', v: '0xFF92_4000 → 0x0000_0014_8820_4000' },
          { k: 'CQE DW0', v: '0x0000_1000 (4,096 B total value length)' },
          { k: 'CQE DW2 / DW3', v: 'SQID 1 · SQHD 7 · CID 3106h · P 1 · Status 00h' }
        ],
        ops: [
          nset(0, 0, 4, 'valid', 'host'),
          tlb('0x0000_0000_FF92_4000', '0x0000_0014_8820_4000', false),
          cnt('c0hMediaRead', 4096), cnt('hostReadB', 4096),
          cqput(6, 'KV Retr ✓ 4096B', 1), cqt(7), sqclr(6)
        ]
      },
      {
        id: 'k12', phase: 'Completion',
        title: 'MSI-X & CQ1HDBL ← 7 deliver value + byte count to userspace',
        actors: ['cpu', 'drv', 'dram_cq', 'ssd_bar', 'uring', 'app'], focus: ['app', 'uring', 'drv', 'dram_cq'],
        packets: [
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'cpu'], kind: 'irq', label: 'MSI-X · vector 1' },
          { path: ['drv', 'uring', 'app'], kind: 'cqe', label: 'io_uring_cqe · res 4096 B' }
        ],
        detail: "`nvme.ko` reaps `CQ1` slot 6, writes `CQ1HDBL = 7`, and forwards `CQE DW0` (`4,096 B`) through `io_uring_cqe` straight to the feature-store client—completing a full Store + Retrieve round-trip with `WAF = 1.00` and zero filesystem or RocksDB compaction overhead.",
        spec: 'NVMe KV Cmd Set 1.1 · NVMe PCIe Transport 1.4 §3.1.2.2',
        fields: [
          { k: 'CQ1HDBL', v: '0xFB40_100C ← 7' },
          { k: 'Returned length', v: '4,096 B (from CQE DW0)' }
        ],
        ops: [
          cqh(7), db('CQ1HDBL', 7), cqclr(6),
          note('NVMe KV CSI 01h: 16 B key inline in SQE; Store + Retrieve with 0 filesystem/LSM indirection')
        ]
      }
    ],
    outcome: [
      { k: 'Command Set', v: 'NVMe KV (CSI 01h) · Store 01h & Retrieve 02h' },
      { k: 'Inline key', v: '16 B "ckpt:step_048200" in SQE CDW2–3 & CDW14–15' },
      { k: 'Retrieve CQE DW0', v: '4,096 B actual value byte length returned' },
      { k: 'Host / NAND writes', v: '4 KiB / 4 KiB → WAF 1.00 (no VFS or LSM stack)' }
    ]
  });

  /* ======================================================================
   * 6 · Steady-State Garbage Collection — Conventional LBA (WAF = 2.50)
   * ==================================================================== */
  S.push({
    id: 'gc-std',
    group: 'Garbage Collection',
    title: 'Steady-State GC — Conventional LBA Mixed Lifetimes (WAF 2.50)',
    workload: { name: 'Rolling LLM checkpoint overwrite on mixed-stream SSD', stack: 'PyTorch DCP + KV spill + logs → ext4/XFS → Conventional LBA', io: '16 KiB host overwrite triggers 24 KiB GC relocation (40 KiB NAND)' },
    summary: 'Without placement hints, short-lived checkpoints and long-lived embeddings share erase blocks, checkerboarding valid (`V`) and invalid (`I`) pages. One 16 KiB overwrite crosses the free-block watermark and forces `ssd_gc` to read, LDPC-decode, and re-program 24 KiB of surviving pages (`WAF = 2.50`).',
    accent: '#EA580C',
    init: L(
      qpark(0),
      masks(0, ['VIVIVVVI', 'IVVVIVVI', 'VVIVIVVV', 'VIVVVIVI'], 'host'),
      masks(1, ['IVIIVIIV', 'IIVIIVIV', 'VIIIIIIV', 'IIIIIVIV'], 'host'),
      masks(2, ['VVIVIVVI', 'IVVIVVVI', 'VIVVVIVV', 'VVIVVVIV'], 'host'),
      masks(3, ['IVVIVIVI', 'VIVIVVVI', 'IIVVIVVV', 'VIVIIVVV'], 'host'),
      fill4(4, 0, 6, 'valid', 'host'),
      cset('freeBlocks', 4)
    ),
    steps: [
      {
        id: 'g01', phase: 'Workload',
        title: 'Mixed-lifetime writes have fragmented blocks B0–B3; only 4 free blocks remain',
        actors: ['app', 'nand'], focus: ['app', 'nand'],
        packets: [{ path: ['app', 'uring'], kind: 'data_w', label: '16 KiB checkpoint overwrite' }],
        detail: "Hours of interleaved checkpoint saves, KV-cache spills, and model metadata writes without FDP or ZNS have checkerboarded valid (`V`) and invalidated (`I`) pages across superblocks `B0–B3`. Open host superblock `B4` has a single 4-die stripe (`P7`) left, and only superblock `B5` (`4` blocks) remains erased—right at the controller's GC watermark (`OCP LID C0h SMART-17 % Free Blocks`).",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-17 (% Free Blocks) · Vendor FTL',
        fields: [
          { k: 'B0 / B2 / B3 valid', v: '20/32 (62%) · 22/32 (69%) · 18/32 (56%)' },
          { k: 'B1 valid (pre-write)', v: '10/32 (31%): 6 cold/medium + 4 old ckpt @ P7' },
          { k: 'Open host block B4', v: 'P0..P6 full · only stripe P7 remaining' },
          { k: 'Free erased blocks', v: '4 (D0–3·B5 reserved at GC watermark)' }
        ],
        ops: []
      },
      {
        id: 'g02', phase: 'Submission',
        title: 'nvme.ko submits 16 KiB Write (OPC 01h) at SQ1 slot 0 + SQ1TDBL ← 1',
        actors: ['uring', 'blk', 'drv', 'dram_sq', 'ssd_bar'], focus: ['drv', 'dram_sq', 'ssd_bar'],
        packets: [
          { path: ['uring', 'blk', 'drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · OPC 01h · SLBA 0x40_2000 · NLB 3' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · SQ1TDBL ← 1' }
        ],
        detail: "The training process overwrites `LBA 0x40_2000..03` (16 KiB) with `DTYPE = 00h` (no placement directive). `nvme.ko` places the SQE in `SQ1` slot 0 and rings `SQ1TDBL = 1`.",
        spec: 'NVM Cmd Set 1.3 §3.3.6 · NVMe PCIe Transport 1.4 §3.1.2.1',
        fields: [
          { k: 'CDW0 / SLBA', v: 'CID 4401h · OPC 01h · SLBA 0x40_2000 · NLB = 3' },
          { k: 'CDW12.DTYPE', v: '00h (conventional unhinted LBA write)' }
        ],
        ops: [sqput(0, 'W · ckpt 16K'), sqt(1), db('SQ1TDBL', 1)]
      },
      {
        id: 'g03', phase: 'DMA',
        title: 'SQE fetch + 16 KiB DMA pull into ssd_wbuf cells 0–3',
        actors: ['ssd_fetch', 'ssd_dma', 'iommu', 'dram_sq', 'dram_buf', 'ssd_wbuf'], focus: ['ssd_fetch', 'ssd_dma', 'dram_buf', 'ssd_wbuf'],
        packets: [
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch'], kind: 'sqe', label: 'CplD · SQE 64 B' },
          { path: ['dram_buf', 'iommu', 'rc', 'pcie', 'ssd_dma', 'ssd_wbuf'], kind: 'data_w', label: '16 KiB → cells 0–3' }
        ],
        detail: "`ssd_fetch` pulls slot 0 (`sqh = 1`) and `ssd_dma` transfers the four 4 KiB checkpoint blocks from `dram_buf` into `ssd_wbuf` cells 0–3 (`hostWriteB += 16,384 B`).",
        spec: 'NVMe PCIe Transport 1.4 §3.4',
        fields: [
          { k: 'Host write bytes', v: '16,384 B (4 × 4 KiB)' },
          { k: 'Write buffer', v: 'cells 0–3 occupied' }
        ],
        ops: [
          tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', true), sqh(1),
          tlb('0x0000_0000_FFE0_0000', '0x0000_0012_4C00_0000', true),
          wput(0, 'LBA 40_2000'), wput(1, 'LBA 40_2001'), wput(2, 'LBA 40_2002'), wput(3, 'LBA 40_2003'),
          cnt('hostWriteB', 16384)
        ]
      },
      {
        id: 'g04', phase: 'FTL',
        title: 'FTL fills last stripe of B4 (D0–3·B4·P7) and invalidates old D0–3·B1·P7',
        actors: ['ssd_ftl', 'ssd_dram', 'nand'], focus: ['ssd_ftl', 'ssd_dram', 'nand'],
        packets: [{ path: ['ssd_ftl', 'ssd_dram'], kind: 'map', label: 'remap 0x40_2000..03 → B4·P7 · invalidate B1·P7' }],
        detail: "`ssd_ftl` assigns the final open stripe `D0–3·B4·P7` to `LBA 0x40_2000..03` and marks the superseded checkpoint copies at `D0–3·B1·P7` invalid. Superblock `B4` is now completely full, leaving only `B5` (`4` blocks) erased—crossing the GC trigger threshold.",
        spec: 'Vendor FTL',
        fields: [
          { k: 'New PPAs', v: 'D0–3·B4·P7 (closes superblock B4)' },
          { k: 'Invalidated PPAs', v: 'D0–3·B1·P7 (B1 valid drops 10/32 → 6/32)' }
        ],
        ops: L(
          l2p('0x40_2000..03', 'D0–3·B4·P7', 'D0–3·B1·P7', 'ckpt overwrite closes B4'),
          set4(1, 7, 'invalid', 'host')
        )
      },
      {
        id: 'g05', phase: 'NAND',
        title: 'Host 16 KiB programs D0–3·B4·P7; CQE posted & reaped',
        actors: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand', 'dram_cq', 'drv'], focus: ['ssd_onfi', 'nand', 'dram_cq'],
        packets: [
          { path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'nand', label: '80h…10h · host 16 KiB → B4·P7' },
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq', 'cpu', 'drv'], kind: 'cqe', label: 'CQE CID 4401h ✓ + CQ1HDBL ← 1' }
        ],
        detail: "The 16 KiB host payload commits to `D0–3·B4·P7` (`nandWriteB = 16,384 B`, `WAF = 1.00` so far) and the host write completes. Behind the scenes, the SSD cannot accept another full superblock of writes until `ssd_gc` reclaims space.",
        spec: 'NVMe Base 2.4 §4.2.1 · ONFI',
        fields: [
          { k: 'Host / NAND so far', v: '16 KiB / 16 KiB (WAF 1.00 before GC)' },
          { k: 'GC trigger', v: 'B4 closed · freeBlocks == 4 ≤ watermark' }
        ],
        ops: L(
          set4(4, 7, 'valid', 'host'), wclr('all'),
          cnt('nandWriteB', 16384), cnt('c0hMediaWritten', 16384),
          cqput(0, 'CID 4401 ✓', 1), cqt(1), sqclr(0),
          cqh(1), db('CQ1HDBL', 1), cqclr(0)
        )
      },
      {
        id: 'g06', phase: 'GC',
        title: 'ssd_gc greedy victim scan picks superblock B1 (only 6/32 pages valid)',
        actors: ['ssd_gc', 'ssd_dram', 'nand'], focus: ['ssd_gc', 'ssd_dram', 'nand'],
        packets: [{ path: ['ssd_dram', 'ssd_gc'], kind: 'gc', label: 'victim scan → B1 (6 valid / 26 invalid)' }],
        detail: "`ssd_gc` scans per-block valid-page counters in `ssd_dram`: `B0` has 20 valid units, `B2` has 22, `B3` has 18, and `B1` has only 6 surviving cold/medium units (`18.75%` valid, `81.25%` invalid). Greedy cost-benefit selection picks `B1` because erasing it yields 26 net free units at the cost of copying 6.",
        spec: 'Vendor FTL (Greedy / Cost-Benefit Garbage Collection)',
        fields: [
          { k: 'Candidate B0 / B2 / B3', v: '62.5% / 68.8% / 56.3% valid (expensive)' },
          { k: 'Selected victim B1', v: '6 / 32 valid (18.75%) · 26 / 32 invalid (81.25%)' },
          { k: 'Surviving PPAs in B1', v: 'D0·P1,P4 · D1·P2,P5 · D2·P0 · D3·P5 (24 KiB)' }
        ],
        ops: [note('GC watermark hit: victim B1 selected (6/32 valid = 24 KiB must be relocated)')]
      },
      {
        id: 'g07', phase: 'GC',
        title: 'GC reads 6 surviving valid pages (24 KiB) from B1 via ONFI + LDPC',
        actors: ['ssd_gc', 'ssd_onfi', 'ssd_ecc', 'nand'], focus: ['ssd_gc', 'ssd_ecc', 'ssd_onfi', 'nand'],
        packets: [
          { path: ['ssd_gc', 'ssd_onfi', 'nand'], kind: 'nand', label: '00h…30h × 6 · victim B1 valid pages' },
          { path: ['nand', 'ssd_onfi', 'ssd_ecc', 'ssd_gc'], kind: 'gc', label: '24 KiB surviving data (LDPC decoded)' }
        ],
        detail: "NAND cannot copy cold pages without error-checking them first (raw bit errors would accumulate across generations), so `ssd_onfi` senses all 6 valid pages from `B1` and streams them through `ssd_ecc` LDPC decode (`c0hMediaRead += 24,576 B`). These internal reads tie up flash channels and dies, delaying concurrent host training reads.",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-2 · ONFI',
        fields: [
          { k: 'Internal GC reads', v: '6 × 4 KiB = 24,576 B (counted in C0h SMART-2)' },
          { k: 'Channel contention', v: 'all 4 dies busy on tR + data-out' }
        ],
        ops: [
          nset(0, 1, 1, 'read', 'host'), nset(0, 1, 4, 'read', 'host'),
          nset(1, 1, 2, 'read', 'host'), nset(1, 1, 5, 'read', 'host'),
          nset(2, 1, 0, 'read', 'host'),
          nset(3, 1, 5, 'read', 'host'),
          cnt('c0hMediaRead', 24576)
        ], ms: 2400
      },
      {
        id: 'g08', phase: 'GC',
        title: 'Decoded GC pages stage in controller RAM and open compaction block B5',
        actors: ['ssd_gc', 'ssd_wbuf', 'nand'], focus: ['ssd_gc', 'ssd_wbuf', 'nand'],
        packets: [{ path: ['ssd_gc', 'ssd_wbuf'], kind: 'gc', label: 'stage 6 × 4 KiB → open GC superblock B5' }],
        detail: "The 6 decoded 4 KiB units stage in controller relocation buffers (`ssd_wbuf` cells 0–5 tagged `gc`) with zero PCIe traffic, while `ssd_gc` claims spare superblock `B5` (`freeBlocks: 4 → 0` momentarily until `B1` finishes erasing).",
        spec: 'Vendor FTL',
        fields: [
          { k: 'PCIe bytes transferred', v: '0 B (100% internal controller loop)' },
          { k: 'Destination block', v: 'D0–3·B5 opened as compaction block' }
        ],
        ops: [
          nset(0, 1, 1, 'gc', 'gc'), nset(0, 1, 4, 'gc', 'gc'),
          nset(1, 1, 2, 'gc', 'gc'), nset(1, 1, 5, 'gc', 'gc'),
          nset(2, 1, 0, 'gc', 'gc'),
          nset(3, 1, 5, 'gc', 'gc'),
          wput(0, 'GC D0·B1·P1', 'gc'), wput(1, 'GC D0·B1·P4', 'gc'),
          wput(2, 'GC D1·B1·P2', 'gc'), wput(3, 'GC D1·B1·P5', 'gc'),
          wput(4, 'GC D2·B1·P0', 'gc'), wput(5, 'GC D3·B1·P5', 'gc'),
          cnt('freeBlocks', -4)
        ]
      },
      {
        id: 'g09', phase: 'NAND',
        title: 'GC programs 24 KiB into B5 — NAND writes jump to 40 KiB (WAF = 2.50)',
        actors: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], focus: ['ssd_ecc', 'ssd_onfi', 'nand'],
        packets: [{ path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'gc', label: '80h…10h · 24 KiB GC relocation → B5' }],
        detail: "`ssd_ecc` re-encodes fresh LDPC parity and `ssd_onfi` programs the 6 surviving units compactly at the bottom of `B5` (`D0·B5·P0–1`, `D1·B5·P0–1`, `D2·B5·P0`, `D3·B5·P0`). `gcRelocated` climbs by `24,576 B` and `nandWriteB` hits `40,960 B` against `16,384 B` of host writes—pushing `WAF` to `2.50`.",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-1 · ONFI',
        fields: [
          { k: 'GC relocated bytes', v: '+24,576 B (6 × 4 KiB)' },
          { k: 'Total NAND writes', v: '16,384 B host + 24,576 B GC = 40,960 B (40 KiB)' },
          { k: 'Write Amplification', v: '40,960 / 16,384 = 2.50' }
        ],
        ops: [
          nset(0, 5, 0, 'prog', 'gc'), nset(0, 5, 1, 'prog', 'gc'),
          nset(1, 5, 0, 'prog', 'gc'), nset(1, 5, 1, 'prog', 'gc'),
          nset(2, 5, 0, 'prog', 'gc'),
          nset(3, 5, 0, 'prog', 'gc'),
          wclr('all'),
          cnt('gcRelocated', 24576), cnt('nandWriteB', 24576), cnt('c0hMediaWritten', 24576)
        ], ms: 2500
      },
      {
        id: 'g10', phase: 'FTL',
        title: 'Atomic L2P compare-and-swap points the 6 cold LBAs at B5; B1 now 100% invalid',
        actors: ['ssd_gc', 'ssd_ftl', 'ssd_dram', 'nand'], focus: ['ssd_gc', 'ssd_ftl', 'ssd_dram'],
        packets: [{ path: ['ssd_gc', 'ssd_ftl', 'ssd_dram'], kind: 'map', label: 'CAS L2P[6 cold LBAs] ← B5·P0..1' }],
        detail: "`ssd_ftl` updates the 6 L2P entries in `ssd_dram` using an atomic check that each LBA still points to its old `B1` PPA (in case a concurrent host write updated one mid-relocation), marks the new `B5` pages valid (`gc`), and flips the last 6 pages of `B1` to invalid (`32/32` invalid).",
        spec: 'Vendor FTL',
        fields: [
          { k: 'Remapped LBAs', v: '6 cold/medium LBAs: D0–3·B1 → D0–3·B5·P0–1' },
          { k: 'Victim B1 status', v: '0 / 32 valid · 32 / 32 invalid (ready to erase)' }
        ],
        ops: [
          nset(0, 5, 0, 'valid', 'gc'), nset(0, 5, 1, 'valid', 'gc'),
          nset(1, 5, 0, 'valid', 'gc'), nset(1, 5, 1, 'valid', 'gc'),
          nset(2, 5, 0, 'valid', 'gc'),
          nset(3, 5, 0, 'valid', 'gc'),
          nset(0, 1, 1, 'invalid', 'host'), nset(0, 1, 4, 'invalid', 'host'),
          nset(1, 1, 2, 'invalid', 'host'), nset(1, 1, 5, 'invalid', 'host'),
          nset(2, 1, 0, 'invalid', 'host'),
          nset(3, 1, 5, 'invalid', 'host'),
          l2p('cold LBAs ×6', 'D0–3·B5·P0–1', 'D0–3·B1·*', 'GC compaction remap (+24 KiB)')
        ]
      },
      {
        id: 'g11', phase: 'NAND',
        title: 'ONFI block erase 60h–D0h wipes victim superblock B1 (+4 free blocks)',
        actors: ['ssd_gc', 'ssd_onfi', 'nand'], focus: ['ssd_onfi', 'nand'],
        packets: [{ path: ['ssd_gc', 'ssd_onfi', 'nand'], kind: 'nand', label: '60h · B1 addr · D0h → tBERS ≈ 3.5 ms' }],
        detail: "`ssd_onfi` erases `D0–3·B1` in parallel (`60h–D0h`), restoring `4` clean erased blocks to the spare pool (`freeBlocks = 4`) while incrementing `OCP LID C0h SMART-41 NAND Avg. Erase Count`. Notice that `B5` already lost 6 of its 32 units to relocated cold data—only 26 net free units were gained from a 32-unit erase.",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-41 · ONFI',
        fields: [
          { k: 'Erased superblock', v: 'D0–3·B1 → 32 erased units (+4 freeBlocks)' },
          { k: 'Net capacity reclaimed', v: '32 erased − 6 relocated = 26 units (104 KiB)' }
        ],
        ops: L(erase4(1), cnt('freeBlocks', 4)), ms: 2400
      },
      {
        id: 'g12', phase: 'Telemetry',
        title: 'OCP Log C0h SMART-1 exposes the 2.50× write amplification hidden from OS iostat',
        actors: ['ssd_telem'], focus: ['ssd_telem', 'nand'],
        packets: [{ path: ['ssd_gc', 'ssd_telem'], kind: 'log', label: 'C0h PMUW = 40 KiB vs Host = 16 KiB → WAF 2.50' }],
        detail: "Host block counters (`iostat` / NVMe `LID 02h Data Units Written`) report only `16 KiB` written, masking internal media wear. Reading `OCP LID C0h` `Physical Media Units Written` (`SMART-1`, bytes `15:0`) reveals `40,960 B` written to NAND (`+24,576 B` from GC) and `24,576 B` in `SMART-2` (`Physical Media Units Read`), exposing `WAF = 2.50`: `2.5×` faster P/E wear-out and lower sustained write throughput.",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-1 · SMART-2 · §8.1 ENDUD-3',
        fields: [
          { k: 'LID 02h Host Written', v: '+16,384 B (16 KiB)' },
          { k: 'LID C0h SMART-1 PMUW', v: '+40,960 B (40 KiB = 16 KiB host + 24 KiB GC)' },
          { k: 'LID C0h SMART-2 PMUR', v: '+24,576 B (internal GC reads)' },
          { k: 'Steady-State WAF', v: '2.50 (compare with 1.00 in gc-fdp next)' }
        ],
        ops: [note('OCP C0h SMART-1: 40 KiB media / 16 KiB host = WAF 2.50 (24 KiB GC copy penalty)')]
      }
    ],
    outcome: [
      { k: 'Host writes', v: '16 KiB (1 checkpoint overwrite)' },
      { k: 'GC relocated', v: '24 KiB (6 surviving cold/medium pages in B1)' },
      { k: 'Total NAND writes', v: '40 KiB → WAF 2.50' },
      { k: 'Internal GC reads', v: '24 KiB (steals ONFI die time from training reads)' },
      { k: 'OCP visibility', v: 'LID C0h SMART-1 PMUW / LID 02h DUW exposes WAF' }
    ]
  });

  /* ======================================================================
   * 7 · Steady-State Garbage Collection — With FDP (WAF = 1.00, 0 Relocation)
   * ==================================================================== */
  S.push({
    id: 'gc-fdp',
    group: 'Garbage Collection',
    title: 'Steady-State GC — With FDP Stream Isolation (WAF 1.00, Zero Relocation)',
    workload: { name: 'Rolling LLM checkpoint rotation with FDP + Deallocate', stack: 'PyTorch DCP → NVMe Write (DTYPE 02h) + Dataset Mgmt (09h)', io: '16 KiB ckpt write + 128 KiB RU 0 Deallocate → 0 B GC relocation' },
    summary: 'The identical three-stream workload from `gc-std`, now placed into segregated Reclaim Units (`ruh0` checkpoint, `ruh1` KV spill, `ruh2` cold archive). Rotating out the old checkpoint invalidates every page in `RU 0.0` together, so `ssd_gc` erases the entire Reclaim Unit with 0 valid-page copies (`WAF = 1.00`).',
    accent: '#16A34A',
    init: L(
      qpark(2),
      fill4(0, 0, 7, 'valid', 'ruh0'),
      fill4(1, 0, 3, 'valid', 'ruh0'),
      fill4(2, 0, 7, 'valid', 'ruh1'),
      fill4(3, 0, 7, 'valid', 'ruh2'),
      fill4(4, 0, 4, 'valid', 'ruh1'),
      ruh('ruh0', 'RU 0.1 (D0–3·B1)', 'P4'),
      ruh('ruh1', 'RU 0.4 (D0–3·B4)', 'P5'),
      ruh('ruh2', 'RU 0.3 (D0–3·B3)', 'full'),
      cset('freeBlocks', 4)
    ),
    steps: [
      {
        id: 'gf01', phase: 'Workload',
        title: 'Segregated Reclaim Units hold checkpoints (ruh0), KV (ruh1), and archive (ruh2)',
        actors: ['app', 'ssd_fdp', 'nand'], focus: ['ssd_fdp', 'nand'],
        packets: [{ path: ['app', 'uring'], kind: 'data_w', label: 'new ckpt step N (16 KiB) + retire ckpt N-1' }],
        detail: "Starting at the exact same `freeBlocks = 4` steady-state fill level as `gc-std`, prior FDP writes (`DTYPE = 02h`) kept streams apart: Reclaim Unit `RU 0.0` (`D0–3·B0`, 32 units = 128 KiB) contains exclusively checkpoint N-1 (`ruh0`), `RU 0.1` (`B1`) is open for new checkpoint writes, `B2` and `B4` hold medium-lifetime embeddings (`ruh1`), and `B3` holds cold weights/logs (`ruh2`).",
        spec: 'NVMe Base 2.4 §8.1.12 · OCP DSSD 2.7 §6.1.2',
        fields: [
          { k: 'RU 0.0 (D0–3·B0)', v: '32 / 32 valid · 100% ckpt N-1 (tag ruh0)' },
          { k: 'RU 0.1 (D0–3·B1)', v: 'open for RUH 0 · write pointer @ P4' },
          { k: 'B2, B4 / B3', v: '100% ruh1 (KV spill) / 100% ruh2 (cold archive)' },
          { k: 'Free blocks', v: '4 (D0–3·B5 erased, identical pressure to gc-std)' }
        ],
        ops: []
      },
      {
        id: 'gf02', phase: 'Submission',
        title: 'Write SQE (OPC 01h, DTYPE = 02h, PID = 0) queued in SQ1 slot 2 + doorbell',
        actors: ['uring', 'blk', 'drv', 'dram_sq', 'ssd_bar'], focus: ['drv', 'dram_sq', 'ssd_bar'],
        packets: [
          { path: ['uring', 'blk', 'drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · OPC 01h · DTYPE 02h · PID 0' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · SQ1TDBL ← 3' }
        ],
        detail: "Training step N writes its 16 KiB checkpoint shard with `CDW12.DTYPE = 02h` and `CDW13.DSPEC = 0000h` (`PHNDL 0 → RUH 0`), placing the SQE in `SQ1` slot 2 and ringing `SQ1TDBL = 3`.",
        spec: 'NVM Cmd Set 1.3 §3.3.6 Fig 71–72',
        fields: [
          { k: 'CDW0 / SLBA', v: 'CID 4502h · OPC 01h · SLBA 0x50_0010 · NLB = 3' },
          { k: 'CDW12 / CDW13', v: 'DTYPE = 02h · DSPEC = 0000h (PHNDL 0)' }
        ],
        ops: [sqput(2, 'W · PID 0 ckpt', '#2563EB'), sqt(3), db('SQ1TDBL', 3)]
      },
      {
        id: 'gf03', phase: 'DMA',
        title: 'SQE fetch + 16 KiB DMA into ssd_wbuf; ssd_fdp steers to RU 0.1 (B1·P4)',
        actors: ['ssd_fetch', 'ssd_dma', 'ssd_fdp', 'dram_buf', 'ssd_wbuf'], focus: ['ssd_dma', 'ssd_fdp', 'ssd_wbuf'],
        packets: [
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch', 'ssd_fw', 'ssd_fdp'], kind: 'sqe', label: 'PHNDL 0 → RUH 0 → RU 0.1' },
          { path: ['dram_buf', 'iommu', 'rc', 'pcie', 'ssd_dma', 'ssd_wbuf'], kind: 'data_w', label: '16 KiB → cells 0–3 (ruh0)' }
        ],
        detail: "`ssd_fetch` reads slot 2 (`sqh = 3`), `ssd_dma` pulls the 16 KiB shard into `ssd_wbuf` (`ruh0`), and `ssd_fdp` routes the write to `RUH 0`'s open Reclaim Unit `RU 0.1` at `D0–3·B1·P4`.",
        spec: 'NVMe Base 2.4 §8.1.12',
        fields: [
          { k: 'Host write bytes', v: '16,384 B' },
          { k: 'Target RU', v: 'RU 0.1 (D0–3·B1·P4 · isolated from ruh1/ruh2)' }
        ],
        ops: [
          tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', true), sqh(3),
          wput(0, 'ckpt N +0', 'ruh0'), wput(1, 'ckpt N +1', 'ruh0'),
          wput(2, 'ckpt N +2', 'ruh0'), wput(3, 'ckpt N +3', 'ruh0'),
          cnt('hostWriteB', 16384)
        ]
      },
      {
        id: 'gf04', phase: 'NAND',
        title: 'ONFI programs D0–3·B1·P4 (ruh0); Write CQE posted to CQ1 slot 2',
        actors: ['ssd_wbuf', 'ssd_ftl', 'ssd_ecc', 'ssd_onfi', 'nand', 'dram_cq'], focus: ['ssd_onfi', 'nand', 'dram_cq'],
        packets: [
          { path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'nand', label: '80h…10h · 16 KiB → D0–3·B1·P4' },
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'CQE · CID 4502h ✓' }
        ],
        detail: "`ssd_ftl` maps `0x50_0010..13 → D0–3·B1·P4`, advances `RUH 0` pointer to `P5`, programs the stripe via `ssd_ecc` + `ssd_onfi`, and posts the Write completion to `CQ1` slot 2.",
        spec: 'NVMe Base 2.4 §4.2.1 · ONFI',
        fields: [
          { k: 'Committed stripe', v: 'D0–3·B1·P4 (valid · tag ruh0)' },
          { k: 'RUH 0 write ptr', v: 'P4 → P5' }
        ],
        ops: L(
          l2p('0x50_0010..13', 'D0–3·B1·P4', null, 'ckpt N → RU 0.1'),
          ruh('ruh0', 'RU 0.1 (D0–3·B1)', 'P5'),
          set4(1, 4, 'valid', 'ruh0'), wclr('all'),
          cnt('nandWriteB', 16384), cnt('c0hMediaWritten', 16384),
          cqput(2, 'CID 4502 ✓ RUH0', 1), cqt(3), sqclr(2)
        )
      },
      {
        id: 'gf05', phase: 'Submission',
        title: 'Old checkpoint deleted → Dataset Management (OPC 09h, AD = 1 Deallocate)',
        actors: ['app', 'uring', 'blk', 'drv', 'dram_sq', 'ssd_bar'], focus: ['drv', 'dram_sq', 'ssd_bar'],
        packets: [
          { path: ['app', 'uring', 'blk', 'drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · OPC 09h DSM · AD=1 · 32 LBAs' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'CQ1HDBL ← 3 · SQ1TDBL ← 4' }
        ],
        detail: "Once checkpoint N is durable, PyTorch DCP unlinks `ckpt_N_minus_1.distcp` (or overwrites its entire LBA range). With `discard` / `blkdev_issue_discard()`, the filesystem submits `Dataset Management (OPC 09h)` in `SQ1` slot 3 with `CDW10.NR = 0` (1 range) and `CDW11.AD = 1` (bit 2, Attribute – Deallocate), ringing `SQ1TDBL = 4`.",
        spec: 'NVM Cmd Set 1.3 §3.3.3 Fig 44–47 (OPC 09h Dataset Management)',
        fields: [
          { k: 'CDW0', v: '0x4503_0009 (CID 4503h · OPC 09h Dataset Mgmt)' },
          { k: 'CDW10.NR', v: '00h (1 × 16-byte Range Descriptor via PRP1)' },
          { k: 'CDW11.AD', v: 'bit 2 = 1b (Deallocate logical block ranges)' }
        ],
        ops: [
          cqh(3), db('CQ1HDBL', 3), cqclr(2),
          sqput(3, 'DSM 09h · Dealloc', '#16A34A'),
          sqt(4), db('SQ1TDBL', 4)
        ]
      },
      {
        id: 'gf06', phase: 'Fetch',
        title: 'Controller fetches OPC 09h SQE and DMA-reads the 16 B Range 0 descriptor',
        actors: ['ssd_fetch', 'ssd_dma', 'iommu', 'dram_sq', 'dram_buf'], focus: ['ssd_fetch', 'ssd_dma', 'dram_buf'],
        packets: [
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch'], kind: 'sqe', label: 'CplD · OPC 09h SQE' },
          { path: ['dram_buf', 'iommu', 'rc', 'pcie', 'ssd_dma', 'ssd_fw'], kind: 'map', label: '16 B DSM Range 0 · SLBA 0x10_0000 · LLB 32' }
        ],
        detail: "`ssd_fetch` reads slot 3 (`sqh = 4`) and `ssd_dma` pulls the 16-byte Range Definition (`CATTR` bytes `03:00` = 0, 1-based `LLB` bytes `07:04` = `32`, `SLBA` bytes `15:08` = `0x0010_0000`) describing all 32 blocks (128 KiB) of retired checkpoint N-1.",
        spec: 'NVM Cmd Set 1.3 §3.3.3 Fig 47 · OCP DSSD 2.7 §4.13',
        fields: [
          { k: 'Range 0 [03:00] CATTR', v: '0x0000_0000' },
          { k: 'Range 0 [07:04] LLB', v: '32 logical blocks (1-based = 128 KiB)' },
          { k: 'Range 0 [15:08] SLBA', v: '0x0000_0000_0010_0000 (entire ckpt N-1)' }
        ],
        ops: [
          sqh(4),
          tlb('0x0000_0000_FFD8_0000', '0x0000_0013_4400_0000', false)
        ]
      },
      {
        id: 'gf07', phase: 'FTL',
        title: 'FTL unmaps all 32 LBAs → every page in RU 0.0 (D0–3·B0) invalidates together!',
        actors: ['ssd_fw', 'ssd_ftl', 'ssd_dram', 'nand', 'dram_cq'], focus: ['ssd_ftl', 'ssd_dram', 'nand'],
        packets: [
          { path: ['ssd_fw', 'ssd_ftl', 'ssd_dram'], kind: 'map', label: 'unmap 0x10_0000..1F → B0 32/32 invalid' },
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'CQE · DSM 09h ✓' }
        ],
        detail: "`ssd_ftl` clears all 32 L2P entries in `ssd_dram` to the deallocated token (OCP `§4.13` requires subsequent reads of deallocated LBAs to return deterministic `00h`) and marks every single page in `D0–3·B0` invalid at the same instant. Because FDP prevented `ruh1` and `ruh2` from ever landing in `B0`, zero live stragglers remain.",
        spec: 'OCP DSSD 2.7 §4.13 (Deallocation) · NVMe Base 2.4 §8.1.12',
        fields: [
          { k: 'RU 0.0 (D0–3·B0)', v: '0 / 32 valid · 32 / 32 invalid (100% dead!)' },
          { k: 'DSM latency', v: '< Threshold A (monitored in OCP C3h TRIM bucket)' }
        ],
        ops: L(
          fill4(0, 0, 7, 'invalid', 'ruh0'),
          l2p('0x10_0000..1F', 'DEALLOCATED', 'D0–3·B0·P0–7', 'DSM 09h: whole RU 0.0 invalidated'),
          cqput(3, 'DSM 09h ✓', 1), cqt(4), sqclr(3)
        )
      },
      {
        id: 'gf08', phase: 'GC',
        title: 'ssd_gc inspects RU 0.0: 0 / 32 valid pages — zero NAND reads or copies!',
        actors: ['ssd_gc', 'ssd_fdp', 'drv', 'dram_cq'], focus: ['ssd_gc', 'ssd_fdp', 'nand'],
        packets: [
          { path: ['ssd_fdp', 'ssd_gc'], kind: 'gc', label: 'RU 0.0 valid == 0 → skip relocation!' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · CQ1HDBL ← 4' }
        ],
        detail: "The host reaps the DSM completion (`CQ1HDBL = 4`), while `ssd_gc` checks victim candidates. `RU 0.0` (`B0`) has `0` valid pages out of 32: `ssd_gc` skips the ONFI read phase, skips LDPC decode, skips staging into `ssd_wbuf`, and leaves spare block `B5` completely untouched (`gcRelocated = 0 B`).",
        spec: 'NVMe Base 2.4 §8.1.12 · Vendor FTL',
        fields: [
          { k: 'Victim RU 0.0 valid', v: '0 / 32 (0.0% valid vs 18.8% in gc-std)' },
          { k: 'GC reads / writes', v: '0 B read · 0 B relocated' }
        ],
        ops: [
          cqh(4), db('CQ1HDBL', 4), cqclr(3),
          note('FDP payoff: RU 0.0 is 100% invalid — 0 valid pages to read or relocate!')
        ]
      },
      {
        id: 'gf09', phase: 'NAND',
        title: 'Direct ONFI block erase 60h–D0h reclaims all 4 dies of B0 (+4 freeBlocks → 8)',
        actors: ['ssd_gc', 'ssd_onfi', 'nand'], focus: ['ssd_onfi', 'nand'],
        packets: [{ path: ['ssd_gc', 'ssd_onfi', 'nand'], kind: 'nand', label: '60h · B0 addr · D0h → +4 clean blocks' }],
        detail: "`ssd_onfi` issues a single parallel block erase across `D0–3·B0` (`tBERS ≈ 3.5 ms`). All 32 units (`128 KiB`) return directly to the free pool (`freeBlocks` climbs `4 → 8`), yielding 32 net free units instead of the 26 net units gained in `gc-std`.",
        spec: 'ONFI Block Erase · NVMe Base 2.4 §5.2.13.1.31 (MBE)',
        fields: [
          { k: 'Erased RU', v: 'RU 0.0 (D0–3·B0) → 32 / 32 units free' },
          { k: 'Free blocks', v: '4 → 8 (B0 + B5 both completely erased)' }
        ],
        ops: L(erase4(0), cnt('freeBlocks', 4)), ms: 2400
      },
      {
        id: 'gf10', phase: 'FTL',
        title: 'ssd_fdp returns clean B0 to the Endurance Group Reclaim Unit pool',
        actors: ['ssd_gc', 'ssd_fdp', 'ssd_dram'], focus: ['ssd_gc', 'ssd_fdp'],
        packets: [{ path: ['ssd_gc', 'ssd_fdp'], kind: 'map', label: 'B0 → free RU pool · MBE += 128 KiB' }],
        detail: "`ssd_fdp` returns erased superblock `B0` to the Endurance Group's free Reclaim Unit pool (ready to be assigned to `RUH 0`, `RUH 1`, or `RUH 2` whenever an active RU fills) and increments `Media Bytes Erased (MBE)` in `LID 22h` (bytes `47:32`).",
        spec: 'NVMe Base 2.4 §5.2.13.1.31 Fig 300 (LID 22h MBE) · §8.1.12',
        fields: [
          { k: 'LID 22h [47:32] MBE', v: '+131,072 B (128 KiB erased cleanly)' },
          { k: 'Spare block B5', v: 'untouched (0 GC wear on B5)' }
        ],
        ops: []
      },
      {
        id: 'gf11', phase: 'Telemetry',
        title: 'LID 22h (HBMW == MBMW) & OCP LID C0h confirm WAF = 1.00 vs 2.50 in gc-std',
        actors: ['ssd_fdp', 'ssd_telem'], focus: ['ssd_fdp', 'ssd_telem'],
        packets: [{ path: ['ssd_fdp', 'ssd_telem'], kind: 'log', label: 'LID 22h MBMW/HBMW = 1.00 · C0h PMUW = 16 KiB' }],
        detail: "Comparing `gc-fdp` directly against `gc-std`: both performed a `16 KiB` checkpoint write at `freeBlocks = 4` and reclaimed one 32-unit superblock, yet FDP wrote `16 KiB` to NAND (`WAF = 1.00`, `0 B` GC reads) versus `40 KiB` (`WAF = 2.50`, `24 KiB` GC reads) without FDP—confirmed identically by NVMe `LID 22h` (`HBMW = MBMW = 16,384 B`) and OCP `LID C0h` `SMART-1`.",
        spec: 'NVMe Base 2.4 §5.2.13.1.31 (LID 22h) · OCP DSSD 2.7 §4.8.6 SMART-1',
        fields: [
          { k: 'LID 22h HBMW / MBMW', v: '16,384 B / 16,384 B → WAF 1.00' },
          { k: 'OCP C0h SMART-1 PMUW', v: '16,384 B (60% less NAND wear than gc-std)' },
          { k: 'OCP C0h SMART-2 PMUR', v: '0 B internal GC reads (p999 read latency intact)' },
          { k: 'Free blocks after GC', v: '8 (vs 4 in gc-std)' }
        ],
        ops: [note('LID 22h & C0h: HBMW = MBMW = 16 KiB → WAF 1.00 (vs WAF 2.50 without FDP)')]
      }
    ],
    outcome: [
      { k: 'Host / NAND writes', v: '16 KiB / 16 KiB → WAF 1.00 (vs 2.50 in gc-std)' },
      { k: 'GC relocated bytes', v: '0 B (vs 24 KiB relocated without FDP)' },
      { k: 'Deallocate cmd', v: 'Dataset Management OPC 09h (CDW11.AD = 1)' },
      { k: 'Telemetry proof', v: 'LID 22h HBMW == MBMW · OCP LID C0h SMART-1' }
    ]
  });

  /* ======================================================================
   * 8 · GPUDirect Storage (cuFile) — Peer-to-Peer DMA Straight to GPU HBM
   * ==================================================================== */
  S.push({
    id: 'gds-read',
    group: 'Accelerator Path',
    title: 'GPUDirect Storage (cuFile) — Peer-to-Peer DMA Straight to GPU HBM',
    workload: { name: 'Multi-GPU training tensor-shard streaming', stack: 'PyTorch / DALI → cuFileRead() → nvidia-fs.ko → nvme.ko P2P', io: '16 KiB Read (02h) → PCIe Switch P2P → GPU BAR1 (HBM)' },
    summary: 'Instead of bouncing read payloads through `dram_buf` and a second CPU/CUDA copy, `nvidia-fs` pins GPU `BAR1` (`hbm`) pages and hands P2P bus addresses to `nvme.ko`, so `ssd_dma` streams Memory Write TLPs across `pcie` → `pcie_sw` → `hbm` without touching host DRAM.',
    accent: '#059669',
    init: L(
      qpark(1),
      fill4(2, 0, 7, 'valid', 'host'),
      cset('freeBlocks', 18)
    ),
    steps: [
      {
        id: 'gd01', phase: 'Workload',
        title: 'PyTorch training step calls cuFileRead() targeting a GPU HBM tensor',
        actors: ['gpu', 'hbm', 'app'], focus: ['gpu', 'hbm', 'app'],
        packets: [{ path: ['gpu', 'app'], kind: 'sqe', label: 'cuFileRead(fh, devPtr_hbm, 16 KiB)' }],
        detail: "In conventional dataloader pipelines, the SSD DMAs into a host DRAM bounce buffer (`dram_buf`) and `cudaMemcpyAsync` copies the bytes back out across the Root Complex into `hbm`—traversing PCIe twice and taxing CPU memory channels. With NVIDIA GPUDirect Storage (`cuFile`), the training loop passes a `cudaMalloc` `hbm` pointer straight to `cuFileRead()`.",
        spec: 'NVIDIA GDS (cuFile API · libcufile)',
        fields: [
          { k: 'Target buffer', v: 'CUDA device VA 0x7F04_8000_0000 (in GPU HBM)' },
          { k: 'Transfer size', v: '16,384 B (4 × 4 KiB tensor shard slice)' },
          { k: 'Host bounce buffer', v: 'none (0 B allocated in dram_buf)' }
        ],
        ops: []
      },
      {
        id: 'gd02', phase: 'Host Stack',
        title: 'nvidia-fs.ko pins GPU BAR1 aperture pages backing the HBM allocation',
        actors: ['app', 'uring', 'gpu', 'hbm'], focus: ['app', 'uring', 'gpu', 'hbm'],
        packets: [
          { path: ['app', 'uring'], kind: 'map', label: 'ioctl NVFS_IOCTL_READ' },
          { path: ['uring', 'hbm'], kind: 'map', label: 'nvidia_p2p_get_pages() → BAR1 pin' }
        ],
        detail: "`cuFileBufRegister()` and `nvidia-fs.ko` invoke the GPU driver's `nvidia_p2p_get_pages()` API (`uring` represents the VFS/`nvidia-fs` kernel shim here) to pin the physical `hbm` pages and map them through the GPU's 64-bit PCIe `BAR1` prefetchable window (`0x0000_0280_4400_0000`), preventing page migration while DMA is in flight.",
        spec: 'NVIDIA GDS (nvidia-fs.ko · GPU BAR1 P2P API)',
        fields: [
          { k: 'GPU BAR1 aperture', v: '64-bit prefetchable @ 0x0000_0280_0000_0000' },
          { k: 'Pinned BAR1 range', v: '0x0000_0280_4400_0000 .. 0x0000_0280_4400_3FFF' },
          { k: 'Page granularity', v: '64 KiB GPU page split into 4 × 4 KiB NVMe PRPs' }
        ],
        ops: []
      },
      {
        id: 'gd03', phase: 'Translate',
        title: 'P2P DMA map builds BAR1 bus addresses and writes the 3-entry PRP List',
        actors: ['blk', 'drv', 'pcie_sw', 'dram_prp'], focus: ['drv', 'dram_prp', 'pcie_sw'],
        packets: [
          { path: ['uring', 'blk', 'drv'], kind: 'map', label: 'P2P sg_table → nvme.ko' },
          { path: ['drv', 'cpu', 'dram_prp'], kind: 'map', label: 'PRP List · 3 × GPU BAR1 addrs' }
        ],
        detail: "The PCIe P2P DMA layer verifies that the NVMe drive and GPU sit under the same `pcie_sw` fabric (with PCIe ACS P2P Request Redirect cleared so TLPs do not detour up to `rc`) and hands four 4 KiB PCIe bus addresses to `nvme.ko`. `PRP1` holds `0x280_4400_0000`, and a `dram_prp` PRP List page holds the remaining three BAR1 page addresses.",
        spec: 'Linux kernel (pci_p2pdma) · NVMe Base 2.4 §4.3.1 · PCIe Base (ACS)',
        fields: [
          { k: 'PRP1 (GPU BAR1 p0)', v: '0x0000_0280_4400_0000' },
          { k: 'PRP2 (host list)', v: '0x0000_0000_FFF6_8000 (in dram_prp)' },
          { k: 'PRP List [0..2]', v: '0x280_4400_1000 · …2000 · …3000 (GPU BAR1)' },
          { k: 'PCIe switch ACS', v: 'P2P direct routing enabled on pcie_sw' }
        ],
        ops: []
      },
      {
        id: 'gd04', phase: 'Submission',
        title: 'nvme.ko writes standard Read (OPC 02h) SQE in SQ1 slot 1',
        actors: ['drv', 'dram_sq'], focus: ['drv', 'dram_sq'],
        packets: [{ path: ['drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · OPC 02h · NLB 3 · PRP → BAR1' }],
        detail: "To the NVMe protocol and SSD firmware, this is an ordinary `Read (OPC 02h)` command (`SLBA = 0x0180_4200`, `NLB = 3`): no special GDS opcode exists because PCIe memory space unifies host DRAM and peer device BAR apertures.",
        spec: 'NVM Cmd Set 1.3 §3.3.4 Fig 53–54',
        fields: [
          { k: 'CDW0 / NSID', v: '0x2041_0002 (CID 2041h · PSDT 00b · OPC 02h) · NSID 1' },
          { k: 'CDW10–11 SLBA', v: '0x0000_0000_0180_4200' },
          { k: 'CDW12', v: '0x0000_0003 (NLB = 3 → 16,384 B)' }
        ],
        ops: [sqput(1, 'R · GDS BAR1', '#059669')]
      },
      {
        id: 'gd05', phase: 'Doorbell',
        title: 'Host CPU rings SQ1TDBL ← 2 across Root Complex & PCIe switch',
        actors: ['drv', 'cpu', 'rc', 'pcie_sw', 'pcie', 'ssd_bar'], focus: ['rc', 'pcie_sw', 'ssd_bar'],
        packets: [{ path: ['drv', 'cpu', 'rc', 'pcie_sw', 'pcie', 'ssd_bar'], kind: 'doorbell', label: 'MWr · SQ1TDBL ← 2' }],
        detail: "Control-plane traffic (doorbells, SQE fetch, CQE, MSI-X) stays tiny (`~100 B` per I/O) and runs on the host CPU and `dram_sq`/`dram_cq`, while the multi-kilobyte data plane will bypass `rc` entirely.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.1',
        fields: [
          { k: 'MMIO write', v: '0xFB40_1008 ← 0x0000_0002' },
          { k: 'Control vs Data split', v: 'Control on CPU/DRAM · Data P2P to GPU HBM' }
        ],
        ops: [sqt(2), db('SQ1TDBL', 2)]
      },
      {
        id: 'gd06', phase: 'Fetch',
        title: 'Controller fetches 64 B SQE & 24 B PRP List from host DRAM (88 B total)',
        actors: ['ssd_fetch', 'ssd_dma', 'pcie', 'pcie_sw', 'rc', 'iommu', 'dram_sq', 'dram_prp'], focus: ['ssd_fetch', 'rc', 'iommu', 'dram_sq', 'dram_prp'],
        packets: [
          { path: ['dram_sq', 'iommu', 'rc', 'pcie_sw', 'pcie', 'ssd_fetch'], kind: 'sqe', label: 'CplD · Read SQE 64 B' },
          { path: ['dram_prp', 'iommu', 'rc', 'pcie_sw', 'pcie', 'ssd_dma'], kind: 'map', label: 'CplD · 3 BAR1 PRP entries (24 B)' }
        ],
        detail: "`ssd_fetch` reads the 64-byte SQE from `dram_sq` (`sqh = 2`) and `ssd_dma` reads the 24-byte PRP List from `dram_prp` via `iommu`. Those 88 bytes of descriptors are the only inbound reads `rc` services for the entire command.",
        spec: 'NVMe Base 2.4 §4.3.1 · NVMe PCIe Transport 1.4 §3.4',
        fields: [
          { k: 'Host DRAM reads', v: '64 B SQE + 24 B PRP List = 88 B total' },
          { k: 'Loaded DMA targets', v: '4 × 4 KiB @ 0x0000_0280_4400_0000..3000' }
        ],
        ops: [
          tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', true),
          tlb('0x0000_0000_FFF6_8000', '0x0000_0001_2E11_8000', false),
          sqh(2)
        ]
      },
      {
        id: 'gd07', phase: 'FTL',
        title: 'FTL resolves LBA 0x0180_4200..03 across 4 dies (D0–3·B2·P4)',
        actors: ['ssd_fw', 'ssd_ftl', 'ssd_dram'], focus: ['ssd_ftl', 'ssd_dram'],
        packets: [{ path: ['ssd_fw', 'ssd_ftl', 'ssd_dram', 'ssd_ftl'], kind: 'map', label: 'L2P[0x0180_4200..03] → D0–3·B2·P4' }],
        detail: "`ssd_ftl` misses `ssd_wbuf`, looks up the four consecutive LBAs in `ssd_dram`, and finds them striped across dies `0–3` at `B2·P4`, enabling 4-way parallel die sensing.",
        spec: 'Vendor FTL',
        fields: [
          { k: 'LBA 0x0180_4200..03', v: 'D0·B2·P4 · D1·B2·P4 · D2·B2·P4 · D3·B2·P4' }
        ],
        ops: [l2pr('0x0180_4200..03', 'D0–3·B2·P4')]
      },
      {
        id: 'gd08', phase: 'NAND',
        title: 'Parallel ONFI read 00h–30h on dies 0–3 + LDPC hard decode',
        actors: ['ssd_onfi', 'nand', 'ssd_ecc'], focus: ['ssd_onfi', 'nand', 'ssd_ecc'],
        packets: [
          { path: ['ssd_ftl', 'ssd_onfi', 'nand'], kind: 'nand', label: '00h…30h × 4 dies · B2·P4' },
          { path: ['nand', 'ssd_onfi', 'ssd_ecc'], kind: 'data_r', label: '16 KiB + parity → LDPC decode' }
        ],
        detail: "All four channels sense `B2·P4` simultaneously (`tR ≈ 60 µs`) and stream four 4 KiB codewords through `ssd_ecc` hard-decision LDPC decode into `ssd_dma`.",
        spec: 'ONFI · OCP DSSD 2.7 SMART-2',
        fields: [
          { k: 'Parallelism', v: '4 channels × 4 KiB = 16 KiB in single tR window' },
          { k: 'ECC status', v: '4 / 4 codewords passed hard-decision LDPC' }
        ],
        ops: set4(2, 4, 'read', 'host'), ms: 2400
      },
      {
        id: 'gd09', phase: 'DMA',
        title: 'Peer-to-Peer DMA: 64 × MWr 256 B route pcie → pcie_sw → GPU HBM!',
        actors: ['ssd_dma', 'pcie', 'pcie_sw', 'hbm'], focus: ['ssd_dma', 'pcie', 'pcie_sw', 'hbm', 'gpu'],
        packets: [
          { path: ['ssd_ecc', 'ssd_dma', 'pcie', 'pcie_sw', 'hbm'], kind: 'data_r', label: 'P2P MWr × 64 · 16 KiB → GPU BAR1 (HBM)' }
        ],
        detail: "`ssd_dma` emits 64 posted 256-byte 64-bit Memory Write TLPs addressed to `0x0000_0280_4400_0000..3FFF`. `pcie_sw` decodes that address against its downstream GPU port's prefetchable BAR1 window and switches every packet straight into `hbm`—`rc`, `iommu`, and `dram_buf` are completely bypassed!",
        spec: 'PCIe Base (Switch BAR Aperture Routing) · NVIDIA GDS',
        fields: [
          { k: 'P2P route', v: 'ssd_dma → pcie → pcie_sw → GPU BAR1 → hbm' },
          { k: 'Root Complex payload', v: '0 B (dram_buf & CPU memory bus untouched)' },
          { k: 'TLPs', v: '64 × 4DW MWr 256 B (64-bit BAR1 addressing)' }
        ],
        ops: L(
          set4(2, 4, 'valid', 'host'),
          cnt('c0hMediaRead', 16384), cnt('hostReadB', 16384),
          note('P2P DMA: 16 KiB switched directly via pcie_sw → GPU BAR1 (0 B through Root Complex)')
        ), ms: 2600
      },
      {
        id: 'gd10', phase: 'Completion',
        title: 'Controller posts 16 B CQE to host dram_cq slot 1 behind P2P writes',
        actors: ['ssd_fw', 'ssd_dma', 'pcie_sw', 'rc', 'iommu', 'dram_cq'], focus: ['ssd_dma', 'pcie_sw', 'rc', 'dram_cq'],
        packets: [
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'pcie_sw', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'MWr 16 B · CQE CID 2041h · P=1' }
        ],
        detail: "After pushing the last data TLP, `ssd_dma` sends the 16-byte CQE (`SQHD = 2`, `P = 1`, `Status = 00h`) addressed to `dram_cq` (`IOVA 0xFFF7_0010`), which `pcie_sw` routes upstream through `rc` and `iommu` into host DRAM.",
        spec: 'NVMe Base 2.4 §4.2.1 · PCIe Base (Posted Write Ordering)',
        fields: [
          { k: 'CQE DW2 / DW3', v: 'SQID 1 · SQHD 2 · CID 2041h · P 1 · Status 00h' },
          { k: 'Target', v: 'dram_cq slot 1 @ IOVA 0xFFF7_0010 (IOTLB hit)' }
        ],
        ops: [
          tlb('0x0000_0000_FFF7_0000', '0x0000_0001_2F3F_0000', true),
          cqput(1, 'CID 2041 ✓ GDS', 1), cqt(2), sqclr(1)
        ]
      },
      {
        id: 'gd11', phase: 'Interrupt',
        title: 'MSI-X vector 1 wakes nvme.ko → CQ1HDBL ← 2 & nvidia-fs completion',
        actors: ['ssd_dma', 'rc', 'cpu', 'drv', 'dram_cq', 'ssd_bar'], focus: ['cpu', 'drv', 'dram_cq', 'ssd_bar'],
        packets: [
          { path: ['ssd_dma', 'pcie', 'pcie_sw', 'rc', 'iommu', 'cpu'], kind: 'irq', label: 'MSI-X · vector 1' },
          { path: ['drv', 'cpu', 'rc', 'pcie_sw', 'pcie', 'ssd_bar'], kind: 'doorbell', label: 'MWr · CQ1HDBL ← 2' }
        ],
        detail: "MSI-X interrupts `cpu`, `nvme.ko` reaps `CQ1` slot 1 and writes `CQ1HDBL = 2`, and `nvidia-fs` completes the synchronous/async `cuFileRead()` handle back to userspace.",
        spec: 'NVMe PCIe Transport 1.4 §3.1.2.2 · §3.5',
        fields: [
          { k: 'CQ1HDBL', v: '0xFB40_100C ← 0x0000_0002' },
          { k: 'cuFileRead return', v: '16,384 B transferred' }
        ],
        ops: [cqh(2), db('CQ1HDBL', 2), cqclr(1)]
      },
      {
        id: 'gd12', phase: 'Workload',
        title: 'GPU Tensor Cores consume the shard directly from HBM at TB/s bandwidth',
        actors: ['hbm', 'gpu', 'app'], focus: ['gpu', 'hbm'],
        packets: [{ path: ['hbm', 'gpu'], kind: 'data_r', label: 'HBM3 load → Tensor Cores (0 host copies)' }],
        detail: "The training kernel on `gpu` reads the tensor slice immediately out of `hbm` over the multi-TB/s on-package HBM bus—eliminating host bounce-buffer memory traffic, cutting end-to-end load latency, and scaling across 8-GPU PCIe-switched nodes without saturating CPU root ports.",
        spec: 'NVIDIA GDS · CUDA Stream Execution',
        fields: [
          { k: 'Host DRAM payload', v: '0 B (vs 32 KiB R+W bounce without GDS)' },
          { k: 'Root Complex payload', v: '104 B control vs 16,384 B P2P data' }
        ],
        ops: []
      }
    ],
    outcome: [
      { k: 'P2P data path', v: 'nand → ssd_ecc → ssd_dma → pcie → pcie_sw → hbm' },
      { k: 'Host DRAM bounce', v: '0 B (dram_buf & Root Complex bypassed for payload)' },
      { k: 'NVMe command', v: 'Standard Read OPC 02h with GPU BAR1 PRPs' },
      { k: 'GPU readiness', v: 'Tensor immediately resident in HBM for SMs' }
    ]
  });

  /* ======================================================================
   * 9 · Power-Loss Protection Mid-Write — Hold-Up Flush (OCP §7.8)
   * ==================================================================== */
  S.push({
    id: 'plp-flush',
    group: 'Reliability & OCP',
    title: 'Power-Loss Protection Mid-Write — Hold-Up Flush & Recovery (OCP §7.8)',
    workload: { name: 'Abrupt rack 12V blackout during checkpoint save', stack: '32 KiB acknowledged in ssd_wbuf → ssd_plp hold-up → pSLC NAND flush', io: '8 × 4 KiB buffered blocks + dirty L2P journal · 0 data loss' },
    summary: 'Eight acknowledged 4 KiB checkpoint blocks sit in volatile `ssd_wbuf` when rack `12V` drops. Hold-up capacitors (`ssd_plp`) power the controller and NAND long enough to fence PCIe, drain `ssd_wbuf` plus the dirty `ssd_dram` L2P journal into reserved NAND pages (`100% → 78% → 52% → 28%`), shut down cleanly, and recover within OCP `TTR` (`Incomplete Shutdowns = 0`).',
    accent: '#DC2626',
    init: L(
      qpark(4),
      fill4(0, 0, 7, 'valid', 'host'),
      fill4(1, 0, 3, 'valid', 'host'),
      cset('freeBlocks', 16),
      cset('PLP Start Count', 3),
      cset('Incomplete Shutdowns', 0),
      pwr('on'),
      plp(100)
    ),
    steps: [
      {
        id: 'p01', phase: 'Buffer',
        title: '32 KiB of acknowledged checkpoint writes sit in volatile ssd_wbuf (PLP 100%)',
        actors: ['ssd_wbuf', 'ssd_plp', 'dram_sq'], focus: ['ssd_wbuf', 'ssd_plp', 'dram_sq'],
        packets: [{ path: ['ssd_plp', 'ssd_wbuf'], kind: 'power', label: 'PLP healthy (100%) · FID C6h 15-min test ok' }],
        detail: "Eight 4 KiB checkpoint blocks (`32 KiB`, `LBA 0x40_8000..07`) have already received `CQE` completions and sit in `ssd_wbuf` cells 0–7 awaiting full-stripe coalescing, while one unacknowledged write sits un-fetched in `SQ1` slot 4. Periodic non-disruptive capacitor self-tests (`Set Features FID C6h`, default 15 min, `OCP §7.8 PLP-2..4`) confirm `LID C0h SMART-19 Capacitor Health = 100%`, and `FID C2h` (`PLP Failure Mode`, `SROWTM-13`) is set to force Read-Only (`01b`) or Write-Through (`10b`) if capacitor margin ever fails.",
        spec: 'OCP DSSD 2.7 §7.8 PLP-1..4 · §4.15.5 FID C2h · §4.15.13 FID C6h',
        fields: [
          { k: 'Acknowledged in wbuf', v: 'cells 0–7 = 32,768 B (must survive power loss, PLP-1)' },
          { k: 'Unfetched in SQ1[4]', v: 'CID 5019h (no CQE posted → not yet durable)' },
          { k: 'FID C6h / SMART-19', v: '15-min health check · Capacitor Health = 100%' },
          { k: 'FID C2h failure mode', v: '01b Read-Only (or 10b Write-Through) on cap fault' }
        ],
        ops: [
          wput(0, 'ckpt 40_8000'), wput(1, 'ckpt 40_8001'), wput(2, 'ckpt 40_8002'), wput(3, 'ckpt 40_8003'),
          wput(4, 'ckpt 40_8004'), wput(5, 'ckpt 40_8005'), wput(6, 'ckpt 40_8006'), wput(7, 'ckpt 40_8007'),
          sqput(4, 'W · CID 5019'), sqt(5), db('SQ1TDBL', 5),
          cnt('hostWriteB', 32768)
        ]
      },
      {
        id: 'p02', phase: 'Power',
        title: 'Abrupt rack 12V rail collapse! Voltage supervisor trips PWR_FAIL#',
        actors: ['pcie', 'ssd_bar', 'ssd_plp', 'ssd_fw', 'ssd_telem'], focus: ['pcie', 'ssd_plp', 'ssd_fw', 'ssd_telem'],
        packets: [
          { path: ['pcie', 'ssd_plp', 'ssd_fw'], kind: 'power', label: '12V UVLO trip → NMI PWR_FAIL#' },
          { path: ['ssd_fw', 'ssd_telem'], kind: 'log', label: 'C0h PLP Start Count 3 → 4' }
        ],
        detail: "Rack `12V` drops below the drive's undervoltage threshold. Hardware debounce circuitry (`OCP §7.8 PLP-5`, preventing false triggers on brownout ripple) asserts a non-maskable `PWR_FAIL#` interrupt to `ssd_fw` and immediately increments `LID C0h` `PLP Start Count` (`SMART-24`, bytes `175:160`, `3 → 4`).",
        spec: 'OCP DSSD 2.7 §7.8 PLP-5 · §4.8.6 SMART-24 (PLP Start Count)',
        fields: [
          { k: 'Input rail', v: '12V_AUX / 12V < UVLO (~9.8 V) · PERST# imminent' },
          { k: 'C0h [175:160] SMART-24', v: 'PLP Start Count: 3 → 4 (excludes FID C6h tests)' }
        ],
        ops: [pwr('fail'), cnt('PLP Start Count', 1), note('12V supply lost: PWR_FAIL# asserted, C0h PLP Start Count = 4')]
      },
      {
        id: 'p03', phase: 'Power',
        title: 'PMIC isolates host 12V and switches onto ssd_plp hold-up bank (100% → 78%)',
        actors: ['ssd_plp', 'ssd_fw', 'ssd_dram', 'ssd_onfi'], focus: ['ssd_plp', 'ssd_fw', 'ssd_onfi'],
        packets: [
          { path: ['ssd_plp', 'ssd_fw', 'ssd_dram'], kind: 'power', label: 'hold-up rail active · cap energy 78%' },
          { path: ['ssd_plp', 'ssd_onfi', 'nand'], kind: 'power', label: 'NAND VCC / VCCQ sustained' }
        ],
        detail: "An input isolation FET blocks reverse current into the dying host backplane while the boost/buck PMIC switches internal rails (`0.8V` core, `1.1V` `ssd_dram`, `2.5V/1.2V` `nand`) onto the polymer/tantalum capacitor bank (`E = ½ C (V_init² − V_min²)`, ~45 ms budget). Initial rail switchover and SERDES shutdown draw `ssd_plp` from `100%` to `78%`.",
        spec: 'OCP DSSD 2.7 §7.8 PLP-1 · SMART-19',
        fields: [
          { k: 'Power state', v: 'HOLDUP (isolated from host PCIe slot power)' },
          { k: 'Capacitor energy', v: '100% → 78% (~35 ms usable hold-up remaining)' }
        ],
        ops: [pwr('holdup'), plp(78)]
      },
      {
        id: 'p04', phase: 'Fetch',
        title: 'ssd_fetch fences PCIe & sheds PHY power; unacknowledged SQ1[4] dropped cleanly',
        actors: ['ssd_fetch', 'ssd_dma', 'ssd_fw', 'dram_sq'], focus: ['ssd_fetch', 'ssd_dma', 'ssd_fw'],
        packets: [{ path: ['ssd_fw', 'ssd_fetch', 'ssd_dma'], kind: 'power', label: 'halt SQ fetch & PCIe PHY → save ~2.5 W' }],
        detail: "`ssd_fw` halts `ssd_fetch` and `ssd_dma` and powers down the PCIe Gen5 PHY lanes so no TLP reads hit a collapsing Root Complex and every remaining millijoule goes to `ssd_ecc`, `ssd_onfi`, and `nand`. Dropping unfetched `SQ1` slot 4 is 100% spec-legal because no `CQE` was ever posted for `CID 5019h`.",
        spec: 'OCP DSSD 2.7 §7.8 PLP-1 · NVMe Base 2.4 (Write Atomicity)',
        fields: [
          { k: 'PCIe bus-master', v: 'disabled (SERDES powered down to save hold-up)' },
          { k: 'SQ1 slot 4 (CID 5019h)', v: 'never acknowledged → discarded without corruption' },
          { k: 'Flush obligation', v: '32 KiB in ssd_wbuf + dirty ssd_dram L2P journal' }
        ],
        ops: [sqclr(4)]
      },
      {
        id: 'p05', phase: 'NAND',
        title: 'Emergency flush Wave 1: cells 0–3 (16 KiB) program reserved pSLC B5·P0',
        actors: ['ssd_plp', 'ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], focus: ['ssd_plp', 'ssd_wbuf', 'ssd_onfi', 'nand'],
        packets: [
          { path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'nand', label: 'pSLC 80h…10h · cells 0–3 → D0–3·B5·P0' }
        ],
        detail: "Firmware drains `ssd_wbuf` cells 0–3 (`16 KiB`) through `ssd_ecc` into pre-erased emergency superblock `D0–3·B5` operated in single-bit `pSLC` mode (`tPROG ≈ 250 µs` vs ~1.5 ms TLC), cutting program time and energy per bit by ~5×.",
        spec: 'OCP DSSD 2.7 §7.8 PLP-1 · ONFI pSLC Emergency Program',
        fields: [
          { k: 'Wave 1 target', v: 'D0–3·B5·P0 (16 KiB in pSLC fast-program mode)' },
          { k: 'Elapsed hold-up time', v: '≈ 1.4 ms' }
        ],
        ops: L(
          set4(5, 0, 'prog', 'host'),
          wclr(0), wclr(1), wclr(2), wclr(3)
        ), ms: 2300
      },
      {
        id: 'p06', phase: 'NAND',
        title: 'Emergency flush Wave 2: cells 4–7 (16 KiB) program B5·P1 (PLP 78% → 52%)',
        actors: ['ssd_plp', 'ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], focus: ['ssd_plp', 'ssd_wbuf', 'ssd_onfi', 'nand'],
        packets: [
          { path: ['ssd_plp', 'ssd_onfi'], kind: 'power', label: 'cap energy 78% → 52%' },
          { path: ['ssd_wbuf', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'nand', label: 'pSLC 80h…10h · cells 4–7 → D0–3·B5·P1' }
        ],
        detail: "Wave 1 finishes (`D0–3·B5·P0` valid) and Wave 2 drains the remaining four cells (`4–7`, `16 KiB`) into `D0–3·B5·P1`. Capacitor charge steps down to `52%` as all 4 dies draw simultaneous program current.",
        spec: 'OCP DSSD 2.7 §7.8 PLP-1',
        fields: [
          { k: 'Wave 2 target', v: 'D0–3·B5·P1 (all 32 KiB user data now in NAND)' },
          { k: 'Write buffer', v: '8 / 8 cells drained' },
          { k: 'Capacitor energy', v: '78% → 52%' }
        ],
        ops: L(
          set4(5, 0, 'valid', 'host'),
          set4(5, 1, 'prog', 'host'),
          wclr(4), wclr(5), wclr(6), wclr(7),
          plp(52),
          cnt('nandWriteB', 32768), cnt('c0hMediaWritten', 32768)
        ), ms: 2300
      },
      {
        id: 'p07', phase: 'FTL',
        title: 'Dirty ssd_dram L2P journal & commit CRC flush to B5·P2 (PLP 52% → 28%)',
        actors: ['ssd_plp', 'ssd_dram', 'ssd_ftl', 'ssd_ecc', 'ssd_onfi', 'nand'], focus: ['ssd_plp', 'ssd_ftl', 'ssd_dram', 'nand'],
        packets: [
          { path: ['ssd_dram', 'ssd_ftl', 'ssd_ecc', 'ssd_onfi', 'nand'], kind: 'map', label: 'L2P delta journal + commit footer → B5·P2' }
        ],
        detail: "User pages in NAND are useless if their `LBA → PPA` pointers evaporate with volatile `ssd_dram`. `ssd_ftl` serializes all uncheckpointed L2P delta logs, sequence numbers, and a cryptographic/CRC clean-shutdown footer into `D0–3·B5·P2`, drawing `ssd_plp` down to `28%`.",
        spec: 'OCP DSSD 2.7 §7.8 PLP-1 · §7.2.2 INCS-4',
        fields: [
          { k: 'Journal stripe', v: 'D0–3·B5·P2 (L2P deltas for 0x40_8000..07 + CRC)' },
          { k: 'Capacitor energy', v: '52% → 28% (healthy safety margin above UV cutoff)' }
        ],
        ops: L(
          set4(5, 1, 'valid', 'host'),
          set4(5, 2, 'prog', 'host'),
          l2p('0x40_8000..07', 'D0–3·B5·P0–1', null, 'PLP pSLC dump + journal @ B5·P2'),
          plp(28),
          cnt('c0hMediaWritten', 16384)
        ), ms: 2300
      },
      {
        id: 'p08', phase: 'Power',
        title: 'All dies report 70h READY → NAND WP# latched & safe power-off (28% left)',
        actors: ['ssd_plp', 'ssd_onfi', 'nand', 'ssd_fw'], focus: ['ssd_plp', 'ssd_fw', 'ssd_onfi', 'nand'],
        packets: [{ path: ['nand', 'ssd_onfi', 'ssd_fw'], kind: 'power', label: '70h RDY=1 · assert NAND WP# → SAFE' }],
        detail: "`D0–3·B5·P2` finishes programming (`70h` status `RDY = 1, FAIL = 0`). `ssd_onfi` asserts hardware `WP#` (Write Protect) across all flash dies so rail decay cannot glitch a wordline, and the PMIC powers the ASIC down cleanly with `28%` capacitor margin to spare.",
        spec: 'OCP DSSD 2.7 §7.8 · §7.2.2 (Clean PLP Shutdown)',
        fields: [
          { k: 'Power state', v: 'SAFE (all user data + L2P metadata committed)' },
          { k: 'Remaining cap margin', v: '28% (~9.4 ms total flush time vs ~45 ms budget)' },
          { k: 'SMART-15 Incomplete', v: '0 (flush completed before UV dropout)' }
        ],
        ops: L(
          set4(5, 2, 'valid', 'host'),
          pwr('safe'),
          note('PLP flush complete in ~9.4 ms with 28% capacitor energy margin remaining')
        )
      },
      {
        id: 'p09', phase: 'Power',
        title: 'Rack 12V restores → ssd_plp recharges to 100% & passes PLP-3 boot self-test',
        actors: ['pcie', 'ssd_plp', 'ssd_fw'], focus: ['pcie', 'ssd_plp', 'ssd_fw'],
        packets: [{ path: ['pcie', 'ssd_plp', 'ssd_fw'], kind: 'power', label: '12V restored · charge 100% · PLP-3 test PASS' }],
        detail: "Rack power returns and PCIe link trains. Per `OCP §7.8 PLP-3`, before accepting any host writes, firmware charges `ssd_plp` back to `100%` and runs a timed discharge self-test to measure capacitance and ESR. (Had the bank failed, firmware would send a PLP Loss AEN and enter Read-Only or Write-Through mode per `FID C2h`.)",
        spec: 'OCP DSSD 2.7 §7.8 PLP-3 · §4.15.5 FID C2h (SROWTM-13)',
        fields: [
          { k: 'Power state', v: 'ON · Hold-up bank recharged to 100%' },
          { k: 'Boot PLP-3 self-test', v: 'PASS (normal write-back mode enabled)' }
        ],
        ops: L(pwr('on'), plp(100), qpark(0))
      },
      {
        id: 'p10', phase: 'FTL',
        title: 'FTL replays B5 PLP journal into ssd_dram within OCP TTR ≤ 1 s (§7.2.1)',
        actors: ['nand', 'ssd_onfi', 'ssd_ecc', 'ssd_ftl', 'ssd_dram'], focus: ['ssd_ftl', 'ssd_dram', 'nand'],
        packets: [
          { path: ['nand', 'ssd_onfi', 'ssd_ecc', 'ssd_ftl', 'ssd_dram'], kind: 'map', label: 'replay B5·P0–2 journal → restore L2P' }
        ],
        detail: "Host `nvme.ko` sets `CC.EN = 1` (`BAR0 + 14h`). `ssd_ftl` reads `D0–3·B5·P2`, verifies the clean-commit CRC marker, reconstructs `ssd_dram` L2P entries for `LBA 0x40_8000..07 → D0–3·B5·P0–1`, and asserts `CSTS.RDY = 1` in `420 ms`—well within `OCP §7.2.1 TTR-1` (`≤ 1 s` to complete `Identify`).",
        spec: 'OCP DSSD 2.7 §7.2.1 TTR-1 (Time to Ready ≤ 1 s)',
        fields: [
          { k: 'CC.EN → CSTS.RDY', v: '420 ms (OCP TTR-1 limit: ≤ 1,000 ms)' },
          { k: 'Recovered mappings', v: '8 / 8 blocks (0x40_8000..07 → D0–3·B5·P0–1)' }
        ],
        ops: [
          l2pr('PLP footer B5·P2', 'CRC valid · 8 LBAs restored'),
          cnt('c0hMediaRead', 16384)
        ]
      },
      {
        id: 'p11', phase: 'Host Stack',
        title: 'Training job verifies checkpoint shard CRC and re-issues only unfetched CID 5019h',
        actors: ['ssd_bar', 'pcie', 'rc', 'drv', 'app'], focus: ['app', 'drv', 'ssd_bar'],
        packets: [{ path: ['ssd_bar', 'pcie', 'rc', 'cpu', 'drv', 'app'], kind: 'cqe', label: 'CSTS.RDY = 1 · checkpoint N intact' }],
        detail: "After reboot, PyTorch DCP validates the last completed checkpoint manifest: all `32 KiB` that received CQEs before the blackout match their SHA-256/CRC32C checksums, and training resumes cleanly from that checkpoint step.",
        spec: 'NVMe Base 2.4 §3.1.3.2 (CC / CSTS) · PyTorch DCP',
        fields: [
          { k: 'Acknowledged writes', v: '32,768 B / 32,768 B intact (0 silent corruption)' },
          { k: 'LID 02h Critical Warn', v: '00h (bit 3 Read-Only = 0b, bit 4 Backup Failed = 0b)' }
        ],
        ops: []
      },
      {
        id: 'p12', phase: 'Telemetry',
        title: 'OCP Log C0h audit: PLP Start Count = 4, Incomplete Shutdowns = 0',
        actors: ['ssd_telem', 'ssd_plp'], focus: ['ssd_telem', 'ssd_plp'],
        packets: [{ path: ['ssd_plp', 'ssd_telem'], kind: 'log', label: 'C0h SMART-24 = 4 · SMART-15 = 0 · SMART-19 = 100%' }],
        detail: "Fleet health monitoring reads `OCP LID C0h`: `SMART-24 PLP Start Count` incremented `3 → 4`, `SMART-19 Capacitor Health` reads `100%`, and `SMART-15 Incomplete Shutdowns` (bytes `115:112`, `OCP §7.2.2 INCS-4`) remains `0`—proving the hold-up subsystem absorbed the outage cleanly.",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-15 · SMART-19 · SMART-24 · §7.2.2 INCS-4',
        fields: [
          { k: 'C0h [175:160] SMART-24', v: 'PLP Start Count = 4 (+1 emergency event)' },
          { k: 'C0h [115:112] SMART-15', v: 'Incomplete Shutdowns = 0' },
          { k: 'C0h [129:128] SMART-19', v: 'Capacitor Health = 100%' },
          { k: 'User data WAF', v: '32 KiB NAND user data / 32 KiB host = 1.00 (+16 KiB journal)' }
        ],
        ops: [note('OCP C0h verified: PLP Start Count = 4, Incomplete Shutdowns = 0, TTR = 420 ms')]
      }
    ],
    outcome: [
      { k: 'Protected payload', v: '32 KiB wbuf + 16 KiB L2P journal flushed in ~9.4 ms' },
      { k: 'Capacitor trajectory', v: '100% → 78% → 52% → 28% safe → 100% recharged' },
      { k: 'Recovery TTR', v: '420 ms (OCP §7.2.1 TTR-1 ≤ 1 s)' },
      { k: 'OCP LID C0h', v: 'PLP Start Count 4 · Incomplete Shutdowns 0' },
      { k: 'Configured features', v: 'FID C6h health interval · FID C2h failure mode' }
    ]
  });

  /* ======================================================================
   * 10 · Tail-Latency Spike → OCP Latency Monitor (C3h/C5h), LID 08h & NVMe-MI
   * ==================================================================== */
  S.push({
    id: 'telemetry',
    group: 'Reliability & OCP',
    title: 'Tail-Latency Spike — OCP Latency Monitor (C3h/C5h), Telemetry (08h) & OOB NVMe-MI',
    workload: { name: 'Online LLM inference KV-cache read p9999 outlier', stack: 'nvme.ko Read + AEN / LID C3h & 08h + BMC MCTP / NVMe-MI 2.2', io: '4 KiB Read outlier (112 ms ≥ Thr C) + In-band DMA & OOB SMBus triage' },
    summary: 'A 4 KiB read hits erase-suspend contention and soft-LDPC read-retries, completing above `Threshold C`. `ssd_telem` increments `LID C3h` Bucket 3, fires the `FID C5h` Debug Log Trigger to latch a `LID 08h` snapshot (`128 B Reason ID` + `DA1` stats + `DA2` `16 Event FIFOs`), raises an `AEN`, and serves `bmc` `NVMe-MI` health/log polls out-of-band over `smbus`.',
    accent: '#0891B2',
    init: L(
      qpark(6),
      fill4(1, 0, 7, 'valid', 'host'),
      fill4(3, 0, 7, 'valid', 'host'),
      cset('freeBlocks', 16),
      cset('Soft ECC Error Count', 0),
      lat(0), lat(0), lat(0), lat(1)
    ),
    steps: [
      {
        id: 't01', phase: 'Submission',
        title: 'Inference worker submits 4 KiB Read (02h) while FID C5h guards latency buckets',
        actors: ['app', 'uring', 'drv', 'dram_sq', 'ssd_bar'], focus: ['drv', 'dram_sq', 'ssd_bar'],
        packets: [
          { path: ['app', 'uring', 'blk', 'drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'SQE · OPC 02h · SLBA 0x0772_1004' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · SQ1TDBL ← 7' }
        ],
        detail: "At boot the fleet agent configured OCP `Latency Monitor` via `Set Features (FID C5h)` (`4 KiB` payload `LMDS-1..9`: `Active Threshold A = 5 ms [00h]`, `B = 25 ms [04h]`, `C = 100 ms [13h]`, and `Debug Log Trigger Enable` armed on Read Bucket 3 `≥ Threshold C`), plus pre-posted an Admin `Asynchronous Event Request (OPC 0Ch)`. Now `nvme.ko` submits a 4 KiB `Read (02h)` in `SQ1` slot 6 (`SQ1TDBL ← 7`).",
        spec: 'OCP DSSD 2.7 §4.15.11 FID C5h (LMDS-1..8) · §4.8.9 LID C3h',
        fields: [
          { k: 'FID C5h thresholds', v: 'Thr A = 5 ms (00h) · B = 25 ms (04h) · C = 100 ms (13h)' },
          { k: 'LMDS-8 Debug Trigger', v: 'armed on Read Bucket 3 (latency ≥ Threshold C)' },
          { k: 'Read SQE (slot 6)', v: 'CID 6088h · OPC 02h · SLBA 0x0772_1004 · NLB = 0' }
        ],
        ops: [sqput(6, 'R · CID 6088'), sqt(7), db('SQ1TDBL', 7)]
      },
      {
        id: 't02', phase: 'Fetch',
        title: 'SQE fetch latches t0 command arrival timestamp in ssd_telem',
        actors: ['ssd_fetch', 'ssd_fw', 'ssd_telem', 'dram_sq'], focus: ['ssd_fetch', 'ssd_fw', 'ssd_telem'],
        packets: [
          { path: ['dram_sq', 'iommu', 'rc', 'pcie', 'ssd_fetch', 'ssd_fw'], kind: 'sqe', label: 'CplD · SQE 64 B → start timer t0' }
        ],
        detail: "`ssd_fetch` pulls slot 6 (`sqh = 7`) and `ssd_fw` records the hardware arrival timestamp `t_0`. Per `OCP §22.1`, Latency Monitor measures purely controller-internal time from SQE fetch to CQE PCIe post—excluding host queueing or interrupt-handler delays.",
        spec: 'OCP DSSD 2.7 §22.1–22.2 (Command Latency Measurement Window)',
        fields: [
          { k: 'Start event (t0)', v: 'SQE fetched into controller (SQ1 slot 6)' },
          { k: 'Stop event (t1)', v: 'CQE posted to host CQ1' }
        ],
        ops: [tlb('0x0000_0000_FFF8_0000', '0x0000_0001_2F40_0000', true), sqh(7)]
      },
      {
        id: 't03', phase: 'NAND',
        title: 'Die 3 erase contention + charge-loss wordline forces 5 read-retries & soft-LDPC',
        actors: ['ssd_ftl', 'ssd_dram', 'ssd_onfi', 'nand', 'ssd_ecc'], focus: ['ssd_ftl', 'ssd_ecc', 'ssd_onfi', 'nand'],
        packets: [
          { path: ['ssd_ftl', 'ssd_onfi', 'nand'], kind: 'nand', label: 'D3·B3·P6 · erase wait + 5× Vref shift' },
          { path: ['nand', 'ssd_onfi', 'ssd_ecc'], kind: 'data_r', label: 'soft-bit reads → soft-decision LDPC' }
        ],
        detail: "`ssd_ftl` maps `0x0772_1004 → D3·B3·P6`, where two tail hazards collide: Die 3 is busy finishing a background block erase / calibration stall, and wordline `P6` fails hard-decision LDPC, escalating through five shifted-`V_ref` read-retry tables and multi-strobe soft-decision LDPC decode (`LID C0h SMART-7 Soft ECC Error Count += 1`) before recovering all 4,096 B cleanly.",
        spec: 'OCP DSSD 2.7 §4.8.6 SMART-7 (Soft ECC Error Count) · ONFI Read-Retry',
        fields: [
          { k: 'Target PPA', v: 'D3·B3·P6 (die contention + retention drift)' },
          { k: 'Recovery escalations', v: 'hard LDPC fail → 5× Vref retry → soft LDPC pass' },
          { k: 'C0h SMART-7', v: 'Soft ECC Error Count: 0 → 1' }
        ],
        ops: [
          l2pr('0x0772_1004', 'D3·B3·P6'),
          nset(3, 3, 6, 'read', 'host'),
          cnt('Soft ECC Error Count', 1)
        ], ms: 2600
      },
      {
        id: 't04', phase: 'Completion',
        title: 'Recovered 4 KiB DMA’d to dram_buf; CQE posted at t1 − t0 = 112 ms (≥ Thr C)',
        actors: ['ssd_ecc', 'ssd_dma', 'dram_buf', 'dram_cq'], focus: ['ssd_dma', 'dram_buf', 'dram_cq'],
        packets: [
          { path: ['ssd_ecc', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], kind: 'data_r', label: 'MWr × 16 · 4 KiB clean data' },
          { path: ['ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'CQE · CID 6088h · Status 00h (112 ms)' }
        ],
        detail: "The 4 KiB payload reaches `dram_buf` bit-exact (`Status = 00h`—no unrecovered media error), and the CQE lands in `CQ1` slot 6. However, `t_1 − t_0 = 112 ms` exceeded `Active Threshold C (100 ms)`, turning a silent p9999 tail spike into a tracked event.",
        spec: 'NVMe Base 2.4 §4.2.1 · OCP DSSD 2.7 §22.2',
        fields: [
          { k: 'Command status', v: '00h Successful Completion (zero bit errors)' },
          { k: 'Measured latency', v: '112 ms ≥ Active Threshold C (100 ms)' }
        ],
        ops: [
          nset(3, 3, 6, 'valid', 'host'),
          tlb('0x0000_0000_FFD4_0000', '0x0000_0013_1120_0000', false),
          cnt('c0hMediaRead', 4096), cnt('hostReadB', 4096),
          cqput(6, 'CID 6088 ✓ 112ms', 1), cqt(7), sqclr(6)
        ]
      },
      {
        id: 't05', phase: 'Telemetry',
        title: 'ssd_telem increments LID C3h Read Bucket 3 & fires FID C5h Debug Trigger',
        actors: ['ssd_fw', 'ssd_telem', 'drv', 'dram_cq'], focus: ['ssd_fw', 'ssd_telem'],
        packets: [{ path: ['ssd_fw', 'ssd_telem'], kind: 'log', label: 'C3h Read B3++ (112 ms) → Debug Log Trigger!' }],
        detail: "While the host reaps `CQ1` slot 6 (`CQ1HDBL = 7`), `ssd_telem` increments `Active Bucket Counter 3` Read (`lat(3)`), latches `112 ms` in `Active Measured Latency` (`LMDATA-17`, bytes `215:192`) alongside the NVMe timestamp (`LMDATA-15`), snapshots Static Bucket counters (`LMDATA-20..23`), and fires the one-shot `FID C5h` `Debug Log Trigger` (`OCP §22.4`).",
        spec: 'OCP DSSD 2.7 §4.8.9 LMDATA-11..23 (LID C3h) · §22.4 Debug Logs',
        fields: [
          { k: 'LID C3h Read Bucket 3', v: '0 → 1 (commands ≥ Threshold C 100 ms)' },
          { k: 'LMDATA-17 Measured', v: '0070h = 112 ms + 64-bit NVMe Timestamp' },
          { k: 'LMDATA-20..23 Static', v: 'frozen snapshot preserved across bucket window' },
          { k: 'FID C5h Debug Trigger', v: 'FIRED (one-shot latch until host discards/resets)' }
        ],
        ops: [
          cqh(7), db('CQ1HDBL', 7), cqclr(6),
          lat(3),
          note('C3h Read Bucket 3 incremented (112 ms ≥ 100 ms Thr C) → FID C5h Debug Trigger fired')
        ]
      },
      {
        id: 't06', phase: 'Telemetry',
        title: 'Controller freezes LID 08h snapshot: 128B Reason ID + DA1 stats + DA2 16 Event FIFOs',
        actors: ['ssd_telem', 'ssd_dram'], focus: ['ssd_telem', 'ssd_dram'],
        packets: [{ path: ['ssd_dram', 'ssd_telem'], kind: 'log', label: 'freeze LID 08h · 128B Reason + DA1 + DA2 16 FIFOs' }],
        detail: "Triggered by the outlier error condition (`OCP §4.9 TEL-21`), `ssd_telem` captures a `Telemetry Controller-Initiated` log (`LID 08h`, setting byte 382 `Data Available = 01h` and bumping byte 383 `Generation Number`): populating the `128-byte Reason Identifier` (bytes `384:511`, `OCP §4.9.8 TELRI-1..6`), `Data Area 1 (DA1)` non-I/O-impacting `C0h/02h/09h` statistics (`TEL-23`), and `Data Area 2 (DA2)` ring buffers across up to `16 Event FIFOs` (`§4.9.4 / §4.9.16`) recording Die 3's exact retry trace.",
        spec: 'NVMe Base 2.4 §5.2.13.1.9 Fig 223 (LID 08h) · OCP DSSD 2.7 §4.9.2–4.9.16',
        fields: [
          { k: 'LID 08h [383:382]', v: 'Data Available = 01h · Generation Number++' },
          { k: 'LID 08h [511:384]', v: '128 B OCP Reason Identifier (Error ID + File/Line + VU)' },
          { k: 'Data Area 1 (DA1)', v: 'Tagged Statistic Descriptors (C0h / 02h / 09h)' },
          { k: 'Data Area 2 (DA2)', v: '16 Event FIFOs (timestamped FW/FTL/NAND debug events)' }
        ],
        ops: [note('LID 08h captured: 128B Reason ID + DA1 Statistics + DA2 16 Event FIFOs')]
      },
      {
        id: 't07', phase: 'Interrupt',
        title: 'Pre-posted Admin AER completes with Telemetry Notice AEN (LID 08h) + MSI-X 0',
        actors: ['ssd_telem', 'ssd_fw', 'ssd_dma', 'dram_cq', 'cpu', 'drv'], focus: ['ssd_telem', 'ssd_dma', 'dram_cq', 'cpu'],
        packets: [
          { path: ['ssd_telem', 'ssd_fw', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_cq'], kind: 'cqe', label: 'Admin CQE · AEN Notice · LID 08h' },
          { path: ['ssd_dma', 'pcie', 'rc', 'iommu', 'cpu', 'drv'], kind: 'irq', label: 'MSI-X vector 0 (Admin CQ0)' }
        ],
        detail: "Rather than making the host poll `LID 08h`, the controller completes the host's standing Admin `Asynchronous Event Request (OPC 0Ch)` with `CQE DW0` reporting Asynchronous Event Type `02h` (Notice), Async Event Info `02h` (Telemetry Log Changed), and Log Page Identifier `08h`, waking `nvme.ko` via Admin MSI-X vector 0.",
        spec: 'NVMe Base 2.4 §5.2.2 Fig 150–151 (Asynchronous Event Request)',
        fields: [
          { k: 'Admin CQE DW0 [02:00]', v: '010b = Notice event' },
          { k: 'Admin CQE DW0 [15:08]', v: '02h = Telemetry Log Changed' },
          { k: 'Admin CQE DW0 [23:16]', v: '08h = Telemetry Controller-Initiated Log' }
        ],
        ops: []
      },
      {
        id: 't08', phase: 'Submission',
        title: 'Host submits Admin Get Log Page (OPC 02h) for LID C3h and LID 08h',
        actors: ['app', 'drv', 'dram_sq', 'ssd_bar'], focus: ['drv', 'dram_sq', 'ssd_bar'],
        packets: [
          { path: ['app', 'drv', 'cpu', 'dram_sq'], kind: 'sqe', label: 'Admin SQE · OPC 02h · LID C3h & 08h' },
          { path: H2D_MMIO, kind: 'doorbell', label: 'MWr · SQ0TDBL (BAR0 + 1000h) ← 1' }
        ],
        detail: "`nvme.ko` emits a udev/netlink telemetry event, waking the host collector (`nvme-cli ocp latency-monitor-log` + `telemetry-log`). The driver posts Admin `Get Log Page (OPC 02h)` commands on `SQ0` (`SQ0TDBL @ BAR0 + 1000h`)—keeping `CDW10.RAE = 1` while streaming `LID 08h` 512-byte blocks and clearing `RAE = 0` on the final block to re-arm the notice.",
        spec: 'NVMe Base 2.4 §5.2.13 Fig 200–204 (OPC 02h Get Log Page · RAE)',
        fields: [
          { k: 'Admin OPC / Doorbell', v: 'OPC 02h Get Log Page · SQ0TDBL @ 0xFB40_1000' },
          { k: 'Read 1: LID C3h', v: '512 B (NUMD = 127 · Latency Monitor Log)' },
          { k: 'Read 2: LID 08h', v: 'Header + DA1 + DA2 (RAE = 1 until last chunk, then 0)' }
        ],
        ops: [db('SQ0TDBL', 1)]
      },
      {
        id: 't09', phase: 'DMA',
        title: 'Controller DMAs 512 B LID C3h & LID 08h DA1/DA2 payload into host dram_buf',
        actors: ['ssd_telem', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], focus: ['ssd_telem', 'ssd_dma', 'dram_buf'],
        packets: [
          { path: ['ssd_telem', 'ssd_dma', 'pcie', 'rc', 'iommu', 'dram_buf'], kind: 'log', label: 'DMA · LID C3h (512 B) + LID 08h DA1/DA2' }
        ],
        detail: "`ssd_dma` writes the `512 B` `LID C3h` snapshot and `LID 08h` `DA1/DA2` blocks into `dram_buf` and completes Admin `CQ0` (`CQ0HDBL @ BAR0 + 1004h`). Host tooling translates the numeric Statistic and Event IDs in `DA1/DA2` into human-readable names using the `Telemetry String Log (LID C9h)` (`OCP §4.9 TEL-24`).",
        spec: 'OCP DSSD 2.7 §4.8.9 (C3h) · §4.9 (07h/08h & String Log C9h)',
        fields: [
          { k: 'In-band logs retrieved', v: 'LID C3h (512 B) + LID 08h (Header + DA1 + DA2)' },
          { k: 'Decoder table', v: 'OCP LID C9h Telemetry String Log → ASCII event names' }
        ],
        ops: [db('CQ0HDBL', 1)]
      },
      {
        id: 't10', phase: 'OOB',
        title: 'Simultaneously out-of-band: BMC polls SSD over SMBus/I3C using MCTP + NVMe-MI',
        actors: ['bmc', 'smbus', 'ssd_telem'], focus: ['bmc', 'smbus', 'ssd_telem'],
        packets: [
          { path: ['bmc', 'smbus', 'ssd_telem'], kind: 'mgmt', label: 'MCTP (Type 04h) · NVMe-MI Health Poll 01h' }
        ],
        detail: "Completely independent of the host CPU, OS, and PCIe link (continuing to work even if the host hangs or PCIe resets), the rack's `bmc` (OCP DC-SCM) sends an `MCTP` packet (`Message Type 04h = NVMe-MI`, `IC = 1` with CRC-32C polynomial `1EDC6F41h` MIC) over the 2-wire `smbus`/`I3C` sideband to the drive's Management Endpoint: `NVM Subsystem Health Status Poll (MI OPC 01h)` and `Controller Health Status Poll (MI OPC 02h)`.",
        spec: 'NVMe-MI 2.2 §3.2.1 (MCTP Packet & MIC) · §5.5–5.6 (Health Status Poll)',
        fields: [
          { k: 'Physical / Transport', v: 'SMBus/I2C or I3C sideband → MCTP (Msg Type 04h, IC=1)' },
          { k: 'NVMe-MI command', v: 'NMIMT = 01b (NVMe-MI Cmd) · OPC 01h / 02h Health Poll' },
          { k: 'Host CPU / PCIe load', v: '0 TLPs · 0 interrupts · 0 host driver involvement' }
        ],
        ops: []
      },
      {
        id: 't11', phase: 'OOB',
        title: 'SSD Management Endpoint returns Health Status & tunneled LID C0h / C3h over SMBus',
        actors: ['ssd_telem', 'smbus', 'bmc'], focus: ['bmc', 'smbus', 'ssd_telem'],
        packets: [
          { path: ['ssd_telem', 'smbus', 'bmc'], kind: 'mgmt', label: 'NVMe-MI Resp · CCSF + Admin GetLog C0h / C3h' }
        ],
        detail: "Over `smbus`, `ssd_telem`'s Management Endpoint returns Composite Controller Status Flags (`CCSF`), composite temperature, spare %, and—in response to an `NVMe-MI` tunneled Admin `Get Log Page (OPC 02h)` message (`NMIMT = 02b`, segmented into `64 B` MCTP Transmission Units)—delivers `LID C0h` (`SMART-7 Soft ECC = 1`) and `LID C3h` (`Read Bucket 3 = 1`) directly to `bmc`.",
        spec: 'NVMe-MI 2.2 §5.6 Fig 104–105 · §6.3 Fig 144 (MI Admin Get Log Page)',
        fields: [
          { k: 'Health Poll response', v: 'CCSF · Temp 44 °C · Spare 100% · CWARN 00h' },
          { k: 'MI Admin tunnel', v: 'NMIMT = 02b · Admin OPC 02h → LID C0h & C3h (64 B MTU)' }
        ],
        ops: [note('OOB NVMe-MI 2.2: BMC retrieved Health Status + LID C0h/C3h over SMBus with 0 PCIe traffic')]
      },
      {
        id: 't12', phase: 'OOB',
        title: 'BMC exports Redfish alert while host pinpoints Die 3 retry in DA2 Event FIFO',
        actors: ['bmc', 'app', 'ssd_telem'], focus: ['bmc', 'ssd_telem', 'app'],
        packets: [
          { path: ['dram_buf', 'cpu', 'app'], kind: 'log', label: 'DA2 FIFO decoded: Die 3 erase stall + 5× retry' }
        ],
        detail: "Fleet observability gets instant dual-plane triage: `bmc` publishes the `LID C0h / C3h` outlier counter to cluster Redfish telemetry, while the host decodes `LID 08h` `DA2` Event FIFO #4 via `LID C9h` to confirm a transient Die 3 erase-suspend + soft-LDPC recovery (healthy media, no drive replacement needed) and clears/re-arms the `FID C5h` debug log trigger (`LMDS-9`).",
        spec: 'OCP DSSD 2.7 §4.9.15–16 · §4.15.11.1 LMDS-9 · Redfish / OCP DC-SCM',
        fields: [
          { k: 'Root cause (DA2 FIFO)', v: 'Die 3 tBERS suspend wait + 5× Vref soft-LDPC pass' },
          { k: 'Fleet action', v: 'healthy media → keep drive in pool, re-arm FID C5h' },
          { k: 'Host-Initiated peer', v: 'LID 07h available anytime on-demand without error trigger' }
        ],
        ops: []
      }
    ],
    outcome: [
      { k: 'Outlier captured', v: '4 KiB Read @ 112 ms ≥ Threshold C (100 ms) → C3h B3 = 1' },
      { k: 'Latency Monitor', v: 'FID C5h trigger → frozen LID C3h Static + Timestamp' },
      { k: 'Telemetry LID 08h', v: '128 B Reason ID + DA1 stats + DA2 16 Event FIFOs + AEN' },
      { k: 'OOB NVMe-MI 2.2', v: 'BMC ↔ SMBus MCTP Health Poll + tunneled LID C0h/C3h' }
    ]
  });

  window.IOPATH_SCENARIOS = S;
})();
