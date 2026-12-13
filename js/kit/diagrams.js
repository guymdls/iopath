/**
 * SuiteKit — Mini Schematic SVG Diagrams & Pillar Stack Indicator
 * Classic browser script (attaches window.SUITE_DIAGRAMS). Zero build step.
 */
(function (global) {
  'use strict';

  var FONT_SANS = 'IBM Plex Sans, -apple-system, sans-serif';
  var FONT_MONO = 'JetBrains Mono, monospace';

  function wrapSvg(body, label, h) {
    var height = h || 168;
    return (
      '<svg class="sk-diagram-svg" viewBox="0 0 440 ' + height + '" role="img" aria-label="' + label + '" xmlns="http://www.w3.org/2000/svg">' +
      '<defs>' +
      '<marker id="sk-arr-b" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,1 L7,4 L0,7 Z" fill="#2563EB"/></marker>' +
      '<marker id="sk-arr-r" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,1 L7,4 L0,7 Z" fill="#DC2626"/></marker>' +
      '<marker id="sk-arr-g" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,1 L7,4 L0,7 Z" fill="#059669"/></marker>' +
      '<marker id="sk-arr-v" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,1 L7,4 L0,7 Z" fill="#7C3AED"/></marker>' +
      '<marker id="sk-arr-s" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,1 L7,4 L0,7 Z" fill="#475569"/></marker>' +
      '</defs>' +
      '<rect x="1" y="1" width="438" height="' + (height - 2) + '" rx="8" fill="#F8FAFC" stroke="#E2E8F0"/>' +
      body +
      '</svg>'
    );
  }

  function box(x, y, w, h, title, sub, accent) {
    var col = accent || '#2563EB';
    var out = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="6" fill="#FFFFFF" stroke="#CBD5E1"/>';
    out += '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="4" rx="2" fill="' + col + '"/>';
    out += '<text x="' + (x + w / 2) + '" y="' + (y + (sub ? 22 : h / 2 + 4)) + '" text-anchor="middle" font-family="' + FONT_SANS + '" font-size="11" font-weight="700" fill="#0F172A">' + title + '</text>';
    if (sub) {
      out += '<text x="' + (x + w / 2) + '" y="' + (y + 37) + '" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#475569">' + sub + '</text>';
    }
    return out;
  }

  var DIAGRAMS = {
    waf: {
      caption: 'Conventional mixed-lifetime GC (WAF 2.50) vs FDP stream isolation (WAF 1.00)',
      svg: wrapSvg(
        '<text x="16" y="20" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#DC2626">MIXED BLOCK GC · WAF = (16 + 24) / 16 = 2.50</text>' +
        '<rect x="16" y="28" width="184" height="52" rx="5" fill="#FFFFFF" stroke="#FCA5A5"/>' +
        '<text x="24" y="42" font-family="' + FONT_MONO + '" font-size="8" fill="#64748B">VICTIM BLOCK (4KiB pages)</text>' +
        '<rect x="24" y="48" width="24" height="22" rx="3" fill="#2563EB"/><text x="36" y="62" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">V</text>' +
        '<rect x="52" y="48" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="64" y="62" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<rect x="80" y="48" width="24" height="22" rx="3" fill="#2563EB"/><text x="92" y="62" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">V</text>' +
        '<rect x="108" y="48" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="120" y="62" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<rect x="136" y="48" width="24" height="22" rx="3" fill="#2563EB"/><text x="148" y="62" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">V</text>' +
        '<rect x="164" y="48" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="176" y="62" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<line x1="204" y1="54" x2="246" y2="54" stroke="#DC2626" stroke-width="2" marker-end="url(#sk-arr-r)"/>' +
        '<text x="225" y="47" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#DC2626">GC Copy</text>' +
        box(252, 28, 172, 52, 'New Block: Host + GC', '16 KiB host + 24 KiB copy', '#DC2626') +
        '<text x="16" y="102" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#059669">FDP / ZNS STREAM ISOLATION · WAF = 1.00</text>' +
        '<rect x="16" y="110" width="184" height="44" rx="5" fill="#FFFFFF" stroke="#6EE7B7"/>' +
        '<rect x="24" y="120" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="36" y="134" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<rect x="52" y="120" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="64" y="134" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<rect x="80" y="120" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="92" y="134" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<rect x="108" y="120" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="120" y="134" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<rect x="136" y="120" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="148" y="134" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<rect x="164" y="120" width="24" height="22" rx="3" fill="#E2E8F0"/><text x="176" y="134" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">I</text>' +
        '<line x1="204" y1="132" x2="246" y2="132" stroke="#059669" stroke-width="2" marker-end="url(#sk-arr-g)"/>' +
        '<text x="225" y="125" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#059669">0 B copy</text>' +
        box(252, 110, 172, 44, 'Direct Block Erase', '0 valid pages · zero GC penalty', '#059669'),
        'Write Amplification Factor and Garbage Collection schematic'
      )
    },

    ftl: {
      caption: 'FTL translates Host LBA via DRAM L2P map to a fresh physical NAND page (out-of-place write)',
      svg: wrapSvg(
        box(16, 48, 92, 60, 'Host LBA', '0x40_2000', '#2563EB') +
        '<line x1="108" y1="78" x2="144" y2="78" stroke="#2563EB" stroke-width="2" marker-end="url(#sk-arr-b)"/>' +
        '<rect x="148" y="22" width="142" height="120" rx="6" fill="#FFFFFF" stroke="#93C5FD"/>' +
        '<rect x="148" y="22" width="142" height="4" rx="2" fill="#DC2626"/>' +
        '<text x="219" y="41" text-anchor="middle" font-family="' + FONT_SANS + '" font-size="11" font-weight="700" fill="#0F172A">DRAM L2P Table</text>' +
        '<text x="158" y="62" font-family="' + FONT_MONO + '" font-size="8.5" fill="#94A3B8" text-decoration="line-through">40_2000 → D0·B1·P2</text>' +
        '<text x="158" y="80" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#059669">40_2000 → D2·B4·P7</text>' +
        '<text x="158" y="100" font-family="' + FONT_MONO + '" font-size="8" fill="#475569">~1 GiB DRAM / 1 TB</text>' +
        '<text x="158" y="114" font-family="' + FONT_MONO + '" font-size="8" fill="#475569">4B entry per 4 KiB LBA</text>' +
        '<text x="158" y="130" font-family="' + FONT_MONO + '" font-size="8" fill="#DC2626">FTL: GC + Wear + BadBlk</text>' +
        '<line x1="290" y1="62" x2="324" y2="50" stroke="#94A3B8" stroke-width="1.5" stroke-dasharray="3 2"/>' +
        '<line x1="290" y1="84" x2="324" y2="104" stroke="#059669" stroke-width="2" marker-end="url(#sk-arr-g)"/>' +
        box(328, 26, 96, 48, 'Old PPA', 'Marked Invalid', '#94A3B8') +
        box(328, 88, 96, 52, 'New PPA', 'D2·B4·P7 Valid', '#059669'),
        'FTL Logical-to-Physical mapping and out-of-place write diagram'
      )
    },

    'nand-geo': {
      caption: '3D NAND physical hierarchy: Channel → Die (LUN) → Plane → Erase Block → Program Page',
      svg: wrapSvg(
        box(14, 52, 74, 58, 'Channel', 'ONFI 5/6', '#2563EB') +
        '<line x1="88" y1="81" x2="106" y2="81" stroke="#475569" stroke-width="1.6" marker-end="url(#sk-arr-s)"/>' +
        box(110, 52, 72, 58, 'Die / LUN', 'Indep. ops', '#4F46E5') +
        '<line x1="182" y1="81" x2="200" y2="81" stroke="#475569" stroke-width="1.6" marker-end="url(#sk-arr-s)"/>' +
        box(204, 52, 70, 58, 'Plane', '2–6 / die', '#7C3AED') +
        '<line x1="274" y1="81" x2="292" y2="81" stroke="#475569" stroke-width="1.6" marker-end="url(#sk-arr-s)"/>' +
        box(296, 52, 64, 58, 'Block', 'Erase unit', '#DC2626') +
        '<line x1="360" y1="81" x2="376" y2="81" stroke="#475569" stroke-width="1.6" marker-end="url(#sk-arr-s)"/>' +
        box(380, 52, 48, 58, 'Page', '4–16K', '#059669') +
        '<text x="220" y="138" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#475569">Read/Program granularity = Page (4–16 KiB)  ·  Erase granularity = Block (multi-MiB)</text>',
        '3D NAND geometry hierarchy from Channel down to Page'
      )
    },

    'sq-cq': {
      caption: 'Lock-free NVMe ring flow: Host writes 64B SQE → rings BAR0 Tail Doorbell → Controller posts 16B CQE + MSI-X',
      svg: wrapSvg(
        box(16, 20, 114, 52, 'Host SQ Ring', '64B SQE in RAM', '#2563EB') +
        box(16, 98, 114, 52, 'Host CQ Ring', '16B CQE + Phase', '#059669') +
        box(170, 58, 102, 54, 'BAR0 Doorbell', 'SQ1TDBL 1008h', '#DC2626') +
        box(308, 26, 116, 118, 'NVMe Controller', 'Fetch → Exec → Post', '#4F46E5') +
        '<line x1="130" y1="46" x2="168" y2="76" stroke="#2563EB" stroke-width="1.8" marker-end="url(#sk-arr-b)"/>' +
        '<text x="150" y="42" font-family="' + FONT_MONO + '" font-size="8" fill="#2563EB">1. Ring</text>' +
        '<line x1="272" y1="74" x2="306" y2="60" stroke="#DC2626" stroke-width="1.8" marker-end="url(#sk-arr-r)"/>' +
        '<text x="288" y="54" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#DC2626">2. DMA</text>' +
        '<line x1="308" y1="120" x2="132" y2="124" stroke="#059669" stroke-width="1.8" marker-end="url(#sk-arr-g)"/>' +
        '<text x="220" y="138" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#059669">3. CQE DMA + MSI-X  →  4. CQ1HDBL 100Ch</text>',
        'NVMe Submission Queue, Doorbell, and Completion Queue cycle'
      )
    },

    'prp-sgl': {
      caption: 'PRP uses fixed 4 KiB page pointers (with PRP List); SGL supports arbitrary byte-length segments',
      svg: wrapSvg(
        '<text x="18" y="22" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#2563EB">PRP (PSDT = 00b) · Fixed 4 KiB Pages</text>' +
        box(18, 30, 88, 44, 'PRP1', 'Offset + Pg 0', '#2563EB') +
        box(116, 30, 96, 44, 'PRP2 → List', 'Pg 1, Pg 2, Pg 3', '#2563EB') +
        '<line x1="212" y1="52" x2="246" y2="52" stroke="#2563EB" stroke-width="1.8" marker-end="url(#sk-arr-b)"/>' +
        box(250, 30, 174, 44, 'Host 4 KiB Pages', 'Offset 0 after PRP1', '#2563EB') +
        '<text x="18" y="98" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#059669">SGL (PSDT = 01b/10b) · Byte-Granular</text>' +
        box(18, 106, 194, 44, '16B SGL Descriptors', 'Addr + Any Length + Type', '#059669') +
        '<line x1="212" y1="128" x2="246" y2="128" stroke="#059669" stroke-width="1.8" marker-end="url(#sk-arr-g)"/>' +
        box(250, 106, 174, 44, 'Arbitrary Buffers', 'Unaligned · NVMe-oF req.', '#059669'),
        'PRP vs SGL data pointer layout comparison'
      )
    },

    fdp: {
      caption: 'FDP tags ordinary LBA Writes with DTYPE=02h + PID to steer hot/warm/cold streams into isolated Reclaim Units',
      svg: wrapSvg(
        box(14, 18, 118, 38, 'Stream 0 · Checkpoints', 'PID 0 → RUH 0', '#DC2626') +
        box(14, 64, 118, 38, 'Stream 1 · KV Spills', 'PID 1 → RUH 1', '#2563EB') +
        box(14, 110, 118, 38, 'Stream 2 · Audit Logs', 'PID 2 → RUH 2', '#059669') +
        '<line x1="132" y1="37" x2="174" y2="74" stroke="#DC2626" stroke-width="1.6" marker-end="url(#sk-arr-r)"/>' +
        '<line x1="132" y1="83" x2="174" y2="83" stroke="#2563EB" stroke-width="1.6" marker-end="url(#sk-arr-b)"/>' +
        '<line x1="132" y1="129" x2="174" y2="92" stroke="#059669" stroke-width="1.6" marker-end="url(#sk-arr-g)"/>' +
        box(178, 52, 104, 62, 'Same NSID', 'DTYPE=02h + PID', '#4F46E5') +
        '<line x1="282" y1="66" x2="314" y2="37" stroke="#DC2626" stroke-width="1.6" marker-end="url(#sk-arr-r)"/>' +
        '<line x1="282" y1="83" x2="314" y2="83" stroke="#2563EB" stroke-width="1.6" marker-end="url(#sk-arr-b)"/>' +
        '<line x1="282" y1="100" x2="314" y2="129" stroke="#059669" stroke-width="1.6" marker-end="url(#sk-arr-g)"/>' +
        box(318, 18, 108, 38, 'Reclaim Unit 0', 'Hot erase group', '#DC2626') +
        box(318, 64, 108, 38, 'Reclaim Unit 1', 'Warm erase group', '#2563EB') +
        box(318, 110, 108, 38, 'Reclaim Unit 2', 'Cold erase group', '#059669'),
        'Flexible Data Placement stream isolation into separate Reclaim Units'
      )
    },

    zns: {
      caption: 'ZNS divides LBA space into sequential-write zones aligned to erase blocks; Zone Append (7Dh) scales QD>1',
      svg: wrapSvg(
        box(16, 22, 126, 48, 'Zone 0 · Full', 'ZSLBA 0x0 → Reset 79h', '#94A3B8') +
        box(16, 86, 126, 56, 'Zone 1 · Open', 'Write Pointer (WP) →', '#059669') +
        '<rect x="166" y="22" width="258" height="120" rx="6" fill="#FFFFFF" stroke="#CBD5E1"/>' +
        '<text x="178" y="42" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#0F172A">ZONE 1 SEQUENTIAL STRIPE (CSI = 02h)</text>' +
        '<rect x="178" y="54" width="46" height="28" rx="3" fill="#059669"/><text x="201" y="71" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">Wr 0</text>' +
        '<rect x="228" y="54" width="46" height="28" rx="3" fill="#059669"/><text x="251" y="71" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">Wr 1</text>' +
        '<rect x="278" y="54" width="54" height="28" rx="3" fill="#2563EB"/><text x="305" y="71" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">7Dh App</text>' +
        '<rect x="336" y="54" width="76" height="28" rx="3" fill="#F1F5F9" stroke="#CBD5E1" stroke-dasharray="3 2"/><text x="374" y="71" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#64748B">Erased</text>' +
        '<text x="178" y="106" font-family="' + FONT_MONO + '" font-size="8.5" fill="#2563EB">Controller returns assigned ALBA in CQE DW0–1</text>' +
        '<text x="178" y="124" font-family="' + FONT_MONO + '" font-size="8.5" fill="#059669">No device GC · WAF = 1.00 · Small L2P DRAM</text>',
        'Zoned Namespaces sequential write pointer and Zone Append diagram'
      )
    },

    'oob-mi': {
      caption: 'Out-of-Band management runs over SMBus/I3C + MCTP + NVMe-MI completely independent of Host CPU & PCIe',
      svg: wrapSvg(
        box(16, 22, 114, 48, 'Host CPU / OS', 'PCIe In-Band Plane', '#94A3B8') +
        box(16, 98, 114, 52, 'BMC (DC-SCM)', '3.3Vaux Standby', '#059669') +
        '<line x1="130" y1="46" x2="306" y2="46" stroke="#CBD5E1" stroke-width="2" stroke-dasharray="4 3"/>' +
        '<text x="218" y="38" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#64748B">Host may be hung / powered off</text>' +
        '<line x1="130" y1="124" x2="176" y2="124" stroke="#059669" stroke-width="2" marker-end="url(#sk-arr-g)"/>' +
        box(180, 96, 108, 54, 'MCTP / NVMe-MI', 'SMBus / I3C · Type 04h', '#059669') +
        '<line x1="288" y1="124" x2="318" y2="124" stroke="#059669" stroke-width="2" marker-end="url(#sk-arr-g)"/>' +
        box(322, 24, 104, 126, 'NVMe eSSD', 'Temp · VPD · Health', '#DC2626'),
        'Out-of-band BMC to NVMe SSD management path over SMBus/I3C and MCTP'
      )
    },

    'pcie-flit': {
      caption: 'PCIe Gen 6 transitions from 128b/130b TLPs to PAM4 256-byte FLITs with built-in FEC & CRC',
      svg: wrapSvg(
        '<text x="18" y="22" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#475569">PCIe Gen 3–5 · NRZ 128b/130b Variable TLP</text>' +
        '<rect x="18" y="30" width="60" height="32" rx="4" fill="#2563EB"/><text x="48" y="50" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">Hdr</text>' +
        '<rect x="82" y="30" width="248" height="32" rx="4" fill="#EFF6FF" stroke="#93C5FD"/><text x="206" y="50" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="9" fill="#1E3A8A">Variable TLP Payload (up to MPS)</text>' +
        '<rect x="334" y="30" width="88" height="32" rx="4" fill="#64748B"/><text x="378" y="50" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">LCRC</text>' +
        '<text x="18" y="92" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#7C3AED">PCIe Gen 6 · PAM4 Fixed 256-Byte FLIT (64 GT/s)</text>' +
        '<rect x="18" y="100" width="256" height="38" rx="4" fill="#F5F3FF" stroke="#C4B5FD"/><text x="146" y="123" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#5B21B6">236 B TLP Slots (packed)</text>' +
        '<rect x="278" y="100" width="54" height="38" rx="4" fill="#7C3AED"/><text x="305" y="123" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">6B DLP</text>' +
        '<rect x="336" y="100" width="40" height="38" rx="4" fill="#059669"/><text x="356" y="123" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#FFF">8B CRC</text>' +
        '<rect x="380" y="100" width="42" height="38" rx="4" fill="#DC2626"/><text x="401" y="123" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#FFF">6B FEC</text>',
        'PCIe Gen 3-5 TLP vs PCIe Gen 6 256B FLIT framing'
      )
    },

    'dma-iommu': {
      caption: 'Device DMA addresses an IOVA; IOMMU checks IOTLB (or walks page tables) to enforce isolation & resolve PA',
      svg: wrapSvg(
        box(14, 48, 96, 62, 'NVMe DMA', 'IOVA 0xFFF8_0000', '#DC2626') +
        '<line x1="110" y1="79" x2="146" y2="79" stroke="#DC2626" stroke-width="2" marker-end="url(#sk-arr-r)"/>' +
        '<rect x="150" y="24" width="140" height="114" rx="6" fill="#FFFFFF" stroke="#93C5FD"/>' +
        '<rect x="150" y="24" width="140" height="4" rx="2" fill="#2563EB"/>' +
        '<text x="220" y="44" text-anchor="middle" font-family="' + FONT_SANS + '" font-size="11" font-weight="700" fill="#0F172A">IOMMU + IOTLB</text>' +
        '<rect x="162" y="54" width="116" height="32" rx="4" fill="#EFF6FF" stroke="#BFDBFE"/>' +
        '<text x="220" y="73" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#1D4ED8">IOTLB Hit: ~10 ns</text>' +
        '<text x="220" y="104" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#475569">Miss → Page Table Walk</text>' +
        '<text x="220" y="122" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#059669">Checks BDF + R/W Perms</text>' +
        '<line x1="290" y1="79" x2="324" y2="79" stroke="#059669" stroke-width="2" marker-end="url(#sk-arr-g)"/>' +
        box(328, 48, 98, 62, 'Host DRAM', 'PA 0x1_2F40_0000', '#059669'),
        'DMA and IOMMU/IOTLB address translation and isolation path'
      )
    },

    'cxl-pool': {
      caption: 'CXL 3.1 pools memory across hosts over PCIe physical lanes via cache-coherent CXL.mem load/store',
      svg: wrapSvg(
        box(16, 22, 102, 48, 'Host Node A', 'CPU Load/Store', '#2563EB') +
        box(16, 94, 102, 48, 'Host Node B', 'CPU Load/Store', '#2563EB') +
        '<line x1="118" y1="46" x2="162" y2="76" stroke="#2563EB" stroke-width="1.8" marker-end="url(#sk-arr-b)"/>' +
        '<line x1="118" y1="118" x2="162" y2="90" stroke="#2563EB" stroke-width="1.8" marker-end="url(#sk-arr-b)"/>' +
        box(166, 54, 104, 58, 'CXL 3.1 Switch', 'CXL.mem / .cache', '#7C3AED') +
        '<line x1="270" y1="83" x2="306" y2="50" stroke="#7C3AED" stroke-width="1.8" marker-end="url(#sk-arr-v)"/>' +
        '<line x1="270" y1="83" x2="306" y2="116" stroke="#7C3AED" stroke-width="1.8" marker-end="url(#sk-arr-v)"/>' +
        box(310, 22, 114, 50, 'Type 3 Pool 0', 'Dynamic DDR5', '#059669') +
        box(310, 92, 114, 50, 'Type 3 Pool 1', 'Shared NUMA Node', '#059669'),
        'CXL 3.1 coherent memory pooling switch topology'
      )
    },

    'mem-pyramid': {
      caption: 'AI Memory Wall bridged by tiering: On-chip SRAM → HBM → Host DRAM/CXL → 3D HBF → NVMe eSSD',
      svg: wrapSvg(
        '<rect x="135" y="14" width="170" height="24" rx="4" fill="#7C3AED"/><text x="220" y="30" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#FFF">SRAM · ~25 TB/s · MBs</text>' +
        '<rect x="105" y="42" width="230" height="24" rx="4" fill="#2563EB"/><text x="220" y="58" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#FFF">HBM3E/4 · 6–8 TB/s · 192–288 GB</text>' +
        '<rect x="75" y="70" width="290" height="24" rx="4" fill="#0D9488"/><text x="220" y="86" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#FFF">DDR5 DRAM / CXL · ~0.5 TB/s · 1–4 TB</text>' +
        '<rect x="45" y="98" width="350" height="24" rx="4" fill="#059669"/><text x="220" y="114" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#FFF">OCP HBF (16-Hi NAND) · ~1.6 TB/s · 2–4 TB/pkg</text>' +
        '<rect x="15" y="126" width="410" height="26" rx="4" fill="#DC2626"/><text x="220" y="143" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#FFF">NVMe eSSD (PCIe Gen5/6) · 14–28 GB/s · 30–122 TB/drive</text>',
        'Memory and storage hierarchy pyramid from SRAM through HBM, DRAM, HBF to NVMe eSSD'
      )
    },

    gds: {
      caption: 'GPUDirect Storage (cuFile) DMAs straight from NVMe eSSD to GPU HBM, eliminating CPU DRAM bounce copies',
      svg: wrapSvg(
        box(16, 22, 108, 48, 'Host CPU / DRAM', 'Control only (SQ/CQ)', '#94A3B8') +
        '<text x="220" y="34" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#94A3B8" text-decoration="line-through">Legacy: SSD → Host DRAM → cudaMemcpy → GPU (2× PCIe)</text>' +
        box(16, 94, 114, 52, 'NVMe eSSD', 'BAR0 / PCIe x4', '#DC2626') +
        '<line x1="130" y1="120" x2="178" y2="120" stroke="#059669" stroke-width="2.4" marker-end="url(#sk-arr-g)"/>' +
        box(182, 94, 104, 52, 'PCIe Switch', 'Peer-to-Peer TLP', '#059669') +
        '<line x1="286" y1="120" x2="318" y2="120" stroke="#059669" stroke-width="2.4" marker-end="url(#sk-arr-g)"/>' +
        box(322, 94, 104, 52, 'GPU HBM', 'nvidia-fs BAR1 PA', '#7C3AED') +
        '<text x="256" y="78" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#059669">cuFileRead(): 1× Direct P2P DMA (zero CPU copy)</text>',
        'GPUDirect Storage peer-to-peer DMA bypassing host DRAM'
      )
    },

    'paged-attn': {
      caption: 'PagedAttention maps logical token sequences to non-contiguous physical KV blocks — eliminating fragmentation',
      svg: wrapSvg(
        box(16, 24, 128, 46, 'Request A Tokens', 'Blk 0 → 3, Blk 1 → 1', '#7C3AED') +
        box(16, 92, 128, 46, 'Request B (Shared)', 'Blk 0 → 3, Blk 1 → 4', '#2563EB') +
        '<line x1="144" y1="47" x2="196" y2="47" stroke="#7C3AED" stroke-width="1.8" marker-end="url(#sk-arr-v)"/>' +
        '<line x1="144" y1="115" x2="196" y2="74" stroke="#2563EB" stroke-width="1.8" marker-end="url(#sk-arr-b)"/>' +
        '<rect x="200" y="20" width="224" height="128" rx="6" fill="#FFFFFF" stroke="#C4B5FD"/>' +
        '<text x="312" y="38" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#5B21B6">PHYSICAL HBM KV BLOCK POOL</text>' +
        '<rect x="214" y="48" width="44" height="34" rx="4" fill="#F1F5F9" stroke="#CBD5E1"/><text x="236" y="69" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">B0 Free</text>' +
        '<rect x="266" y="48" width="44" height="34" rx="4" fill="#7C3AED"/><text x="288" y="69" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">B1 (A)</text>' +
        '<rect x="318" y="48" width="44" height="34" rx="4" fill="#F1F5F9" stroke="#CBD5E1"/><text x="340" y="69" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#64748B">B2 Free</text>' +
        '<rect x="370" y="48" width="44" height="34" rx="4" fill="#059669"/><text x="392" y="69" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#FFF">B3 A+B</text>' +
        '<rect x="214" y="92" width="44" height="34" rx="4" fill="#2563EB"/><text x="236" y="113" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#FFF">B4 (B)</text>' +
        '<text x="268" y="112" font-family="' + FONT_MONO + '" font-size="8" fill="#059669">Prefix sharing + <4% waste</text>',
        'PagedAttention virtual-to-physical KV block table mapping'
      )
    },

    'kv-tiering': {
      caption: 'Long-context KV-Cache spills cleanly across 3 tiers (LMCache / Mooncake / NIXL) to avoid recomputing Prefill',
      svg: wrapSvg(
        box(16, 44, 118, 72, 'Tier 1 · GPU HBM', 'Active tokens · 8 TB/s', '#7C3AED') +
        '<line x1="134" y1="80" x2="160" y2="80" stroke="#7C3AED" stroke-width="1.8" marker-end="url(#sk-arr-v)"/>' +
        box(164, 44, 118, 72, 'Tier 2 · Host DRAM', 'Warm prefix · ~500 GB/s', '#2563EB') +
        '<line x1="282" y1="80" x2="308" y2="80" stroke="#2563EB" stroke-width="1.8" marker-end="url(#sk-arr-b)"/>' +
        box(312, 44, 114, 72, 'Tier 3 · NVMe eSSD', 'Cold pool · 14–28 GB/s', '#DC2626') +
        '<text x="220" y="142" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#475569">Prefix cache hit pulls precomputed KV blocks instead of re-running O(N^2) attention</text>',
        'Three-tier LLM KV-Cache offloading across HBM, Host DRAM, and NVMe SSD'
      )
    },

    'prefill-decode': {
      caption: 'LLM inference splits into two opposite hardware regimes: Compute-Bound Prefill (TTFT) vs Bandwidth-Bound Decode (TPOT)',
      svg: wrapSvg(
        '<rect x="16" y="20" width="194" height="128" rx="6" fill="#FFFFFF" stroke="#C4B5FD"/>' +
        '<rect x="16" y="20" width="194" height="4" rx="2" fill="#7C3AED"/>' +
        '<text x="113" y="42" text-anchor="middle" font-family="' + FONT_SANS + '" font-size="11" font-weight="700" fill="#0F172A">1. PREFILL (Prompt)</text>' +
        '<text x="113" y="62" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#7C3AED">COMPUTE-BOUND (GEMM)</text>' +
        '<text x="113" y="84" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#475569">Processes all prompt tokens</text>' +
        '<text x="113" y="100" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#475569">in parallel → fills KV-Cache</text>' +
        '<text x="113" y="128" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#0F172A">Drives TTFT</text>' +
        '<line x1="210" y1="84" x2="228" y2="84" stroke="#475569" stroke-width="2" marker-end="url(#sk-arr-s)"/>' +
        '<rect x="232" y="20" width="192" height="128" rx="6" fill="#FFFFFF" stroke="#93C5FD"/>' +
        '<rect x="232" y="20" width="192" height="4" rx="2" fill="#2563EB"/>' +
        '<text x="328" y="42" text-anchor="middle" font-family="' + FONT_SANS + '" font-size="11" font-weight="700" fill="#0F172A">2. DECODE (Generation)</text>' +
        '<text x="328" y="62" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#2563EB">HBM BANDWIDTH-BOUND</text>' +
        '<text x="328" y="84" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#475569">1 token/step · streams all</text>' +
        '<text x="328" y="100" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#475569">weights + KV from HBM</text>' +
        '<text x="328" y="128" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#0F172A">Drives TPOT</text>',
        'LLM Prefill vs Decode hardware bottleneck split'
      )
    },

    plp: {
      caption: 'Power-Loss Protection: PMIC trips on 12V drop → hold-up caps power controller while dirty DRAM & L2P flush to NAND',
      svg: wrapSvg(
        box(14, 46, 86, 58, '12V Drop', 'PMIC < 10.5V', '#DC2626') +
        '<line x1="100" y1="75" x2="122" y2="75" stroke="#DC2626" stroke-width="1.8" marker-end="url(#sk-arr-r)"/>' +
        box(126, 46, 94, 58, 'Hold-Up Caps', 'Isolate & Discharge', '#D97706') +
        '<line x1="220" y1="75" x2="242" y2="75" stroke="#059669" stroke-width="1.8" marker-end="url(#sk-arr-g)"/>' +
        box(246, 46, 88, 58, 'DRAM + L2P', 'Emergency Flush', '#2563EB') +
        '<line x1="334" y1="75" x2="354" y2="75" stroke="#059669" stroke-width="1.8" marker-end="url(#sk-arr-g)"/>' +
        box(358, 46, 68, 58, 'NAND', 'Zero Loss', '#059669') +
        '<text x="220" y="134" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#475569">OCP PLP-1: All acknowledged writes safe · FID C6h cap health check every 15 min</text>',
        'Power-Loss Protection emergency hold-up capacitor flush sequence'
      )
    },

    'latency-mon': {
      caption: 'OCP Latency Monitor (FID C5h / LID C3h) bins SQ-fetch-to-CQ-write outliers across Thresholds A–D and triggers debug logs',
      svg: wrapSvg(
        '<text x="18" y="22" font-family="' + FONT_MONO + '" font-size="9" font-weight="700" fill="#0F172A">OCP LID C3h ACTIVE BUCKETS (defaults: 30 / 100 / 155 / 235 ms)</text>' +
        '<rect x="18" y="34" width="88" height="58" rx="5" fill="#ECFDF5" stroke="#6EE7B7"/>' +
        '<text x="62" y="54" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#047857">&lt; Thr A</text>' +
        '<text x="62" y="72" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#065F46">Normal I/O</text>' +
        '<rect x="114" y="34" width="72" height="58" rx="5" fill="#EFF6FF" stroke="#93C5FD"/>' +
        '<text x="150" y="54" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#1D4ED8">Bkt 0</text>' +
        '<text x="150" y="72" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#1E40AF">[A, B)</text>' +
        '<rect x="194" y="34" width="72" height="58" rx="5" fill="#FEF3C7" stroke="#FCD34D"/>' +
        '<text x="230" y="54" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#B45309">Bkt 1</text>' +
        '<text x="230" y="72" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#92400E">[B, C)</text>' +
        '<rect x="274" y="34" width="72" height="58" rx="5" fill="#FFEDD5" stroke="#FDBA74"/>' +
        '<text x="310" y="54" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#C2410C">Bkt 2</text>' +
        '<text x="310" y="72" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#9A3412">[C, D)</text>' +
        '<rect x="354" y="34" width="70" height="58" rx="5" fill="#FEE2E2" stroke="#FCA5A5"/>' +
        '<text x="389" y="54" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="#B91C1C">Bkt 3</text>' +
        '<text x="389" y="72" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8" fill="#991B1B">&ge; D</text>' +
        '<line x1="389" y1="92" x2="389" y2="112" stroke="#DC2626" stroke-width="1.8" marker-end="url(#sk-arr-r)"/>' +
        '<rect x="18" y="114" width="406" height="36" rx="5" fill="#FFFFFF" stroke="#CBD5E1"/>' +
        '<text x="221" y="136" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" fill="#0F172A">Trigger → Latches Telemetry (LID 08h / v2.7 LID CAh) + Timestamp · Rolls to Static</text>',
        'OCP Latency Monitor active threshold buckets and telemetry trigger diagram'
      )
    }
  };

  /**
   * Mini 5-Pillar Stack Indicator SVG for Big Picture Primers
   * Highlights where the active pillar sits in the overall platform.
   */
  function renderStackMini(activePillar) {
    var rows = [
      { id: 'ai-stack', label: '5 · AI Workloads & Lifecycle', color: '#7C3AED' },
      { id: 'io-path',  label: '4 · Storage I/O Path (Host → NAND)', color: '#4F46E5' },
      { id: 'ai-hw',    label: '3 · Data-Center & AI Hardware', color: '#0D9488' },
      { id: 'classic',  label: '2 · Classic Computer Architecture', color: '#2563EB' }
    ];
    var isSpecs = activePillar === 'specs';
    var isAll = activePillar === 'all';
    var body = '';
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var y = 12 + i * 32;
      var active = isAll || activePillar === r.id;
      body += '<rect x="12" y="' + y + '" width="232" height="26" rx="5" fill="' + (active ? r.color : '#FFFFFF') + '" stroke="' + (active ? r.color : '#CBD5E1') + '" stroke-width="' + (active ? '1.5' : '1') + '"/>';
      body += '<text x="24" y="' + (y + 16) + '" font-family="' + FONT_SANS + '" font-size="9.5" font-weight="' + (active ? '700' : '500') + '" fill="' + (active ? '#FFFFFF' : '#475569') + '">' + r.label + '</text>';
    }
    var railActive = isAll || isSpecs;
    body += '<rect x="254" y="12" width="74" height="122" rx="5" fill="' + (railActive ? '#059669' : '#FFFFFF') + '" stroke="' + (railActive ? '#059669' : '#CBD5E1') + '" stroke-width="' + (railActive ? '1.5' : '1') + '"/>';
    body += '<text x="291" y="64" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="8.5" font-weight="700" fill="' + (railActive ? '#FFFFFF' : '#059669') + '">SPECS</text>';
    body += '<text x="291" y="78" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="7.5" fill="' + (railActive ? '#ECFDF5' : '#64748B') + '">NVMe 2.4</text>';
    body += '<text x="291" y="90" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="7.5" fill="' + (railActive ? '#ECFDF5' : '#64748B') + '">OCP DSSD</text>';
    body += '<text x="291" y="102" text-anchor="middle" font-family="' + FONT_MONO + '" font-size="7.5" fill="' + (railActive ? '#ECFDF5' : '#64748B') + '">OCP HBF</text>';
    return '<svg class="sk-stack-mini" viewBox="0 0 340 146" role="img" aria-label="Platform stack position indicator" xmlns="http://www.w3.org/2000/svg"><rect x="1" y="1" width="338" height="144" rx="8" fill="#F8FAFC" stroke="#E2E8F0"/>' + body + '</svg>';
  }

  global.SUITE_DIAGRAMS = {
    items: DIAGRAMS,
    get: function (id) { return DIAGRAMS[id] || null; },
    renderStackMini: renderStackMini
  };
})(typeof window !== 'undefined' ? window : globalThis);
