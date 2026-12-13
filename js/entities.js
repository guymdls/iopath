/* IOPath — entity & zone layout (ENGINE owner)
 * World units: x = left→right journey axis (host → PCIe → SSD → NAND), z = depth (+z toward viewer), y = up.
 * pos  = [x, yBottom, z]  (footprint center on the ground, bottom elevation)
 * size = [w (x), h (y), d (z)]
 * shape ∈ 'box'|'ring'|'chip'|'stack'|'cyl'|'grid'|'link'; `style` selects a detailed builder in world.js.
 */
(function () {
  'use strict';
  var root = typeof window !== 'undefined' ? window : globalThis;
  var B = 0.35; // SSD board top surface

  root.IOPATH_ZONES = [
    { id: 'A', title: 'A · AI Workload & Host SW', color: '#E0E7FF', ink: '#4338CA', rect: [-62, -10, -45.5, 10] },
    { id: 'B', title: 'B · Host CPU & Memory', color: '#E0F2FE', ink: '#0369A1', rect: [-44.5, -11, -13, 11] },
    { id: 'B2', title: 'HOST DRAM', color: '#BAE6FD', ink: '#0369A1', rect: [-43.6, -0.6, -21.4, 9.6], sub: true },
    { id: 'C', title: 'C · PCIe Fabric', color: '#E2E8F0', ink: '#334155', rect: [-12, -6.5, 6, 6.5] },
    { id: 'D', title: 'D · Accelerator', color: '#DCFCE7', ink: '#15803D', rect: [-13.5, -25, 4.5, -12] },
    { id: 'E', title: 'E · SSD Controller', color: '#CCFBF1', ink: '#0F766E', rect: [6.8, -13.5, 42.2, 13.5] },
    { id: 'F', title: 'F · NAND Flash', color: '#FEF3C7', ink: '#B45309', rect: [43.4, -11.5, 72.6, 11.5] },
    { id: 'G', title: 'G · OOB Management', color: '#ECFCCB', ink: '#4D7C0F', rect: [2, 15, 26, 24.5] }
  ];

  root.IOPATH_ENTITIES = {
    /* ---------------- Zone A · AI workload + host software stack (layered slabs) ---------------- */
    app: {
      label: 'AI Workload', sub: 'PyTorch dataloader · ckpt writer', zone: 'A',
      pos: [-53.75, 11.6, 0], size: [11, 1.8, 9], color: '#818CF8', shape: 'box', style: 'slab', labelAt: 'left',
      desc: 'The AI workload process (training dataloader, checkpoint writer, vector DB). It issues reads/writes through a userspace I/O API; with O_DIRECT the page cache is bypassed so its buffer pages are DMA targets.'
    },
    uring: {
      label: 'io_uring / VFS', sub: 'SQE ring · O_DIRECT', zone: 'A',
      pos: [-53.75, 7.9, 0], size: [11, 1.4, 9], color: '#A5B4FC', shape: 'box', style: 'slab', labelAt: 'left',
      desc: 'io_uring submission/completion rings shared between the app and the kernel. The kernel consumes io_uring SQEs, runs VFS / filesystem mapping and builds a bio for the block layer.'
    },
    blk: {
      label: 'blk-mq', sub: 'block layer · hw queue map', zone: 'A',
      pos: [-53.75, 4.3, 0], size: [11, 1.4, 9], color: '#93C5FD', shape: 'box', style: 'slab', labelAt: 'left',
      desc: 'Linux multi-queue block layer. Converts the bio into a request, maps the submitting CPU to one NVMe hardware queue pair (one SQ/CQ per core), and assigns a tag that becomes the NVMe Command Identifier (CID).'
    },
    drv: {
      label: 'NVMe driver', sub: 'nvme.ko · builds SQE + PRPs', zone: 'A',
      pos: [-53.75, 0.7, 0], size: [11, 1.4, 9], color: '#60A5FA', shape: 'box', style: 'slab', labelAt: 'left',
      desc: 'The Linux NVMe PCIe driver. Builds the 64-byte Submission Queue Entry (opcode, NSID, SLBA, NLB, PRP1/PRP2), DMA-maps the data buffer through the IOMMU, copies the SQE into the SQ slot at tail and rings the doorbell.'
    },

    /* ---------------- Zone B · Host CPU & memory ---------------- */
    cpu: {
      label: 'Host CPU', sub: '2 CCDs + I/O die · LAPIC (MSI-X)', zone: 'B',
      pos: [-36, 0, -6.5], size: [6.4, 1.6, 6.4], color: '#93C5FD', shape: 'chip', style: 'chiplets',
      desc: 'Host CPU socket shown as a chiplet package: two compute dies (CCDs, 4 cores each) plus an I/O die holding the memory controllers, PCIe root ports and interrupt fabric. The submitting core runs the driver; its local APIC receives the MSI-X interrupt (a posted memory write to 0xFEEx_xxxx) when the controller posts a completion.'
    },
    dram_sq: {
      label: 'I/O Submission Queue', sub: 'SQ ring · host DRAM', zone: 'B',
      pos: [-39.3, 0, 4.5], size: [7, 0.7, 7], color: '#93C5FD', shape: 'ring',
      desc: 'Circular I/O Submission Queue in host memory (here 8 visual slots of 64 B). The host produces at the tail; the controller consumes at the head and reports SQ Head in each CQE.'
    },
    dram_cq: {
      label: 'I/O Completion Queue', sub: 'CQ ring · phase tag', zone: 'B',
      pos: [-31, 0, 4.5], size: [7, 0.7, 7], color: '#FCD34D', shape: 'ring',
      desc: 'Circular I/O Completion Queue in host memory (16 B entries). The controller produces at the tail and inverts the Phase Tag every wrap so the host can detect new entries without reading a register.'
    },
    dram_buf: {
      label: 'Data buffer', sub: '4 KiB pages · DMA target', zone: 'B',
      pos: [-24.7, 0, 6.1], size: [4.4, 1.3, 3.6], color: '#6EE7B7', shape: 'stack', style: 'pages',
      desc: 'Pinned host DRAM pages holding the user payload (O_DIRECT). The SSD DMA engine reads them for writes and writes them for reads, addressed by IOVAs that the IOMMU translates.'
    },
    dram_prp: {
      label: 'PRP list', sub: 'page of PRP entries', zone: 'B',
      pos: [-24.7, 0, 1.6], size: [3.4, 0.7, 2.8], color: '#C4B5FD', shape: 'stack', style: 'sheets',
      desc: 'When a transfer spans more than two memory pages, PRP2 points to a PRP List: a page of 8-byte Physical Region Page entries the controller walks to find each data page.'
    },
    iommu: {
      label: 'IOMMU', sub: 'IOTLB · 4-level page walk', zone: 'B',
      pos: [-23.5, 0, -6.5], size: [4.4, 1.8, 4.4], color: '#FCD34D', shape: 'chip', style: 'iotlb',
      desc: 'IOMMU (Intel VT-d / AMD-Vi). Every inbound DMA from the SSD carries an IOVA that is translated to a host physical address via the IOTLB (the 4 cells on top light green on a hit, amber on a miss) or, on a miss, a 4-level page-table walk (the stepped ladder in front: PML4 → PDPT → PD → PT) and permission-checked.'
    },
    rc: {
      label: 'Root Complex', sub: 'PCIe Gen5 root port', zone: 'B',
      pos: [-16.2, 0, 0], size: [3.6, 2.4, 5.4], color: '#A5B4FC', shape: 'chip',
      desc: 'PCIe Root Complex / root port. Converts CPU MMIO stores into PCIe Memory Write TLPs (e.g. doorbells) and turns inbound device TLPs into coherent memory reads/writes.'
    },

    /* ---------------- Zone C · PCIe fabric ---------------- */
    pcie: {
      label: 'PCIe Gen5 ×4', sub: '4 lanes · TX + RX pairs · TLPs', zone: 'C',
      pos: [0.6, 0, 0], size: [12, 0.25, 3.6], color: '#64748B', shape: 'link', style: 'lanes',
      anchor: [0.6, 0.25, 0],
      desc: 'PCIe Gen5 ×4 link (4 lanes, 32 GT/s each, 128b/130b, ≈15.75 GB/s per direction). Each lane is drawn as its TX differential pair (host → device, indigo flow) and RX differential pair (device → host, teal flow). Carries Memory Read/Write TLPs, Completions with data and MSI-X writes; flow-controlled by credits with link-level ACK/NAK.'
    },
    pcie_sw: {
      label: 'PCIe switch', sub: 'P2P routing (GPUDirect)', zone: 'C',
      pos: [-6.4, 0, 0], size: [4.2, 1.6, 4.2], color: '#CBD5E1', shape: 'chip',
      desc: 'PCIe switch fanning the root port out to the SSD and GPU. With GPUDirect Storage, the SSD DMA targets the GPU BAR1 window and the switch routes the TLPs peer-to-peer without touching host DRAM.'
    },

    /* ---------------- Zone D · Accelerator ---------------- */
    gpu: {
      label: 'GPU', sub: 'SMs · CUDA / cuFile', zone: 'D',
      pos: [-8.3, 0, -18.5], size: [6.6, 1.6, 6.6], color: '#86EFAC', shape: 'chip', style: 'sm',
      desc: 'GPU streaming multiprocessors. With GPUDirect Storage (cuFile), training data lands directly in HBM instead of bouncing through a host DRAM bounce buffer.'
    },
    hbm: {
      label: 'HBM', sub: '8-Hi stacks · BAR1 P2P target', zone: 'D',
      pos: [-0.8, 0, -18.5], size: [4.4, 3.0, 4.4], color: '#4ADE80', shape: 'stack', style: 'hbm',
      desc: 'GPU High Bandwidth Memory: two 8-high DRAM stacks on base logic dies, joined by through-silicon vias and sitting on a silicon interposer next to the GPU. A region is exposed through the GPU BAR1 aperture so the SSD can DMA read payloads straight into it (peer-to-peer).'
    },

    /* ---------------- Zone E · SSD controller ---------------- */
    ssd_bar: {
      label: 'BAR0 doorbells', sub: 'SQyTDBL · CQyHDBL', zone: 'E',
      pos: [9.6, B, 0], size: [2.6, 1.7, 5.6], color: '#C4B5FD', shape: 'box', style: 'regs',
      desc: 'Controller registers in BAR0. The doorbell array starts at offset 1000h: SQyTDBL = 1000h + (2y)·(4 << CAP.DSTRD), CQyHDBL = 1000h + (2y+1)·(4 << CAP.DSTRD). Writing a new tail value tells the controller new commands are ready.'
    },
    ssd_fetch: {
      label: 'Fetch / Arbiter', sub: 'SQ arbitration · cmd fetch', zone: 'E',
      pos: [15.2, B, 0], size: [3.8, 1.6, 4], color: '#7DD3FC', shape: 'chip',
      desc: 'Command fetch and arbitration engine. Arbitrates across SQs (round robin / weighted round robin), then issues PCIe Memory Read TLPs to pull 64-byte SQEs from host memory.'
    },
    ssd_fw: {
      label: 'Firmware cores', sub: 'parse · dispatch', zone: 'E',
      pos: [21.6, B, 0], size: [5, 1.8, 4.6], color: '#A5B4FC', shape: 'chip', style: 'cores',
      desc: 'Controller firmware cores (typically several Arm R-class/M-class cores). Parse the SQE, validate NSID/LBA range, split it into internal units and dispatch to DMA, FTL and back-end channels.'
    },
    ssd_dma: {
      label: 'DMA engine', sub: 'PRP walker · TLP gen', zone: 'E',
      pos: [15.2, B, -8], size: [4.4, 1.6, 4], color: '#6EE7B7', shape: 'chip',
      desc: 'DMA engine. Walks PRP1/PRP2 (and PRP lists), generates Memory Read TLPs to pull write data or Memory Write TLPs to push read data to the host or GPU.'
    },
    ssd_ftl: {
      label: 'FTL', sub: 'logical → physical', zone: 'E',
      pos: [27.8, B, -1], size: [4, 1.8, 4], color: '#FDBA74', shape: 'chip',
      desc: 'Flash Translation Layer. Maps each LBA (usually at 4 KiB granularity) to a Physical Page Address, picks write points, marks overwritten pages invalid and drives wear leveling and GC.'
    },
    ssd_dram: {
      label: 'SSD DRAM', sub: 'L2P table (~1 B / 1 KiB)', zone: 'E',
      pos: [27.8, B, -8.6], size: [9.2, 1.0, 2.6], color: '#5EEAD4', shape: 'box', style: 'l2p',
      desc: 'Controller DRAM holding the L2P mapping table (≈4 bytes per 4 KiB page ⇒ ~1 GB per TB) plus metadata. The 8 entry cells on top mirror the most recent L2P lookups/updates (amber = just remapped, green = mapped, teal = read lookup). PLP guarantees dirty map updates are journaled to NAND on power loss.'
    },
    ssd_wbuf: {
      label: 'Write buffer', sub: 'SRAM/DRAM write cache', zone: 'E',
      pos: [24, B, 8.2], size: [8.6, 1.0, 2.6], color: '#E2E8F0', shape: 'grid', style: 'cells',
      desc: 'Write buffer. Host data is staged here and the command can be completed once the data is power-loss protected; it is later aggregated into full NAND pages / multi-plane program units.'
    },
    ssd_fdp: {
      label: 'FDP placement', sub: 'Reclaim Unit Handles', zone: 'E',
      pos: [34.6, B, -8.4], size: [3.8, 1.6, 3.6], color: '#C4B5FD', shape: 'chip',
      desc: 'Flexible Data Placement (NVMe TP4146). The host tags writes with a Placement Handle → Reclaim Unit Handle (RUH); each RUH writes into its own Reclaim Unit so data with the same lifetime is co-located and GC copies little.'
    },
    ssd_gc: {
      label: 'GC engine', sub: 'victim select · relocate', zone: 'E',
      pos: [33.8, B, -1.6], size: [3.4, 1.6, 3.4], color: '#FDBA74', shape: 'chip',
      desc: 'Garbage collection. Selects a victim block (most invalid pages), relocates the still-valid pages to a fresh block, then erases the victim. Relocated bytes are the source of write amplification.'
    },
    ssd_ecc: {
      label: 'LDPC ECC', sub: 'encode · decode · Tanner graph', zone: 'E',
      pos: [31.6, B, 7.4], size: [3.6, 1.6, 3.4], color: '#F9A8D4', shape: 'chip', style: 'ldpc',
      desc: 'LDPC error correction, drawn as its Tanner graph: variable nodes (codeword bits, front row) connected to check nodes (parity equations, back row). It encodes parity on the way to NAND and iteratively decodes (hard → soft decision, read-retry) on the way back so raw bit errors never reach the host.'
    },
    ssd_plp: {
      label: 'PLP caps', sub: 'hold-up energy', zone: 'E',
      pos: [11.2, B, 8.8], size: [4, 2.2, 3.8], color: '#FDE68A', shape: 'cyl', style: 'caps',
      desc: 'Power Loss Protection capacitor bank (tantalum/polymer). On a power-fail interrupt it supplies hold-up energy for tens of milliseconds so the write buffer and dirty L2P data can be flushed to NAND.'
    },
    ssd_telem: {
      label: 'Telemetry / OCP logs', sub: 'C0h · C3h · DA1/DA2', zone: 'E',
      pos: [16.6, B, 9], size: [3.4, 1.4, 3.2], color: '#67E8F9', shape: 'chip',
      desc: 'Telemetry and OCP log engine: SMART / Health Extended (Log C0h: Physical Media Units Written/Read, etc.), Latency Monitor (Log C3h) buckets, and Telemetry Host/Controller-Initiated logs (DA1/DA2).'
    },
    ssd_onfi: {
      label: 'Flash channels', sub: 'ONFI / Toggle · CH0–CH3', zone: 'E',
      pos: [38.6, B, 0], size: [3, 1.4, 8.6], color: '#A5B4FC', shape: 'chip', style: 'channels',
      desc: 'Back-end flash channel controllers (ONFI / Toggle NAND interface), one per channel CH0–CH3, each wired to its own die. Each channel issues command, address and data cycles: program (80h–10h), read (00h–30h), erase (60h–D0h), status polls. The LED turns amber and data beads flow along the channel bus while its die is busy.'
    },

    /* ---------------- Zone F · NAND ---------------- */
    nand: {
      label: 'NAND array', sub: '4 dies · 2 planes · 3 blocks/plane · 8 WL pages', zone: 'F',
      pos: [58, 0, 0], size: [27.4, 3.6, 19.4], color: '#334155', shape: 'grid', style: 'dies',
      desc: '3D NAND flash organised exactly like a real device: 4 dies (one per channel, each a LUN with its own R/B# ready-busy LED and ONFI bond pads) → 2 planes per die (the block address LSB selects the plane: even blocks in Plane 0, odd blocks in Plane 1) → 3 erase blocks per plane → 8 pages per block. Each block is drawn as a vertical 3D NAND stack: every page is one wordline layer (WL0 at the bottom, programmed first), with a wordline staircase on the right, vertical channel-hole strings and copper bitlines on top, and a page buffer (data/cache register) in front of each plane. Pages are programmed in order inside an erased block, cannot be overwritten in place, and the block is the smallest erasable unit.'
    },

    /* ---------------- Zone G · OOB management ---------------- */
    bmc: {
      label: 'BMC', sub: 'OCP DC-SCM · Redfish', zone: 'G',
      pos: [8.4, 0, 19.6], size: [5.4, 1.6, 4.4], color: '#BEF264', shape: 'chip',
      desc: 'Baseboard Management Controller on an OCP DC-SCM module. Polls drive health, temperature and logs out of band over SMBus/I3C using MCTP + NVMe-MI, independent of the host OS.'
    },
    smbus: {
      label: 'SMBus / I3C · MCTP', sub: 'NVMe-MI sideband', zone: 'G',
      pos: [14, 0, 16], size: [6, 0.3, 8], color: '#84CC16', shape: 'link', style: 'rail',
      anchor: [16.6, 0.4, 16.4],
      rail: [[11.1, 19.6], [16.6, 19.6], [16.6, 10.6]],
      desc: 'Out-of-band sideband: SMBus/I2C (or I3C) carrying MCTP packets with NVMe Management Interface messages between the BMC and the SSD management endpoint.'
    }
  };
})();
