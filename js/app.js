/* IOPath — UI controller (ENGINE owner)
 * Exposes window.IOPathApp = { state, load(id, step), goto(step), play(), pause(), next(), prev(), restart(), world }
 * URL: ?s=<scenarioId>&step=<n>  (n = 0 overview, 1..N = step number as shown in the UI)
 *      QA extras: &t=<0..1> freeze the step's packet animation at that fraction, &follow=0, &iso=1, &labels=0, &tab=<queues|l2p|nand|telem>, &zoom=<factor>
 */
(function () {
  'use strict';
  var W = window, D = document;

  function warn() { try { console.warn.apply(console, ['[IOPath]'].concat([].slice.call(arguments))); } catch (e) { /* ignore */ } }
  function $(id) { return D.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function rich(s) {
    var html = esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
    return W.SuiteKit ? W.SuiteKit.linkify(html) : html;
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  var PHASE_COLORS = {
    'Workload': '#6366F1', 'Host Stack': '#8B5CF6', 'Submission': '#2563EB', 'Doorbell': '#7C3AED', 'Fetch': '#0284C7',
    'Translate': '#CA8A04', 'DMA': '#059669', 'FTL': '#D97706', 'Buffer': '#0D9488', 'NAND': '#4338CA',
    'Completion': '#F59E0B', 'Interrupt': '#DC2626', 'GC': '#EA580C', 'Power': '#B91C1C', 'Telemetry': '#0891B2', 'OOB': '#65A30D'
  };
  var KIND_LEGEND = [
    ['sqe', 'SQE command'], ['doorbell', 'Doorbell write'], ['tlp', 'TLP read req'], ['data_w', 'Write data'],
    ['data_r', 'Read data'], ['cqe', 'CQE completion'], ['irq', 'MSI-X interrupt'], ['map', 'IOMMU / L2P map'],
    ['nand', 'ONFI command'], ['gc', 'GC relocation'], ['log', 'Telemetry log'], ['power', 'Power / PLP'], ['mgmt', 'NVMe-MI (MCTP)']
  ];
  var DEFAULT_KIND = { sqe: '#2563EB', doorbell: '#7C3AED', tlp: '#64748B', data_w: '#10B981', data_r: '#14B8A6', cqe: '#F59E0B', irq: '#DC2626', map: '#EAB308', gc: '#F97316', log: '#06B6D4', power: '#EF4444', mgmt: '#84CC16', nand: '#4F46E5' };

  var WAPI = W.IOPathWorld || null;
  var KIND = (WAPI && WAPI.KIND_COLORS) || DEFAULT_KIND;
  var computeState = (WAPI && WAPI.computeState) || (W.IOPathState && W.IOPathState.computeState) || function () { return null; };
  var ENTS = W.IOPATH_ENTITIES || {};
  var ZONES = W.IOPATH_ZONES || [];

  function phaseColor(p) { return PHASE_COLORS[p] || '#4F46E5'; }

  /* ---------- scenarios (defensive normalisation) ---------- */
  var RAW = Array.isArray(W.IOPATH_SCENARIOS) ? W.IOPATH_SCENARIOS : [];
  var SCN = RAW.filter(function (s) {
    var ok = s && typeof s === 'object' && s.id && Array.isArray(s.steps);
    if (!ok) warn('skipping invalid scenario', s && s.id);
    return ok;
  });

  var S = {
    scn: null, idx: 0, playing: false, animating: false, speed: 1,
    follow: true, isolate: false, labels: true, tab: 'queues', selected: null,
    timer: null, freezeT: null
  };
  var world = null;
  var appEl = $('app');

  function N() { return S.scn ? S.scn.steps.length : 0; }
  function stepAt(k) { return S.scn && k >= 1 ? (S.scn.steps[k - 1] || null) : null; }
  function stateAt(k) { return S.scn ? computeState(S.scn, k - 1) : null; }
  function durOf(step) { return Math.max(400, ((step && step.ms) || 2200) / S.speed); }

  /* =====================================================================
   * Left panel
   * ===================================================================== */
  function buildLegend() {
    var el = $('legend');
    var h = '<div class="legend-title"><span>How to read</span><span>packet kinds</span></div><div class="legend-grid">';
    KIND_LEGEND.forEach(function (k) { h += '<span class="lg" style="--c:' + (KIND[k[0]] || '#64748B') + '"><i></i>' + esc(k[1]) + '</span>'; });
    h += '</div><div class="legend-note">Glowing outline = step actors. Cubes on rings, buffer cells and NAND pages show live state.</div>';
    el.innerHTML = h;
  }

  function buildList() {
    var el = $('scnList');
    if (!SCN.length) { el.innerHTML = '<div class="empty">No scenarios loaded.</div>'; return; }
    var groups = [], byG = {};
    SCN.forEach(function (s) { var g = s.group || 'Scenarios'; if (!byG[g]) { byG[g] = []; groups.push(g); } byG[g].push(s); });
    var h = '', n = 0;
    groups.forEach(function (g) {
      h += '<div class="grp-title">' + esc(g) + '</div>';
      byG[g].forEach(function (s) {
        n++;
        var w = s.workload || {};
        h += '<button type="button" class="scn" data-id="' + esc(s.id) + '" style="--c:' + esc(s.accent || '#4F46E5') + '" title="' + esc(s.title) + '">' +
          '<span class="dot"></span><span class="num">' + n + '</span>' +
          '<div class="scn-t">' + esc(s.title || s.id) + '</div>' +
          (w.name ? '<div class="scn-w">' + esc(w.name) + '</div>' : '') +
          '<div class="scn-n">' + s.steps.length + ' steps' + (w.io ? ' · ' + esc(w.io) : '') + '</div></button>';
      });
    });
    el.innerHTML = h;
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('.scn'); if (!b) return;
      load(b.getAttribute('data-id'), 0);
    });
  }
  function markActiveCard() {
    [].forEach.call(D.querySelectorAll('.scn'), function (b) { b.classList.toggle('is-on', !!S.scn && b.getAttribute('data-id') === S.scn.id); });
  }

  /* =====================================================================
   * Timeline
   * ===================================================================== */
  var tickEls = [];
  function buildTicks() {
    var el = $('ticks');
    tickEls = [];
    var h = '';
    (S.scn ? S.scn.steps : []).forEach(function (st, i) {
      var c = phaseColor(st.phase);
      h += '<div class="tick" data-k="' + (i + 1) + '" style="--pc:' + c + '"><div class="bar"><div class="fill"></div></div>' +
        '<div class="tt"><b>' + (i + 1) + ' · ' + esc(st.phase || '') + '</b> — ' + esc(st.title || '') + '</div></div>';
    });
    el.innerHTML = h;
    tickEls = [].slice.call(el.querySelectorAll('.tick'));
    renderTicks();
  }
  function renderTicks() {
    tickEls.forEach(function (t, i) {
      var k = i + 1;
      t.classList.toggle('is-cur', k === S.idx);
      t.classList.toggle('is-done', k < S.idx || (k === S.idx && !S.animating));
      var f = t.querySelector('.fill');
      if (k === S.idx && S.animating) { /* progress handled per frame */ } else f.style.width = '';
    });
    $('stepCount').textContent = S.idx + ' / ' + N();
  }
  function progressFrame() {
    if (!S.animating || !world || !tickEls[S.idx - 1]) return;
    var f = tickEls[S.idx - 1].querySelector('.fill');
    f.style.width = (world.getProgress() * 100).toFixed(1) + '%';
  }
  function bindTimeline() {
    var tl = $('timeline'), down = false, lastK = -1;
    function kAt(ev) {
      var r = $('ticks').getBoundingClientRect();
      if (!N()) return -1;
      var x = clamp((ev.clientX - r.left) / r.width, 0, 0.9999);
      return Math.floor(x * N()) + 1;
    }
    tl.addEventListener('pointerdown', function (ev) {
      if (!N()) return;
      down = true; try { tl.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      pause();
      var k = kAt(ev); lastK = k; if (k > 0) jump(k);
    });
    tl.addEventListener('pointermove', function (ev) {
      if (!down) return;
      var k = kAt(ev); if (k > 0 && k !== lastK) { lastK = k; jump(k); }
    });
    function up() { down = false; }
    tl.addEventListener('pointerup', up); tl.addEventListener('pointercancel', up);
  }

  /* =====================================================================
   * Banner + step card
   * ===================================================================== */
  function renderBanner() {
    var b = $('banner');
    if (!S.scn) { b.innerHTML = ''; return; }
    var st = stepAt(S.idx);
    if (!st) {
      b.innerHTML = '<span class="chip" style="--pc:' + esc(S.scn.accent || '#4F46E5') + '">Overview</span><span class="bn-title">' + esc(S.scn.title) + '</span><span class="sep">·</span><span class="bn-step">' + N() + ' steps · press ▶</span>';
      return;
    }
    b.innerHTML = '<span class="bn-step">Step ' + S.idx + '/' + N() + '</span><span class="chip" style="--pc:' + phaseColor(st.phase) + '">' + esc(st.phase || 'Step') + '</span><span class="bn-title">' + esc(st.title || '') + '</span>';
  }

  function entName(id) { return ENTS[id] ? ENTS[id].label : id; }

  function renderStepCard() {
    var el = $('stepCard');
    if (!S.scn) {
      el.innerHTML = '<div class="step-title">No scenario</div><p class="intro-sum">Add scenarios in <code>js/scenarios.js</code> (window.IOPATH_SCENARIOS).</p>';
      return;
    }
    var st = stepAt(S.idx);
    $('rightTitle').textContent = st ? 'Step ' + S.idx + ' of ' + N() : 'Scenario';
    if (!st) {
      var w = S.scn.workload || {};
      var rows = [['Workload', w.name], ['Stack', w.stack], ['I/O', w.io], ['Group', S.scn.group], ['Steps', String(N())]].filter(function (r) { return r[1]; });
      el.innerHTML = '<div class="step-top"><span class="chip soft" style="--pc:' + esc(S.scn.accent || '#4F46E5') + '">' + esc(S.scn.group || 'Scenario') + '</span><span class="step-idx">overview</span></div>' +
        '<h2 class="step-title">' + esc(S.scn.title || S.scn.id) + '</h2>' +
        (S.scn.summary ? '<p class="intro-sum">' + rich(S.scn.summary) + '</p>' : '') +
        '<table class="kv">' + rows.map(function (r) { return '<tr><td>' + esc(r[0]) + '</td><td>' + rich(r[1]) + '</td></tr>'; }).join('') + '</table>' +
        '<div class="cta"><span class="kbd">Space</span> play · <span class="kbd">→</span> step · <span class="kbd">F</span> fit · <span class="kbd">I</span> isolate</div>';
      return;
    }
    var c = phaseColor(st.phase);
    var h = '<div class="step-top"><span class="chip" style="--pc:' + c + '">' + esc(st.phase || 'Step') + '</span><span class="step-idx">' + esc(st.id || '') + ' · ' + S.idx + '/' + N() + '</span></div>';
    h += '<h2 class="step-title">' + esc(st.title || '') + '</h2>';
    if (st.detail) h += '<p class="step-detail">' + rich(st.detail) + '</p>';
    if (st.spec) h += '<div class="spec">§ ' + rich(st.spec) + '</div>';
    if (Array.isArray(st.actors) && st.actors.length) {
      h += '<div class="actors">' + st.actors.map(function (a) { return '<button type="button" class="actor-pill" data-ent="' + esc(a) + '">' + esc(entName(a)) + '</button>'; }).join('') + '</div>';
    }
    if (Array.isArray(st.fields) && st.fields.length) {
      h += '<table class="kv">' + st.fields.slice(0, 12).map(function (f) { return '<tr><td>' + esc(f && f.k) + '</td><td>' + rich(f && f.v) + '</td></tr>'; }).join('') + '</table>';
    }
    el.innerHTML = h;
  }

  function renderOutcome() {
    var el = $('outcomeCard');
    var show = S.scn && N() && S.idx === N() && !S.animating && Array.isArray(S.scn.outcome) && S.scn.outcome.length;
    if (!show) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = '<div class="oc-title">✓ Journey complete — outcome</div><div class="oc-grid">' +
      S.scn.outcome.map(function (o) { return '<div class="oc-item"><div class="k">' + esc(o && o.k) + '</div><div class="v">' + rich(o && o.v) + '</div></div>'; }).join('') + '</div>';
  }

  function renderEntity() {
    var el = $('entCard');
    var id = S.selected, d = id && ENTS[id];
    if (!d) { el.hidden = true; return; }
    var zone = ZONES.filter(function (z) { return z.id === d.zone; })[0];
    var uses = S.scn ? S.scn.steps.reduce(function (n, st) { return n + ((st.actors || []).indexOf(id) >= 0 ? 1 : 0); }, 0) : 0;
    el.hidden = false;
    el.innerHTML = '<div class="ent-head"><div><div class="ent-title">' + esc(d.label) + '</div><div class="ent-sub">' + esc(d.sub || '') + ' · <span style="color:#64748B">' + esc(id) + '</span></div></div><button type="button" class="x-btn" id="entClose" aria-label="Close">×</button></div>' +
      '<p class="ent-desc">' + rich(d.desc || '') + '</p>' +
      '<div class="ent-meta">' + esc(zone ? zone.title : 'Zone ' + d.zone) + (S.scn ? ' · actor in ' + uses + ' of ' + N() + ' steps' : '') + '</div>' +
      '<button type="button" class="mini-btn" id="entFocus">Focus camera</button>';
    $('entClose').onclick = function () { select(null); };
    $('entFocus').onclick = function () { if (world) world.focusOn([id], true); };
  }

  function select(id) {
    S.selected = id && ENTS[id] ? id : null;
    if (world) world.setSelected(S.selected);
    renderEntity();
    if (S.selected) { var rs = D.querySelector('.right-scroll'); if (rs) rs.scrollTop = 0; if (appEl.classList.contains('right-collapsed')) setRight(true); }
  }

  /* =====================================================================
   * Inspector
   * ===================================================================== */
  function fmtBytes(n) {
    n = Number(n) || 0;
    var u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'], i = 0;
    while (Math.abs(n) >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : (Math.round(n * 10) / 10)) + ' ' + u[i];
  }
  function lastN(arr, n) { var s = Math.max(0, arr.length - n); return { rows: arr.slice(s), start: s }; }

  function renderInspector() {
    var body = $('tabBody');
    [].forEach.call(D.querySelectorAll('#tabs button'), function (b) { b.classList.toggle('is-on', b.getAttribute('data-tab') === S.tab); });
    if (!S.scn) { body.innerHTML = '<div class="empty">No scenario loaded.</div>'; return; }
    var applied = S.animating ? S.idx - 1 : S.idx;
    var st = stateAt(applied) || {};
    var base = applied >= 1 ? stateAt(applied - 1) : null;
    var h = '';
    try {
      if (S.tab === 'queues') h = tabQueues(st, base);
      else if (S.tab === 'l2p') h = tabL2P(st, base);
      else if (S.tab === 'nand') h = tabNand(st, base);
      else h = tabTelem(st, base);
    } catch (e) { warn('inspector render failed', e && e.message); h = '<div class="empty">State unavailable.</div>'; }
    if (S.animating) h = '<div class="empty" style="margin:-4px 0 6px">State before this step — updates when the packets land.</div>' + h;
    body.innerHTML = h;
  }

  function ringTable(q, bq, isCQ) {
    var h = '<table class="tbl"><colgroup><col style="width:38px"><col><col style="width:' + (isCQ ? '30px' : '0px') + '"><col style="width:58px"></colgroup><thead><tr><th>Slot</th><th>Entry</th>' + (isCQ ? '<th>P</th>' : '<th></th>') + '<th>Ptr</th></tr></thead><tbody>';
    var head = ((Number(q.head) || 0) % 8 + 8) % 8, tail = ((Number(q.tail) || 0) % 8 + 8) % 8;
    for (var i = 0; i < 8; i++) {
      var v = q.slots[i], bv = bq ? bq.slots[i] : null;
      var isNew = bq && JSON.stringify(v) !== JSON.stringify(bv);
      var ptr = (i === head ? '<span class="ptr h">H</span>' : '') + (i === tail ? '<span class="ptr t">T</span>' : '');
      var rcol = (WAPI && WAPI.resolveColor) || function (c, fb) { return c || fb; };
      var color = isCQ ? (v && v.phase === 0 ? '#FCD34D' : KIND.cqe) : rcol(v && v.color, KIND.sqe);
      h += '<tr class="' + (isNew ? 'is-new' : '') + '"><td>' + i + '</td>' +
        (v ? '<td title="' + esc(v.label) + '"><span class="sw-sq" style="background:' + esc(color) + '"></span>' + esc(v.label) + '</td>' : '<td class="e">—</td>') +
        (isCQ ? '<td>' + (v ? esc(v.phase) : '') + '</td>' : '<td></td>') + '<td>' + ptr + '</td></tr>';
    }
    return h + '</tbody></table>';
  }

  function tabQueues(st, base) {
    var h = '<div class="sec"><div class="sec-h"><span>I/O Submission Queue</span><span>head ' + esc(st.sq.head) + ' · tail ' + esc(st.sq.tail) + '</span></div>' + ringTable(st.sq, base && base.sq, false) + '</div>';
    h += '<div class="sec"><div class="sec-h"><span>I/O Completion Queue</span><span>head ' + esc(st.cq.head) + ' · tail ' + esc(st.cq.tail) + ' · phase ' + esc(st.cq.phase) + '</span></div>' + ringTable(st.cq, base && base.cq, true) + '</div>';
    var keys = Object.keys(st.db || {});
    h += '<div class="sec"><div class="sec-h"><span>Doorbell registers (BAR0)</span><span>' + keys.length + ' regs</span></div><div class="db-grid">';
    keys.forEach(function (k) {
      var isNew = base && base.db && String(base.db[k]) !== String(st.db[k]);
      h += '<div class="db-reg' + (isNew ? ' is-new' : '') + '"><div class="k">' + esc(k) + '</div><div class="v">' + esc(st.db[k]) + '</div></div>';
    });
    return h + '</div></div>';
  }

  function tabL2P(st, base) {
    var it = lastN(st.iotlb || [], 8), bl = base ? (base.iotlb || []).length : Infinity;
    var h = '<div class="sec"><div class="sec-h"><span>IOMMU · IOTLB lookups</span><span>' + (st.iotlb || []).length + ' total</span></div>';
    if (!it.rows.length) h += '<div class="empty">No IOVA translations yet.</div>';
    else {
      h += '<table class="tbl"><colgroup><col><col><col style="width:48px"></colgroup><thead><tr><th>IOVA</th><th>Host PA</th><th>IOTLB</th></tr></thead><tbody>';
      it.rows.forEach(function (r, i) {
        var isNew = it.start + i >= bl;
        h += '<tr class="' + (isNew ? 'is-new' : '') + '"><td title="' + esc(r.iova) + '">' + esc(r.iova) + '</td><td title="' + esc(r.pa) + '">' + esc(r.pa) + '</td><td><span class="hit ' + (r.hit ? 'y' : 'n') + '">' + (r.hit ? 'HIT' : 'MISS') + '</span></td></tr>';
      });
      h += '</tbody></table>';
    }
    h += '</div>';
    var lp = lastN(st.l2p || [], 8), bl2 = base ? (base.l2p || []).length : Infinity;
    h += '<div class="sec"><div class="sec-h"><span>FTL · L2P table (SSD DRAM)</span><span>' + (st.l2p || []).length + ' ops</span></div>';
    if (!lp.rows.length) h += '<div class="empty">No L2P lookups or updates yet.</div>';
    else {
      h += '<table class="tbl"><colgroup><col style="width:22%"><col><col style="width:28%"><col style="width:40px"></colgroup><thead><tr><th>LBA</th><th>PPA</th><th>Old PPA</th><th>Op</th></tr></thead><tbody>';
      lp.rows.forEach(function (r, i) {
        var isNew = lp.start + i >= bl2;
        h += '<tr class="' + (isNew ? 'is-new' : '') + '" title="' + esc(r.note || '') + '"><td>' + esc(r.lba) + '</td><td>' + esc(r.ppa) + '</td><td class="' + (r.old ? '' : 'e') + '">' + esc(r.old || '—') + '</td><td>' + (r.mode === 'read' ? '<span class="hit y">RD</span>' : '<span class="hit n" style="background:#E0E7FF;color:#3730A3">SET</span>') + '</td></tr>';
      });
      h += '</tbody></table>';
      var notes = lp.rows.filter(function (r) { return r.note; }).slice(-2);
      if (notes.length) h += '<div class="empty" style="font-style:normal">' + notes.map(function (r) { return esc(r.lba) + ': ' + rich(r.note); }).join('<br>') + '</div>';
    }
    return h + '</div>';
  }

  function tabNand(st, base) {
    var pc = (WAPI && WAPI.pageColor) || function () { return '#F8FAFC'; };
    var h = '<div class="sec"><div class="sec-h"><span>NAND array mirror</span><span>4 dies · 2 planes · 3 blocks · 8 WL</span></div><div class="heat">';
    var cnt = { erased: 0, valid: 0, invalid: 0, prog: 0, read: 0, gc: 0 };
    (st.nand || []).forEach(function (die, d) {
      var planes = ['', ''];
      die.forEach(function (blk, b) {
        var g = '';
        blk.forEach(function (pg, p) {
          cnt[pg.st] = (cnt[pg.st] || 0) + 1;
          var bp = base && base.nand ? base.nand[d][b][p] : null;
          var changed = bp && (bp.st !== pg.st || bp.tag !== pg.tag);
          g += '<div class="pg' + (pg.st === 'prog' || pg.st === 'read' ? ' pulse' : '') + '" style="--c:' + pc(pg) + (changed ? ';outline:1.5px solid #1E293B;outline-offset:-1px' : '') + '" title="Die ' + d + ' · Plane ' + (b % 2) + ' · Block ' + b + ' · Page ' + p + ' (WL' + p + ') — ' + esc(pg.st) + (pg.tag ? ' · ' + esc(pg.tag) : '') + '"></div>';
        });
        planes[b % 2] += '<div class="blk-row"><span class="blk-id">B' + b + '</span><div class="die-g">' + g + '</div></div>';
      });
      h += '<div class="die"><div class="die-h"><span>Die ' + d + ' · LUN' + d + '</span><span>CH' + d + '</span></div><div class="die-pl">' +
        planes.map(function (pl, i) { return '<div class="pl"><div class="pl-h">Plane ' + i + '</div>' + pl + '</div>'; }).join('') + '</div></div>';
    });
    h += '</div><div class="pg-note">Each row = one erase block · cells = pages WL0 → WL7 (programmed bottom-up) · block address LSB selects the plane</div><div class="pg-legend">' +
      [['erased', '#F8FAFC'], ['valid / host', '#10B981'], ['ruh0', '#2563EB'], ['ruh1', '#7C3AED'], ['ruh2', '#0D9488'], ['invalid', '#C9AFAF'], ['prog', '#F59E0B'], ['read', '#14B8A6'], ['gc', '#F97316']]
        .map(function (x) { return '<span style="--c:' + x[1] + '"><i></i>' + x[0] + '</span>'; }).join('') + '</div></div>';
    var c = st.counters || {}, bc = base ? base.counters || {} : null;
    function ch(k) { return bc && bc[k] !== c[k]; }
    var waf = c.hostWriteB > 0 ? (c.nandWriteB / c.hostWriteB) : null;
    var bwaf = bc && bc.hostWriteB > 0 ? (bc.nandWriteB / bc.hostWriteB) : null;
    h += '<div class="sec"><div class="sec-h"><span>Write amplification</span><span>WAF = NAND bytes / host bytes</span></div><div class="stats">' +
      '<div class="stat big' + (bc && waf !== bwaf ? ' is-new' : '') + '"><div class="k">WAF</div><div class="v">' + (waf == null ? '—' : waf.toFixed(2)) + '</div></div>' +
      '<div class="stat' + (ch('hostWriteB') ? ' is-new' : '') + '"><div class="k">Host writes</div><div class="v">' + fmtBytes(c.hostWriteB) + '</div></div>' +
      '<div class="stat' + (ch('nandWriteB') ? ' is-new' : '') + '"><div class="k">NAND writes</div><div class="v">' + fmtBytes(c.nandWriteB) + '</div></div>' +
      '<div class="stat' + (ch('hostReadB') ? ' is-new' : '') + '"><div class="k">Host reads</div><div class="v">' + fmtBytes(c.hostReadB) + '</div></div>' +
      '<div class="stat' + (ch('freeBlocks') ? ' is-new' : '') + '"><div class="k">Free blocks</div><div class="v">' + esc(c.freeBlocks) + '</div></div>' +
      '<div class="stat' + (ch('gcRelocated') ? ' is-new' : '') + '"><div class="k">GC relocated</div><div class="v">' + fmtBytes(c.gcRelocated) + '</div></div>' +
      '</div><div class="empty" style="font-style:normal;margin-top:6px">Pages: ' + ['valid', 'invalid', 'erased', 'prog', 'read', 'gc'].map(function (k) { return k + ' ' + (cnt[k] || 0); }).join(' · ') + '</div></div>';
    var rk = Object.keys(st.ruh || {});
    h += '<div class="sec"><div class="sec-h"><span>FDP · Reclaim Unit Handles</span><span>' + rk.length + ' active</span></div>';
    if (!rk.length) h += '<div class="empty">No FDP placement in this scenario.</div>';
    else {
      h += '<table class="tbl"><thead><tr><th>RUH</th><th>Reclaim Unit</th><th>Write ptr</th></tr></thead><tbody>';
      var tcol = (WAPI && WAPI.tagColor) || function (k2) { return (WAPI && WAPI.TAG_COLORS && WAPI.TAG_COLORS[k2]) || '#64748B'; };
      rk.forEach(function (k) {
        var isNew = base && JSON.stringify((base.ruh || {})[k]) !== JSON.stringify(st.ruh[k]);
        h += '<tr class="' + (isNew ? 'is-new' : '') + '"><td><span class="sw-sq" style="background:' + esc(tcol(k) || '#64748B') + '"></span>' + esc(k) + '</td><td>' + esc(st.ruh[k].ru) + '</td><td>' + esc(st.ruh[k].ptr) + '</td></tr>';
      });
      h += '</tbody></table>';
    }
    return h + '</div>';
  }

  function tabTelem(st, base) {
    var c = st.counters || {}, bc = base ? base.counters || {} : null;
    function ch(k) { return bc && bc[k] !== c[k]; }
    var h = '<div class="sec"><div class="sec-h"><span>OCP SMART / Health Ext · Log C0h</span><span>bytes</span></div><div class="stats" style="grid-template-columns:1fr 1fr">' +
      '<div class="stat' + (ch('c0hMediaWritten') ? ' is-new' : '') + '"><div class="k">Physical Media Units Written</div><div class="v">' + fmtBytes(c.c0hMediaWritten) + '</div></div>' +
      '<div class="stat' + (ch('c0hMediaRead') ? ' is-new' : '') + '"><div class="k">Physical Media Units Read</div><div class="v">' + fmtBytes(c.c0hMediaRead) + '</div></div>';
    var known = { hostWriteB: 1, nandWriteB: 1, hostReadB: 1, c0hMediaWritten: 1, c0hMediaRead: 1, freeBlocks: 1, gcRelocated: 1 };
    Object.keys(c).forEach(function (k) {
      if (known[k]) return;
      h += '<div class="stat' + (ch(k) ? ' is-new' : '') + '"><div class="k">' + esc(k) + '</div><div class="v">' + esc(c[k]) + '</div></div>';
    });
    h += '</div></div>';
    var lat = st.latency || [0, 0, 0, 0], bl = base ? base.latency : null;
    var mx = Math.max.apply(null, lat.concat([1]));
    h += '<div class="sec"><div class="sec-h"><span>Latency Monitor · Log C3h</span><span>active bucket counts</span></div><div class="bars">';
    lat.forEach(function (v, i) {
      var isNew = bl && bl[i] !== v;
      h += '<div class="bcol' + (isNew ? ' is-new' : '') + '"><span class="bv">' + esc(v) + '</span><span class="bb" style="height:' + Math.max(2, v / mx * 72) + 'px"></span></div>';
    });
    h += '</div><div class="blabels"><span>B0 &lt;Thr A</span><span>B1 A–B</span><span>B2 B–C</span><span>B3 ≥C</span></div></div>';
    var plp = Number(st.plp); if (!isFinite(plp)) plp = 100;
    var pcol = plp > 60 ? '#22C55E' : plp > 30 ? '#F59E0B' : '#EF4444';
    var pw = String(st.power || 'on');
    h += '<div class="sec"><div class="sec-h"><span>Power &amp; PLP</span><span><span class="pw ' + esc(pw) + '">' + esc(pw.toUpperCase()) + '</span></span></div>' +
      '<div class="plpbar"><i style="width:' + clamp(plp, 0, 100) + '%;background:' + pcol + '"></i></div>' +
      '<div class="empty" style="font-style:normal;margin-top:4px">Hold-up capacitor energy: <b style="color:#1E293B">' + Math.round(plp) + '%</b></div></div>';
    var notes = st.notes || [], bn = base ? (base.notes || []).length : Infinity;
    h += '<div class="sec"><div class="sec-h"><span>Notes &amp; events</span><span>' + notes.length + '</span></div>';
    h += notes.length ? '<div class="notes">' + notes.map(function (n, i) { return '<span class="note"' + (i >= bn ? ' style="background:#FEF9C3;border-color:#FACC15;color:#854D0E"' : '') + '>' + rich(n) + '</span>'; }).join('') + '</div>' : '<div class="empty">No events yet.</div>';
    return h + '</div>';
  }

  /* =====================================================================
   * Playback state machine
   * ===================================================================== */
  function clearTimer() { if (S.timer) { clearTimeout(S.timer); S.timer = null; } }
  function setPlaying(b) { S.playing = !!b; appEl.classList.toggle('is-playing', S.playing); $('bPlay').setAttribute('aria-label', S.playing ? 'Pause' : 'Play'); }

  function renderAll() {
    renderBanner(); renderStepCard(); renderTicks(); renderInspector(); renderOutcome(); renderEntity();
    $('bPrev').disabled = !S.scn || S.idx <= 0;
    $('bNext').disabled = !S.scn || S.idx >= N();
    syncUrl();
  }

  function focusStep(st, animate) {
    if (!world || !S.follow) return;
    var ids = (st && (st.focus && st.focus.length ? st.focus : st.actors)) || [];
    if (ids.length) world.focusOn(ids, animate); else world.fitAll(animate);
  }

  // Jump: state(k) applied immediately; packets of step k replayed visually.
  function jump(k, opt) {
    opt = opt || {};
    if (!S.scn) return;
    clearTimer();
    k = clamp(k | 0, 0, N());
    S.idx = k; S.animating = false;
    var st = stepAt(k);
    if (world) {
      world.clearPackets();
      if (!st) {
        world.applyState(stateAt(0), { instant: true });
        world.setActors([]);
        if (S.follow || opt.initial) world.fitAll(!opt.initial);
      } else {
        world.setActors(st.actors || []);
        if (!S.follow && opt.initial) world.fitAll(false);
        focusStep(st, !opt.initial);
        if (opt.freezeT != null) {
          S.animating = true;
          world.applyState(stateAt(k - 1), { instant: true });
          world.playStep(st, { duration: durOf(st), freezeT: opt.freezeT });
        } else {
          world.applyState(stateAt(k), { instant: !!opt.initial });
          world.playStep(st, { duration: durOf(st) });
        }
      }
    }
    renderAll();
    if (opt.freezeT != null && world) progressFrameOnce(opt.freezeT);
  }
  function progressFrameOnce(t) { var te = tickEls[S.idx - 1]; if (te) te.querySelector('.fill').style.width = (t * 100) + '%'; }

  // Advance: animate step k from state(k-1), apply state(k) when packets land.
  function advance(k) {
    if (!S.scn) return;
    clearTimer();
    if (k < 1 || k > N()) return;
    var st = stepAt(k);
    S.idx = k; S.animating = true;
    if (world) {
      world.applyState(stateAt(k - 1));
      world.setActors(st.actors || []);
      focusStep(st, true);
    }
    renderAll();
    var done = function () {
      if (S.idx !== k) return;
      S.animating = false;
      if (world) world.applyState(stateAt(k));
      renderTicks(); renderInspector(); renderOutcome();
      if (k >= N()) { setPlaying(false); return; }
      if (S.playing) S.timer = setTimeout(function () { if (S.playing && S.idx === k) advance(k + 1); }, 650 / S.speed);
    };
    if (world) world.playStep(st, { duration: durOf(st), onDone: done });
    else S.timer = setTimeout(done, durOf(st));
  }

  function play() {
    if (!S.scn || !N()) return;
    if (S.playing) { pause(); return; }
    setPlaying(true);
    if (S.animating) return; // continues on completion
    if (S.idx >= N()) { jump(0); advance(1); return; }
    advance(S.idx + 1);
  }
  function pause() { setPlaying(false); clearTimer(); }
  function finishCurrent() { if (S.animating && world) world.finishStep(); S.animating = false; }
  function next() { if (!S.scn) return; pause(); finishCurrent(); if (S.idx < N()) advance(S.idx + 1); }
  function prev() { if (!S.scn) return; pause(); if (S.idx > 0) jump(S.idx - 1); }
  function restart() { if (!S.scn) return; pause(); jump(0); }

  function load(id, step, opt) {
    opt = opt || {};
    var s = SCN.filter(function (x) { return x.id === id; })[0] || SCN[0];
    if (!s) return;
    pause();
    var changed = !S.scn || S.scn.id !== s.id;
    S.scn = s;
    markActiveCard();
    buildTicks();
    if (W.SuiteKit) W.SuiteKit.mountContinue($('sk-continue-slot'), 'iopath', S.scn.id);
    if (changed && !opt.initial) select(null);
    jump(step || 0, { initial: !!opt.initial, freezeT: opt.freezeT });
  }

  /* ---------- URL ---------- */
  var urlTimer = null;
  function syncUrl() {
    if (!S.scn || !W.history || !W.history.replaceState) return;
    clearTimeout(urlTimer);
    urlTimer = setTimeout(function () {
      try {
        var u = new URL(W.location.href);
        u.searchParams.set('s', S.scn.id);
        u.searchParams.set('step', String(S.idx));
        u.searchParams.delete('t');
        W.history.replaceState(null, '', u.toString());
      } catch (e) { /* file:// on some browsers may refuse; ignore */ }
    }, 120);
  }

  /* =====================================================================
   * Controls, toggles, keyboard
   * ===================================================================== */
  function setToggle(id, on) { var b = $(id); if (b) b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  function setFollow(on) { S.follow = !!on; setToggle('tgFollow', S.follow); if (S.follow) focusStep(stepAt(S.idx), true); }
  function setIsolate(on) { S.isolate = !!on; setToggle('tgIsolate', S.isolate); if (world) world.setIsolate(S.isolate); }
  function setLabels(on) { S.labels = !!on; setToggle('tgLabels', S.labels); if (world) world.setLabels(S.labels); }
  function setLeft(open) { appEl.classList.toggle('left-collapsed', !open); }
  function setRight(open) { appEl.classList.toggle('right-collapsed', !open); }

  function bind() {
    $('bPlay').onclick = play;
    $('bNext').onclick = next;
    $('bPrev').onclick = prev;
    $('bRestart').onclick = restart;
    $('zIn').onclick = function () { world && world.zoomBy(1.35); };
    $('zOut').onclick = function () { world && world.zoomBy(1 / 1.35); };
    $('zFit').onclick = function () { world && world.fitAll(true); };
    $('zReset').onclick = function () { world && world.resetView(true); };
    $('tgFollow').onclick = function () { setFollow(!S.follow); };
    $('tgIsolate').onclick = function () { setIsolate(!S.isolate); };
    $('tgLabels').onclick = function () { setLabels(!S.labels); };
    $('tgFollow').setAttribute('data-short', 'Follow');
    $('tgIsolate').setAttribute('data-short', 'Iso');
    $('tgLabels').setAttribute('data-short', 'Lbl');
    $('leftToggle').onclick = function () { setLeft(appEl.classList.contains('left-collapsed')); };
    $('rightToggle').onclick = function () { setRight(appEl.classList.contains('right-collapsed')); };
    [].forEach.call(D.querySelectorAll('#speedSeg button'), function (b) {
      b.onclick = function () {
        S.speed = Number(b.getAttribute('data-speed')) || 1;
        [].forEach.call(D.querySelectorAll('#speedSeg button'), function (x) { x.classList.toggle('is-on', x === b); });
      };
    });
    $('tabs').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-tab]'); if (!b) return;
      S.tab = b.getAttribute('data-tab'); renderInspector();
    });
    $('stepCard').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-ent]'); if (!b) return;
      select(b.getAttribute('data-ent'));
      if (world) world.focusOn([b.getAttribute('data-ent')], true);
    });
    bindTimeline();
    D.addEventListener('keydown', function (ev) {
      var t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      var k = ev.key;
      if (k === ' ' || k === 'Spacebar') { ev.preventDefault(); play(); }
      else if (k === 'ArrowRight') { ev.preventDefault(); next(); }
      else if (k === 'ArrowLeft') { ev.preventDefault(); prev(); }
      else if (k === '+' || k === '=') { world && world.zoomBy(1.35); }
      else if (k === '-' || k === '_') { world && world.zoomBy(1 / 1.35); }
      else if (k === 'f' || k === 'F') { world && world.fitAll(true); }
      else if (k === 'i' || k === 'I') { setIsolate(!S.isolate); }
      else if (k === 'l' || k === 'L') { setLabels(!S.labels); }
      else if (k === 'a' || k === 'A') { setFollow(!S.follow); }
      else if (k === 'Escape') { select(null); }
    });
    // auto-collapse right panel into a sheet on small screens
    if (W.matchMedia && W.matchMedia('(max-width: 900px)').matches) setRight(false);
  }

  function placeholder(html) {
    var p = $('placeholder');
    p.innerHTML = '<div class="ph-card">' + html + '</div>';
    p.hidden = false;
  }

  /* =====================================================================
   * Init
   * ===================================================================== */
  function init() {
    buildLegend();
    buildList();
    bind();
    if (W.SuiteKit) {
      W.SuiteKit.mountHeaderTools(D.querySelector('.topbar .toggles'));
      W.SuiteKit.mountPrimer($('sk-primer-slot'), 'iopath-sim', { defaultCollapsed: true });
    }
    try {
      world = WAPI ? WAPI.create({ host: $('viewport'), labels: $('labels'), onSelect: function (id) { select(id); } }) : null;
    } catch (e) { warn('world create failed', e && e.message); world = null; }
    if (world) {
      world.setPadding({ l: 24, r: 70, t: 64, b: 24 });
      world.onFrame(progressFrame);
    } else {
      placeholder('<h2>3D view unavailable</h2><p>WebGL or the Three.js vendor scripts could not be initialised. The step cards, timeline and live state inspector still work.</p>');
    }

    var q = {};
    try { new URL(W.location.href).searchParams.forEach(function (v, k) { q[k] = v; }); } catch (e) { /* ignore */ }
    if (q.follow === '0') setFollow(false); else setToggle('tgFollow', true);
    if (q.iso === '1') setIsolate(true);
    if (q.labels === '0') setLabels(false); else setToggle('tgLabels', true);
    if (q.tab && /^(queues|l2p|nand|telem)$/.test(q.tab)) S.tab = q.tab;
    if (q.left === '0') setLeft(false);
    if (q.right === '0') setRight(false);
    if (q.sel && ENTS[q.sel]) S.selected = q.sel;
    if (q.speed && [0.5, 1, 2].indexOf(Number(q.speed)) >= 0) {
      S.speed = Number(q.speed);
      [].forEach.call(D.querySelectorAll('#speedSeg button'), function (x) { x.classList.toggle('is-on', Number(x.getAttribute('data-speed')) === S.speed); });
    }

    if (!SCN.length) {
      placeholder('<h2>No scenarios loaded yet</h2><p>IOPath could not find any journeys in <code>js/scenarios.js</code> (<code>window.IOPATH_SCENARIOS</code>).</p><p>The 3D world behind this card is fully explorable — hover or click any part to read what it does.</p>');
      $('placeholder').addEventListener('click', function () { $('placeholder').hidden = true; });
      if (world) world.fitAll(false);
      renderAll();
      return;
    }
    var freeze = q.t != null && q.t !== '' && isFinite(Number(q.t)) ? clamp(Number(q.t), 0, 1) : null;
    var step = q.step != null ? parseInt(q.step, 10) : 0;
    load(q.s || q.scenario, isFinite(step) ? step : 0, { initial: true, freezeT: step > 0 ? freeze : null });
    if (S.selected) select(S.selected);
    if (q.zoom && world && isFinite(Number(q.zoom)) && Number(q.zoom) > 0) { setTimeout(function () { world.zoomBy(clamp(Number(q.zoom), 0.25, 6)); }, 60); }
    if (q.autoplay === '1') play();
  }

  W.IOPathApp = {
    state: S,
    load: function (id, step) { load(id, step || 0); },
    goto: function (k) { jump(k); },
    play: play, pause: pause, next: next, prev: prev, restart: restart,
    select: select,
    get world() { return world; }
  };

  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', init); else init();
})();
