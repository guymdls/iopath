# IOPath — AI Workload → NAND I/O Journey Simulator

**Live App:** https://guymdls.github.io/iopath/  
**Author Platform:** https://guymdls.github.io/

IOPath traces, step by step in an interactive 3D cutaway world, the exact journey of an AI-workload I/O command — from the application through `io_uring`, `blk-mq`, and the Linux NVMe driver (`nvme.ko`), into the Submission Queue ring, across BAR0 doorbells, IOMMU (`IOTLB`), Root Complex, and PCIe Gen5 link, into the SSD controller (command fetch, firmware, PRP/SGL DMA engine, FTL + `L2P` in SSD DRAM, write buffer, FDP placement, Garbage Collection, LDPC ECC, ONFI flash channels) down to 3D NAND pages — and back through the Completion Queue and MSI-X.

Part of the Guy Medalsi engineering suite: [ArchStack](https://guymdls.github.io/archstack/) · [SpecLab](https://guymdls.github.io/speclab/) · [AIStack](https://guymdls.github.io/aistack/) · [NVMe 3D Lab](https://guymdls.github.io/ssd-3d/).

---

## 10 Spec-Verified Scenarios (127 Steps)

Every opcode, bit range, doorbell stride, log page ID, and feature ID is verified against **NVMe Base 2.4**, **NVM Command Set 1.3**, **NVMe over PCIe Transport 1.4**, **NVMe-MI 2.2**, **NVMe ZNS 1.2**, **NVMe KV 1.1**, and **OCP Datacenter NVMe SSD v2.7**:

1. **`std-write` · Standard LBA Checkpoint Write (16 KiB):** PyTorch DCP → `io_uring O_DIRECT` → `PRP1` + `PRP List` → `SQ1TDBL` → IOMMU translation → DMA into PLP-backed write buffer → early CQE + MSI-X → background 4-die NAND program & OCP `LID C0h` media counters.
2. **`std-read` · Standard LBA DataLoader Random Read (4 KiB):** `Read (02h)` → `PRP1` → FTL `L2P` lookup in SSD DRAM → ONFI sense (`tR`) → LDPC decode → DMA `MWr` to host DRAM → CQE + MSI-X.
3. **`fdp-write` · Flexible Data Placement (`DTYPE = 02h`):** Three concurrent AI streams (`PHNDL 0/1/2 → RUH 0/1/2`) isolated into dedicated Reclaim Units (`LID 20h–23h`, OCP `§6.1.2` Single Reclaim Group, `WAF = 1.00`).
4. **`zns-append` · Zoned Namespaces (`CSI 02h`) `Zone Append (7Dh)` & Reset:** Nameless sequential zone append returning controller-assigned `ALBA` in `CQE DW0–1`, zero per-4K L2P/GC, and clean `Zone Management Send (79h / 04h)` reset (`WAF = 1.00`).
5. **`kv-cmd` · NVMe Key-Value Command Set (`CSI 01h`) `Store` & `Retrieve`:** Native 16-byte key (`Store 01h` / `Retrieve 02h`) hashed directly in SSD DRAM (`KeyHash → PPA + len`), bypassing POSIX filesystem extents, LBA allocation, and LSM compaction.
6. **`gc-std` · Steady-State Garbage Collection — Conventional LBA (`WAF = 2.50`):** Mixed-stream block fragmentation forces greedy victim selection, valid-page ONFI read + relocation, atomic L2P remap, and block erase (exposed via OCP `LID C0h SMART-1`).
7. **`gc-fdp` · Steady-State Garbage Collection — With FDP (`WAF = 1.00`):** Stream-segregated Reclaim Unit invalidates completely on checkpoint rotation (`Dataset Management 09h`), erasing with **0 bytes relocated**.
8. **`gds-read` · GPUDirect Storage (`cuFile`) Peer-to-Peer Read:** `nvidia-fs` pins GPU `BAR1` (`HBM`) pages so SSD DMA writes tensor shards directly across the PCIe switch into GPU HBM with zero host DRAM bounce buffer.
9. **`plp-flush` · Power-Loss Protection Mid-Write (`OCP §7.8`, `FID C2h / C6h`):** `12V` drop triggers hold-up capacitor discharge, halting PCIe fetches and flushing volatile write buffer + L2P journal to `pSLC` NAND (`SMART-15 Incomplete Shutdowns = 0`).
10. **`telemetry` · Tail-Latency Spike → OCP Latency Monitor (`C3h/C5h`) → Telemetry + OOB `NVMe-MI`:** Read-retry outlier trips Bucket 3 debug trigger, freezing `LID 08h` (`DA1/DA2` `16 Event FIFOs`) + `AEN`, while the BMC polls health & logs out-of-band over `SMBus/I3C + MCTP`.

---

## Controls & Deep Links

| Control | Action |
|---|---|
| `Space` | Play / pause |
| `←` / `→` | Previous / next step |
| `+` / `−` | Zoom in / out |
| `F` | Fit entire 3D world |
| `I` | Isolate active step actors |
| `L` | Toggle entity labels |
| `A` | Toggle auto-follow camera |
| Drag / right-drag / wheel | Orbit / pan / zoom |

Deep links: `?s=<scenarioId>&step=<0..N>&tab=queues|l2p|nand|telem`
