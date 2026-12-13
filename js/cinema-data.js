/* ==========================================================================
   IOPath Cinema — Dark Silicon Keynote 3D Host-to-NAND Data Model
   Classic browser IIFE (file:// & HTTPS safe, zero build step).
   Exposes window.IOPATH_CINEMA_DATA
   ========================================================================== */
(function () {
  'use strict';

  /* Exact 3D anchor coordinates in Dark Silicon Keynote World (X: -25 .. +25) */
  var ANCHORS = {
    cpu:      { id: 'cpu',      label: 'Host CPU & io_uring',      sub: 'User/Kernel SQE Builder',      pos: [-21.0, 2.2, -1.5], color: '#38BDF8', zone: 'HOST' },
    ddr5:     { id: 'ddr5',     label: 'DDR5 · SQ/CQ & PRPs',      sub: 'Circular Rings + 4 KiB Pages', pos: [-15.8, 3.2, -5.2], color: '#60A5FA', zone: 'HOST' },
    iommu:    { id: 'iommu',    label: 'Root Complex · IOMMU',     sub: 'IOTLB IOVA -> Phys Transl.',   pos: [-12.2, 2.4,  2.8], color: '#22D3EE', zone: 'HOST' },
    pcie:     { id: 'pcie',     label: 'PCIe Gen5 x4 Link',        sub: '32 GT/s Differential Pairs',   pos: [ -7.2, 1.4, -0.2], color: '#A78BFA', zone: 'FABRIC' },
    bar0:     { id: 'bar0',     label: 'BAR0 MMIO Doorbells',      sub: 'SQ1TDBL 1008h / CQ1HDBL',      pos: [ -1.2, 2.2, -4.8], color: '#F59E0B', zone: 'SSD CTRL' },
    asic:     { id: 'asic',     label: 'NVMe Ctrl SoC & FTL',      sub: 'DMA · L2P Map · FDP/GC',       pos: [  3.6, 2.1, -0.5], color: '#818CF8', zone: 'SSD CTRL' },
    dramPlp:  { id: 'dramPlp',  label: 'PLP DRAM & Hold-Up Caps',  sub: 'Write Buffer · Tantalum Bank', pos: [  3.6, 2.0,  6.2], color: '#FBBF24', zone: 'SSD CTRL' },
    ldpc:     { id: 'ldpc',     label: 'LDPC ECC Engine',          sub: 'Hard/Soft Codeword Parity',    pos: [  8.2, 2.2, -2.4], color: '#34D399', zone: 'SSD CTRL' },
    onfi:     { id: 'onfi',     label: 'ONFI 5.1 4-Ch Bus',        sub: '2400 MT/s Toggle Interleave',  pos: [ 12.2, 0.9,  2.6], color: '#2DD4BF', zone: 'MEDIA' },
    nand:     { id: 'nand',     label: '3D NAND Dies (Planes/WL)', sub: '4 Dies · 8 Planes · 24 Blks',  pos: [ 19.2, 2.6,  0.0], color: '#10B981', zone: 'MEDIA' }
  };

  /* Three Cinematic Guided Journeys (28 total high-detail stages) */
  var JOURNEYS = [
    {
      id: 'write',
      label: '16 KiB NVMe Write',
      short: 'Write Path (12)',
      accent: '#38BDF8',
      stages: [
        {
          id: 'w-01',
          num: '01 / 12',
          zone: 'HOST PLATFORM · KERNEL / USER',
          title: 'App & io_uring Build the 64-Byte NVMe Write SQE',
          badge: 'SUBMISSION',
          summary: 'The AI checkpoint thread prepares a 16 KiB dirty tensor slab and enqueues an asynchronous write via `io_uring` and `blk-mq`. Instead of locking a single controller queue, core 6 formats a cache-line-aligned 64-byte `SQE` targeting hardware Submission Queue `SQ1` with zero lock contention.',
          packetSpec: [
            { k: 'OPCODE', v: '01h · NVM Write' },
            { k: 'TRANSFER', v: '16 KiB (NLB = 3)' },
            { k: 'SLBA', v: '0x0040_2000' },
            { k: 'CID', v: '0x3027' }
          ],
          activeActors: ['cpu'],
          camPos: [-27.5, 9.5, 11.5],
          camTarget: [-20.0, 1.2, -2.0],
          beams: [
            { from: [-22.6, 2.0, -2.0], to: [-19.4, 2.0, -1.0], color: '#38BDF8', speed: 1.4, label: 'io_uring -> blk-mq' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-02',
          num: '02 / 12',
          zone: 'HOST MEMORY · DDR5',
          title: 'Circular SQ1 Slot & 4-Page PRP List Staged in Host DDR5',
          badge: 'MEMORY RING',
          summary: 'The NVMe driver writes the 64-byte `SQE` into `DDR5` ring slot `SQ1[3]`, setting `PRP1` to page 0 (`0xFFE0_0000`) and `PRP2` to a 3-entry `PRP List` pointing to physical pages 1–3. A store barrier (`wmb()`) ensures every payload byte and descriptor is visible before notifying the SSD.',
          packetSpec: [
            { k: 'SQ1[Tail]', v: 'Slot 3 -> 4' },
            { k: 'PRP1', v: '0xFFE0_0000' },
            { k: 'PRP2 (List)', v: '3 x 4 KiB Ptrs' },
            { k: 'BARRIER', v: 'sfence / wmb()' }
          ],
          activeActors: ['cpu', 'ddr5'],
          camPos: [-22.0, 10.5, 8.0],
          camTarget: [-16.8, 1.8, -4.6],
          beams: [
            { from: [-20.5, 1.8, -1.8], to: [-16.0, 2.6, -5.2], color: '#60A5FA', speed: 1.5, label: '64B SQE -> SQ1[3]' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-03',
          num: '03 / 12',
          zone: 'PCIe GEN5 · MMIO DOORBELL',
          title: 'Host Rings BAR0 SQ1TDBL (1008h) Across PCIe Gen5 x4',
          badge: 'MMIO MWr',
          summary: 'The CPU issues a single 4-byte posted `PCIe` Memory Write (`TLP` `MWr`) to `BAR0 + 0x1008` (`SQ1TDBL = 4`). Rather than pushing 16 KiB over MMIO, this tiny 32-bit doorbell pulse wakes the SSD controller’s doorbell arbiter over the 32 GT/s Gen5 lanes.',
          packetSpec: [
            { k: 'TLP TYPE', v: 'Posted MWr (4B)' },
            { k: 'MMIO REG', v: 'BAR0 + 1008h' },
            { k: 'NEW TAIL', v: 'SQ1TDBL = 4' },
            { k: 'LINK', v: 'PCIe Gen5 x4' }
          ],
          activeActors: ['cpu', 'iommu', 'pcie', 'bar0'],
          camPos: [-11.5, 11.0, 14.5],
          camTarget: [-5.5, 1.2, -2.5],
          beams: [
            { from: [-19.5, 1.6, -1.5], to: [-12.2, 1.5, 1.0], color: '#F59E0B', speed: 1.7 },
            { from: [-11.5, 1.1, 0.2], to: [-1.2, 1.8, -4.8], color: '#F59E0B', speed: 1.8, label: '4B MWr -> SQ1TDBL' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-04',
          num: '04 / 12',
          zone: 'IOMMU & DMA FETCH',
          title: 'SSD Fetches 64B SQE via PCIe MRd Through Host IOMMU / IOTLB',
          badge: 'DMA MRd -> CplD',
          summary: 'Triggered by `SQ1TDBL = 4`, the SSD’s `DMA` Front-End fires a 64-byte `PCIe` Memory Read (`MRd`) to fetch `SQ1[3]`. The host `IOMMU` hits in its hardware `IOTLB`, translating virtual `IOVA` `0xFFF8_00C0` to physical DDR5 DRAM and returning the 64B SQE inside a Completion with Data (`CplD`) TLP.',
          packetSpec: [
            { k: 'REQ', v: 'PCIe MRd (64B)' },
            { k: 'IOVA', v: '0xFFF8_00C0' },
            { k: 'IOTLB', v: 'HIT (~40 ns)' },
            { k: 'RETURN', v: 'CplD -> ASIC' }
          ],
          activeActors: ['ddr5', 'iommu', 'pcie', 'asic'],
          camPos: [-9.0, 11.5, 15.5],
          camTarget: [-6.5, 1.5, 0.5],
          beams: [
            { from: [2.8, 1.3, -0.5], to: [-12.2, 1.6, 2.8], color: '#22D3EE', speed: 1.4, label: 'MRd SQ1[3]' },
            { from: [-15.8, 2.5, -5.0], to: [2.8, 1.4, -0.5], color: '#38BDF8', speed: 1.6, label: 'CplD 64B SQE' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-05',
          num: '05 / 12',
          zone: 'PCIe GEN5 PAYLOAD DMA',
          title: '16 KiB Payload Streams Over PCIe Using PRP1 + PRP List',
          badge: '4x4 KiB CplD',
          summary: 'The controller parses `PRP1` and fetches the `PRP List`, then launches four parallel 4 KiB `DMA` reads through the `IOMMU` across all four Gen5 RX lanes. 16,384 bytes of model weights stream directly into the SSD SoC fabric without waking a single host CPU core.',
          packetSpec: [
            { k: 'PAYLOAD', v: '4 x 4 KiB Pages' },
            { k: 'PROTOCOL', v: 'MRd -> CplD' },
            { k: 'LINK BW', v: '~14.2 GB/s Peak' },
            { k: 'CPU LOAD', v: '0% (Zero-Copy)' }
          ],
          activeActors: ['ddr5', 'iommu', 'pcie', 'asic'],
          camPos: [-6.5, 9.8, 15.0],
          camTarget: [-5.5, 1.2, 0.0],
          beams: [
            { from: [-15.5, 2.2, -4.5], to: [-12.2, 1.6, 2.5], color: '#818CF8', speed: 1.8 },
            { from: [-12.0, 1.4, 2.2], to: [3.2, 1.4, -0.5], color: '#818CF8', speed: 2.0, label: '16 KiB CplD Stream' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-06',
          num: '06 / 12',
          zone: 'SSD CONTROLLER · PLP BUFFER',
          title: 'Payload Commits to Capacitor-Protected PLP DRAM Write Buffer',
          badge: 'PLP COMMIT',
          summary: 'Instead of making the host wait hundreds of microseconds for raw flash programming, the controller lands all 16 KiB inside `SECDED`-protected `DRAM` backed by the amber tantalum `PLP` hold-up capacitor bank. Even if rack power vanishes now, the capacitors guarantee full flush to NAND.',
          packetSpec: [
            { k: 'BUFFER', v: 'Controller DDR4' },
            { k: 'PROTECTION', v: 'SECDED + CRC' },
            { k: 'VWC BIT', v: '0b (PLP Non-Vol)' },
            { k: 'HOLD-UP', v: '6x Tantalum Caps' }
          ],
          activeActors: ['asic', 'dramPlp'],
          camPos: [10.0, 10.5, 14.5],
          camTarget: [3.6, 1.4, 3.0],
          beams: [
            { from: [3.6, 1.6, -0.2], to: [3.6, 1.5, 5.5], color: '#FBBF24', speed: 1.6, label: 'Stage 16 KiB in PLP DRAM' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-07',
          num: '07 / 12',
          zone: 'COMPLETION PATH · CQE + MSI-X',
          title: 'Early 16B CQE (Phase=1) & MSI-X Vector Acknowledge Host Write',
          badge: 'CQE POSTED',
          summary: 'Once durable in `PLP` DRAM, the SSD writes a 16-byte `CQE` (`Phase Tag P = 1`, `SQHD = 4`, `CID = 3027h`) via posted `PCIe MWr` to `CQ1[3]` in host DDR5 and fires core 6’s `MSI-X` interrupt. The host application completes the write in ~12 us while NAND programming finishes asynchronously.',
          packetSpec: [
            { k: 'CQE SIZE', v: '16 B (DW3.P = 1)' },
            { k: 'STATUS', v: '00h · Success' },
            { k: 'INTERRUPT', v: 'MSI-X Vector #6' },
            { k: 'DOORBELL', v: 'Host CQ1HDBL=4' }
          ],
          activeActors: ['asic', 'pcie', 'ddr5', 'cpu'],
          camPos: [-6.0, 12.5, 17.5],
          camTarget: [-8.5, 1.4, -2.0],
          beams: [
            { from: [3.0, 1.6, -0.5], to: [-15.8, 3.0, -5.2], color: '#34D399', speed: 1.7, label: '16B CQE -> CQ1[3]' },
            { from: [2.8, 1.8, -0.5], to: [-21.0, 2.2, -1.5], color: '#FBBF24', speed: 1.9, label: 'MSI-X Pulse' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-08',
          num: '08 / 12',
          zone: 'SSD CONTROLLER · FTL ENGINE',
          title: 'FTL Allocates Striping Across Dies 0–3 & Updates DRAM L2P Map',
          badge: 'FTL / L2P',
          summary: 'Inside the ASIC’s `FTL`, logical blocks `0x402000..0x402003` are striped across all four NAND dies for 4× parallelism. The `L2P` map records each logical block’s physical destination `(Die, Plane, Block, Wordline)` and invalidates any superseded old flash locations.',
          packetSpec: [
            { k: 'GRANULARITY', v: '4 x 4 KiB Stripe' },
            { k: 'L2P DRAM', v: '~1 GB per TB SSD' },
            { k: 'STRIPE', v: 'Die 0..3 / Blk 1 / WL 4' },
            { k: 'PREV LBA', v: 'Marked Invalid' }
          ],
          activeActors: ['asic', 'dramPlp'],
          camPos: [9.5, 9.5, 11.5],
          camTarget: [4.2, 1.5, 1.5],
          beams: [
            { from: [3.6, 1.5, 5.2], to: [4.0, 1.7, -0.5], color: '#A78BFA', speed: 1.5, label: 'FTL Physical Alloc' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-09',
          num: '09 / 12',
          zone: 'SSD CONTROLLER · ECC ENGINE',
          title: 'Hardware LDPC Encodes Each 4 KiB Page with Parity Bits',
          badge: 'LDPC ECC',
          summary: 'As data streams out of the `PLP` buffer, the hardware `LDPC` encoder appends low-density parity-check redundancy bytes plus internal E2E LBA integrity tags to each 4 KiB sector — protecting raw `TLC`/`QLC` flash cells against retention drift and read disturb for UBER < 10^-18.',
          packetSpec: [
            { k: 'ENCODER', v: 'QC-LDPC HW' },
            { k: 'CODE RATE', v: '~0.89 (4K + ~450B)' },
            { k: 'E2E TAG', v: 'CRC + Host LBA' },
            { k: 'UBER TARGET', v: '< 10^-18' }
          ],
          activeActors: ['asic', 'ldpc'],
          camPos: [12.5, 8.8, 10.5],
          camTarget: [7.8, 1.4, -0.5],
          beams: [
            { from: [4.8, 1.5, -0.5], to: [8.2, 1.5, -0.5], color: '#34D399', speed: 1.6, label: 'Parity Append' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'w-10',
          num: '10 / 12',
          zone: 'ONFI 5.1 FLASH BUS',
          title: '4-Channel ONFI 5.1 Toggle Burst Loads NAND Page Buffers',
          badge: '2400 MT/s CH0-3',
          summary: 'The controller drives four independent `ONFI 5.1` toggle channels (`CH0..CH3`) simultaneously (`80h -> Addr -> Data -> 10h` Program confirm), pushing all four encoded 4 KiB + parity frames over copper traces into the CMOS-under-Array page buffers inside Dies 0–3.',
          packetSpec: [
            { k: 'INTERFACE', v: 'ONFI 5.1 Toggle' },
            { k: 'CHANNELS', v: '4 Parallel Buses' },
            { k: 'CMD SEQ', v: '80h -> Data -> 10h' },
            { k: 'TARGET', v: 'Plane 0 Page Buf' }
          ],
          activeActors: ['ldpc', 'onfi', 'nand'],
          camPos: [14.5, 9.8, 13.5],
          camTarget: [14.8, 1.4, 0.0],
          beams: [
            { from: [8.8, 1.4, -0.5], to: [16.5, 1.2, -3.6], color: '#2DD4BF', speed: 1.8, label: 'CH0' },
            { from: [8.8, 1.4, -0.5], to: [16.5, 1.2, -1.2], color: '#2DD4BF', speed: 1.8 },
            { from: [8.8, 1.4, -0.5], to: [16.5, 1.2,  1.2], color: '#2DD4BF', speed: 1.8 },
            { from: [8.8, 1.4, -0.5], to: [16.5, 1.2,  3.6], color: '#2DD4BF', speed: 1.8 }
          ],
          nandOp: { mode: 'load', dies: [0, 1, 2, 3], plane: 0, blk: 1, wl: 4, color: '#2DD4BF' }
        },
        {
          id: 'w-11',
          num: '11 / 12',
          zone: 'MACRO 3D NAND · DIE -> PLANE -> BLOCK -> WL',
          title: 'ISPP Wordline Voltage Programs Charge Traps Inside 3D Channel Holes',
          badge: 'tPROG ~650 us',
          summary: 'Inside every die, the `R/B#` pin drops busy while Incremental Step-Pulse Programming (`ISPP`) drives high-voltage pulses onto `Wordline 4`, tunneling electrons into nitride charge traps inside vertical 3D NAND channel-hole pillars across Planes and Blocks. Once verified, the L2P-committed pages turn solid.',
          packetSpec: [
            { k: 'HIERARCHY', v: '4 Die / 2 Pl / WL 4' },
            { k: 'PHYSICS', v: 'ISPP Charge Trap' },
            { k: 'tPROG', v: '~650 us (TLC)' },
            { k: 'STATE', v: 'Valid · Durable' }
          ],
          activeActors: ['nand'],
          camPos: [25.0, 9.2, 11.2],
          camTarget: [19.0, 2.0, 0.0],
          beams: [],
          nandOp: { mode: 'program', dies: [0, 1, 2, 3], plane: 0, blk: 1, wl: 4, color: '#10B981' }
        },
        {
          id: 'w-12',
          num: '12 / 12',
          zone: 'END-TO-END SYSTEM OVERVIEW',
          title: 'Complete Host-to-NAND Pipeline — Asynchronous Speed Meets Flash Physics',
          badge: 'E2E COMPLETE',
          summary: 'Pulling back across the entire silicon stage: lock-free host rings, `IOMMU` translation, `PCIe Gen5` `DMA`, `PLP` DRAM decoupling (~12 us host completion), and parallel `ONFI`/`3D NAND` ISPP programming work together to sustain >14 GB/s without exposing raw flash latency to applications.',
          packetSpec: [
            { k: 'HOST LAT', v: '~12 us (PLP Ack)' },
            { k: 'MEDIA LAT', v: '~650 us Async' },
            { k: 'THROUGHPUT', v: '14+ GB/s Gen5' },
            { k: 'WAF BASE', v: '1.0x Pre-GC' }
          ],
          activeActors: ['cpu', 'ddr5', 'iommu', 'pcie', 'bar0', 'asic', 'dramPlp', 'ldpc', 'onfi', 'nand'],
          camPos: [-0.5, 25.5, 42.5],
          camTarget: [-0.5, 0.8, 0.0],
          beams: [
            { from: [-20.0, 1.8, -1.5], to: [3.6, 1.6, -0.5], color: '#38BDF8', speed: 1.3 },
            { from: [3.6, 1.6, -0.5], to: [19.0, 2.0, 0.0], color: '#10B981', speed: 1.3 }
          ],
          nandOp: { mode: 'program', dies: [0, 1, 2, 3], plane: 0, blk: 1, wl: 4, color: '#10B981' }
        }
      ]
    },

    {
      id: 'read',
      label: '4 KiB Random Read',
      short: 'Read + LDPC (8)',
      accent: '#22D3EE',
      stages: [
        {
          id: 'r-01',
          num: '01 / 08',
          zone: 'HOST PLATFORM · SUBMISSION',
          title: 'Host Submits 4 KiB NVMe Read (02h) & Rings SQ1TDBL',
          badge: 'READ OPC 02h',
          summary: 'When an LLM inference worker misses host DRAM cache and needs a KV-cache block from flash, `io_uring` writes a 64B `Read (OPC 02h)` SQE with `PRP1` pointing to a destination buffer in DDR5 and rings `BAR0 + 0x1008` (`SQ1TDBL`).',
          packetSpec: [
            { k: 'OPCODE', v: '02h · NVM Read' },
            { k: 'SIZE', v: '4 KiB (NLB = 0)' },
            { k: 'PRP1', v: '0xFFE2_1000' },
            { k: 'DOORBELL', v: 'SQ1TDBL += 1' }
          ],
          activeActors: ['cpu', 'ddr5', 'pcie', 'bar0'],
          camPos: [-12.0, 12.0, 16.0],
          camTarget: [-9.0, 1.5, -2.0],
          beams: [
            { from: [-20.5, 2.0, -1.5], to: [-1.2, 1.8, -4.8], color: '#22D3EE', speed: 1.7, label: 'Read SQE + Doorbell' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'r-02',
          num: '02 / 08',
          zone: 'SSD CONTROLLER · L2P LOOKUP',
          title: 'Controller Fetches SQE & Performs O(1) DRAM L2P Translation',
          badge: 'L2P HIT',
          summary: 'The controller DMAs the 64B Read SQE over PCIe, then queries the `L2P` table in controller DRAM. A single pointer lookup resolves `LBA 0x0040_2001` directly to physical flash coordinates `Die 1 · Plane 0 · Block 2 · WL 5` (~50 ns DRAM hit).',
          packetSpec: [
            { k: 'L2P INPUT', v: 'LBA 0x0040_2001' },
            { k: 'PHYS ADDR', v: 'Die 1 / Pl 0 / B2 / WL5' },
            { k: 'CACHE HIT', v: 'DRAM L2P (~50 ns)' },
            { k: 'QUEUE', v: 'Dispatched CH1' }
          ],
          activeActors: ['asic', 'dramPlp'],
          camPos: [9.5, 9.8, 12.5],
          camTarget: [3.6, 1.4, 2.0],
          beams: [
            { from: [3.6, 1.6, -0.5], to: [3.6, 1.5, 5.5], color: '#818CF8', speed: 1.6, label: 'L2P Lookup' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'r-03',
          num: '03 / 08',
          zone: 'ONFI 5.1 FLASH BUS',
          title: 'ONFI 5.1 Sends 00h -> Column/Row Address -> 30h Sense Command',
          badge: 'ONFI 00h/30h',
          summary: 'Channel `CH1` transmits the lightweight NVMe read address command sequence (`00h` Read -> 5 address cycles -> `30h` Read Confirm) down to `Die 1`, initiating internal bitline sense amplification without transferring any payload yet.',
          packetSpec: [
            { k: 'ONFI CMD', v: '00h ... 30h' },
            { k: 'CHANNEL', v: 'ONFI CH1 -> Die 1' },
            { k: 'TARGET', v: 'Plane 0 · Blk 2 · WL 5' },
            { k: 'WAIT', v: 'Poll / tR Sense' }
          ],
          activeActors: ['asic', 'onfi', 'nand'],
          camPos: [15.5, 9.5, 13.0],
          camTarget: [14.5, 1.5, -1.0],
          beams: [
            { from: [8.5, 1.4, -0.5], to: [16.5, 1.2, -1.2], color: '#22D3EE', speed: 1.9, label: '00h -> Addr -> 30h' }
          ],
          nandOp: { mode: 'sense', dies: [1], plane: 0, blk: 2, wl: 5, color: '#22D3EE' }
        },
        {
          id: 'r-04',
          num: '04 / 08',
          zone: 'MACRO 3D NAND · tR SENSING',
          title: 'Wordline 5 Vth Sensing Reads 4 KiB Raw Cells Into Die 1 Page Buffer',
          badge: 'tR ~45 us',
          summary: 'Inside `Die 1`, the wordline bias generator applies precision reference voltages to `WL 5` across vertical 3D NAND strings. Bitline sense amplifiers detect tiny cell threshold voltages and latch all 4 KiB + ECC parity bits into the bottom copper Page Buffer.',
          packetSpec: [
            { k: 'DIE / PLANE', v: 'Die 1 · Plane 0' },
            { k: 'WORDLINE', v: 'WL 5 Active Sense' },
            { k: 'tR LATENCY', v: '~45 us' },
            { k: 'LATCH', v: '4K+Parity -> PB' }
          ],
          activeActors: ['nand'],
          camPos: [24.2, 8.8, 10.5],
          camTarget: [19.0, 2.0, -1.2],
          beams: [],
          nandOp: { mode: 'sense', dies: [1], plane: 0, blk: 2, wl: 5, color: '#38BDF8' }
        },
        {
          id: 'r-05',
          num: '05 / 08',
          zone: 'ONFI 5.1 TOGGLE READOUT',
          title: 'Raw 4 KiB + Parity Bursts Back Over ONFI CH1 at 2400 MT/s',
          badge: 'DMA READOUT',
          summary: 'As `Die 1`’s `R/B#` LED switches ready green, the controller pulses `RE#`/`DQS` toggle strobes on `ONFI CH1`, pulling the latched 4 KiB codeword + parity bytes off the page buffer back into the SoC’s ECC decoder.',
          packetSpec: [
            { k: 'STROBE', v: 'ONFI DDR DQS' },
            { k: 'XFER', v: '~1.9 us @ 2400 MT/s' },
            { k: 'DATA', v: '4 KiB + ~450B ECC' },
            { k: 'DEST', v: 'ASIC LDPC Core' }
          ],
          activeActors: ['nand', 'onfi', 'ldpc'],
          camPos: [14.5, 9.6, 13.0],
          camTarget: [13.5, 1.5, -0.8],
          beams: [
            { from: [16.5, 1.2, -1.2], to: [8.2, 1.5, -0.5], color: '#34D399', speed: 1.9, label: '4K+ECC Toggle' }
          ],
          nandOp: { mode: 'sense', dies: [1], plane: 0, blk: 2, wl: 5, color: '#34D399' }
        },
        {
          id: 'r-06',
          num: '06 / 08',
          zone: 'SSD CONTROLLER · LDPC DECODE',
          title: 'LDPC Parity Matrix Corrects Bit Errors & Strips Internal ECC',
          badge: '0 BIT ERRORS',
          summary: 'The ASIC `LDPC` belief-propagation decoder checks syndrome bits across the codeword in sub-microsecond hardware logic, correcting minor charge-retention bit flips before stripping internal parity bytes and verifying the LBA CRC guard.',
          packetSpec: [
            { k: 'SYNDROME', v: 'Pass (Iter 1)' },
            { k: 'CLEAN DATA', v: 'Exact 4096 Bytes' },
            { k: 'CRC CHECK', v: 'LBA Guard OK' },
            { k: 'LATENCY', v: '< 1.2 us HW Decode' }
          ],
          activeActors: ['ldpc', 'asic'],
          camPos: [11.5, 9.2, 11.5],
          camTarget: [6.2, 1.5, -0.5],
          beams: [
            { from: [8.2, 1.5, -0.5], to: [3.6, 1.6, -0.5], color: '#10B981', speed: 1.6, label: 'Verified 4 KiB' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'r-07',
          num: '07 / 08',
          zone: 'PCIe GEN5 · MWr TO HOST DRAM',
          title: 'SSD Writes Verified 4 KiB Payload via PCIe MWr to Host DDR5 PRP1',
          badge: 'PCIe DMA MWr',
          summary: 'The SSD DMA engine chunks the verified 4 KiB page into posted `PCIe Memory Write (MWr)` TLPs targeting `PRP1` (`IOVA 0xFFE2_1000`). The host `IOMMU` validates bus-master permissions and routes the data straight into CPU-cache-coherent `DDR5`.',
          packetSpec: [
            { k: 'TLP TYPE', v: 'Posted MWr (MPS 512B)' },
            { k: 'TARGET', v: 'PRP1 0xFFE2_1000' },
            { k: 'IOMMU', v: 'Write Permission OK' },
            { k: 'COHERENCY', v: 'PCIe DDIO / DDR5' }
          ],
          activeActors: ['asic', 'pcie', 'iommu', 'ddr5'],
          camPos: [-6.5, 10.8, 15.5],
          camTarget: [-7.0, 1.5, 0.0],
          beams: [
            { from: [3.2, 1.4, -0.5], to: [-12.2, 1.6, 2.5], color: '#38BDF8', speed: 1.9 },
            { from: [-12.2, 1.6, 2.5], to: [-15.8, 2.4, -5.0], color: '#38BDF8', speed: 1.9, label: '4 KiB MWr -> DDR5' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'r-08',
          num: '08 / 08',
          zone: 'HOST COMPLETION · CQE + WAKEUP',
          title: '16B CQE (Phase=1) & MSI-X Deliver Data to Host Thread (~60 us E2E)',
          badge: 'READ COMPLETE',
          summary: 'With ordering guaranteed after the payload `MWr`, the SSD posts the 16B `CQE` into `CQ1` and asserts `MSI-X` (or `io_uring IOPOLL` spots `P = 1`). Total end-to-end 4 KiB random read completes in ~60 us — dominated by `tR` NAND cell sensing physics.',
          packetSpec: [
            { k: 'E2E LATENCY', v: '~55-65 us Total' },
            { k: 'MEDIA SHARE', v: '~75% (tR ~45 us)' },
            { k: 'CQE STATUS', v: '00h Success (P=1)' },
            { k: 'CQ1HDBL', v: 'Host Reaps Slot' }
          ],
          activeActors: ['cpu', 'ddr5', 'asic'],
          camPos: [-3.0, 24.0, 39.0],
          camTarget: [-3.0, 1.0, -1.0],
          beams: [
            { from: [3.0, 1.6, -0.5], to: [-15.8, 3.0, -5.2], color: '#34D399', speed: 1.6, label: '16B CQE' },
            { from: [-15.8, 2.8, -5.2], to: [-21.0, 2.2, -1.5], color: '#22D3EE', speed: 1.8, label: 'Wake Worker' }
          ],
          nandOp: { mode: 'idle' }
        }
      ]
    },

    {
      id: 'fdp-gc',
      label: 'FDP vs GC Storm',
      short: 'FDP & GC (8)',
      accent: '#A78BFA',
      stages: [
        {
          id: 'f-01',
          num: '01 / 08',
          zone: 'AI WORKLOAD STREAMS · HOST',
          title: 'Three Lifetimes Collide: Hot Checkpoints, Warm KV-Cache & Cold Weights',
          badge: '3 STREAMS',
          summary: 'AI infrastructure writes three incompatible lifetimes simultaneously: short-lived `PH 0` rolling checkpoints / BigHash entries, medium-churn `PH 1` KV-cache spills, and long-lived `PH 2` frozen model weights. Mixing them destroys conventional SSD endurance.',
          packetSpec: [
            { k: 'STREAM 0', v: 'Hot (PH 0 · Short TTL)' },
            { k: 'STREAM 1', v: 'Warm (PH 1 · Medium)' },
            { k: 'STREAM 2', v: 'Cold (PH 2 · Pinned)' },
            { k: 'RISK', v: 'Mixed-Block WAF 3x' }
          ],
          activeActors: ['cpu', 'ddr5'],
          camPos: [-25.0, 11.5, 13.5],
          camTarget: [-17.5, 1.8, -2.5],
          beams: [
            { from: [-21.0, 2.0, -2.0], to: [-15.8, 2.4, -5.0], color: '#F43F5E', speed: 1.6, label: 'Hot / Warm / Cold SQEs' },
            { from: [-21.0, 2.0, -1.2], to: [-15.8, 2.8, -4.6], color: '#F59E0B', speed: 1.5 },
            { from: [-21.0, 2.0, -0.5], to: [-15.8, 3.2, -4.2], color: '#3B82F6', speed: 1.4 }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'f-02',
          num: '02 / 08',
          zone: 'WIRE TAGGING · DTYPE=02h / PID',
          title: 'NVMe Write SQEs Inject CDW12.DTYPE=02h + 16-bit PID Across PCIe',
          badge: 'PID = RGID|PH',
          summary: 'Without changing POSIX LBA semantics, `io_uring_cmd` sets `CDW12.DTYPE = 02h` and packs `PID = (RGID | PHNDL)` into `CDW13.DSPEC`. Three parallel glowing streams cross PCIe Gen5 carrying explicit placement identity right inside each 64-byte command.',
          packetSpec: [
            { k: 'CDW12.DTYPE', v: '02h (Data Placement)' },
            { k: 'PID 0000h', v: 'Hot -> PH 0 -> RUH 0' },
            { k: 'PID 0001h', v: 'Warm -> PH 1 -> RUH 1' },
            { k: 'PID 0002h', v: 'Cold -> PH 2 -> RUH 2' }
          ],
          activeActors: ['iommu', 'pcie', 'asic'],
          camPos: [-6.0, 11.5, 16.0],
          camTarget: [-4.5, 1.4, -0.5],
          beams: [
            { from: [-15.0, 2.0, -4.2], to: [3.6, 1.7, -1.2], color: '#F43F5E', speed: 1.8, label: 'PID 0000h (Hot)' },
            { from: [-15.0, 2.0, -4.2], to: [3.6, 1.7, -0.5], color: '#F59E0B', speed: 1.6, label: 'PID 0001h (Warm)' },
            { from: [-15.0, 2.0, -4.2], to: [3.6, 1.7,  0.2], color: '#3B82F6', speed: 1.5, label: 'PID 0002h (Cold)' }
          ],
          nandOp: { mode: 'idle' }
        },
        {
          id: 'f-03',
          num: '03 / 08',
          zone: 'CONTROLLER · RUH ROUTER & PLP',
          title: 'FDP Router Maps PHs -> Isolated RUHs & PLP Staging Lanes',
          badge: 'RUHT = 02h PI',
          summary: 'The controller’s `PH -> RUH` mapper routes `PH 0/1/2` into separate `Persistently Isolated (PI)` handles inside `PLP` DRAM, decrementing each open superblock’s `RUAMW` remaining count and preventing streams from ever coalescing before NAND commit.',
          packetSpec: [
            { k: 'RUH 0..2', v: 'Persistently Isolated' },
            { k: 'RUAMW', v: 'Per-RU Block Budget' },
            { k: 'ONFI PLAN', v: 'Die 0 / Die 1 / Die 2' },
            { k: 'PLP TAGS', v: 'Preserved on Power Cut' }
          ],
          activeActors: ['asic', 'dramPlp', 'onfi'],
          camPos: [9.5, 11.0, 14.5],
          camTarget: [6.5, 1.6, 1.2],
          beams: [
            { from: [3.6, 1.6, -0.5], to: [16.5, 1.2, -3.6], color: '#F43F5E', speed: 1.7, label: 'RUH 0 -> Die 0 (Hot)' },
            { from: [3.6, 1.6, -0.5], to: [16.5, 1.2, -1.2], color: '#F59E0B', speed: 1.6, label: 'RUH 1 -> Die 1 (Warm)' },
            { from: [3.6, 1.6, -0.5], to: [16.5, 1.2,  1.2], color: '#3B82F6', speed: 1.5, label: 'RUH 2 -> Die 2 (Cold)' }
          ],
          nandOp: { mode: 'fdp-segregated' }
        },
        {
          id: 'f-04',
          num: '04 / 08',
          zone: '3D NAND · SEGREGATED RECLAIM UNITS',
          title: 'FDP Fills Lifetime-Pure Flash Superblocks (Hot, Warm & Cold Isolated)',
          badge: 'PURE RUs',
          summary: 'Inspect the 3D NAND array: `Die 0` holds purely crimson Hot pages inside its dedicated `Reclaim Unit`, `Die 1` holds purely amber Warm pages, and `Die 2` holds untouched cobalt Cold pages. No mixed lifetimes share any physical erase block.',
          packetSpec: [
            { k: 'DIE 0 RU', v: '100% Hot Checkpoints' },
            { k: 'DIE 1 RU', v: '100% Warm KV-Cache' },
            { k: 'DIE 2 RU', v: '100% Cold Weights' },
            { k: 'MIXING', v: '0% (Strictly Isolated)' }
          ],
          activeActors: ['nand'],
          camPos: [25.5, 10.2, 11.5],
          camTarget: [19.0, 2.0, 0.0],
          beams: [],
          nandOp: { mode: 'fdp-segregated' }
        },
        {
          id: 'f-05',
          num: '05 / 08',
          zone: 'CONTRAST · CONVENTIONAL FTL PROBLEM',
          title: 'Without FDP: Hot Overwrites Leave Checkerboard Holes Trapping Cold Data',
          badge: 'FRAGMENTED',
          summary: 'Contrast what happens on a Conventional non-FDP SSD (`DTYPE = 00h`): Hot, Warm, and Cold writes land interleaved in the same erase block (`Die 3` shows mixed colors). When Hot pages expire, dark invalid holes checker the block while surviving Cold/Warm pages pin it down.',
          packetSpec: [
            { k: 'FDP OFF', v: 'Single Open FTL Block' },
            { k: 'VICTIM', v: 'Die 3 · 50% Valid Cold' },
            { k: 'PROBLEM', v: 'Cannot Erase Partially' },
            { k: 'OUTCOME', v: 'Triggers GC Storm' }
          ],
          activeActors: ['nand'],
          camPos: [24.0, 9.8, 12.2],
          camTarget: [19.0, 2.0, 3.0],
          beams: [],
          nandOp: { mode: 'conv-mixed' }
        },
        {
          id: 'f-06',
          num: '06 / 08',
          zone: 'CONVENTIONAL GC STORM · WAF 2.50x+',
          title: 'Conventional GC Must Read & Relocate Surviving Cold Pages -> WAF 2.50x',
          badge: 'GC RELOCATE STORM',
          summary: 'Before the Conventional FTL can erase fragmented Victim `Die 3`, its `GC` Engine must pull surviving Blue/Amber pages back over `ONFI`, `LDPC`-verify them, and rewrite them into a fresh block — doubling/tripling internal `MBMW` writes (`WAF 2.50x–3.20x`) and spiking p99 tail latency!',
          packetSpec: [
            { k: 'GC ACTION', v: 'Read -> ECC -> Relocate' },
            { k: 'RELOCATED', v: '1.5x Extra Media Bytes' },
            { k: 'DEVICE WAF', v: '2.50x - 3.20x' },
            { k: 'LATENCY IMPACT', v: 'Severe p99 Tail Spike' }
          ],
          activeActors: ['asic', 'ldpc', 'onfi', 'nand'],
          camPos: [14.0, 12.5, 16.5],
          camTarget: [13.5, 1.8, 1.5],
          beams: [
            { from: [18.5, 2.2, 3.6], to: [4.2, 2.0, 0.2], color: '#F43F5E', speed: 1.5, label: 'Victim Read -> GC Engine' },
            { from: [4.2, 2.0, 0.2], to: [19.5, 2.2, 1.8], color: '#F59E0B', speed: 1.5, label: 'GC Compaction Rewrite' }
          ],
          nandOp: { mode: 'conv-gc-storm' }
        },
        {
          id: 'f-07',
          num: '07 / 08',
          zone: 'FDP ZERO-COPY RECLAIM · WAF 1.00x',
          title: 'FDP Deallocate (09h) Invalidates 100% of Hot RU -> Zero-Copy Erase!',
          badge: 'WAF ~ 1.00x',
          summary: 'Back under `FDP`: when checkpoint generation N expires (`DSM Deallocate 09h`), ALL pages in `Die 0`’s Hot `RU` invalidate simultaneously. `GC` detects `0` surviving valid pages (`NLBAM = 0`), skips read/relocate completely, and erases the whole `RU` in one clean flash pulse!',
          packetSpec: [
            { k: 'SURVIVORS', v: '0 Valid Pages (0 B)' },
            { k: 'GC COPIES', v: '0 Bytes Relocated' },
            { k: 'LID 22h MBE', v: '+Whole RU Erased' },
            { k: 'REALIZED WAF', v: '1.00x (0% Host OP)' }
          ],
          activeActors: ['nand'],
          camPos: [24.8, 10.0, 11.0],
          camTarget: [19.0, 2.0, -3.0],
          beams: [],
          nandOp: { mode: 'fdp-zero-erase' }
        },
        {
          id: 'f-08',
          num: '08 / 08',
          zone: 'TELEMETRY · LID 22h & END-TO-END',
          title: 'LID 22h Confirms MBMW == HBMW (1.00x) Across CacheLib & AI Fleets',
          badge: 'LID 22h VERIFIED',
          summary: 'Querying `LID 22h` (`$ nvme fdp stats -e 1`) confirms `Media Bytes Written (MBMW)` equals `Host Bytes Written (HBMW)`: `WAF = 1.00x`. Isolation from Host `PID` down through `RUH`, `PLP DRAM`, and physical 3D NAND keeps throughput steady without sacrificial Over-Provisioning.',
          packetSpec: [
            { k: 'HBMW / MBMW', v: '1 : 1 Ratio (WAF 1.00x)' },
            { k: 'CACHELIB NAVY', v: '~3.2x -> ~1.0x @ 0% OP' },
            { k: 'LID 23h EVTs', v: '0 Anomalies Logged' },
            { k: 'SPEC', v: 'NVMe 2.4 + OCP §6.1' }
          ],
          activeActors: ['cpu', 'ddr5', 'iommu', 'pcie', 'bar0', 'asic', 'dramPlp', 'ldpc', 'onfi', 'nand'],
          camPos: [-0.5, 25.5, 42.5],
          camTarget: [-0.5, 0.8, 0.0],
          beams: [
            { from: [-20.0, 1.8, -1.5], to: [19.0, 2.0, -3.6], color: '#A78BFA', speed: 1.4, label: 'Isolated FDP Flow' }
          ],
          nandOp: { mode: 'fdp-zero-erase' }
        }
      ]
    }
  ];

  window.IOPATH_CINEMA_DATA = {
    anchors: ANCHORS,
    journeys: JOURNEYS
  };
})();
