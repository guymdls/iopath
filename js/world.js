/* IOPath — 3D world engine (ENGINE owner)
 * Exposes:
 *   window.IOPathState  = { initialState(), applyOp(state, op), computeState(scenario, stepIndex), NAND }
 *   window.IOPathWorld  = { create(opts) → World | null, computeState, initialState, applyOp, KIND_COLORS, TAG_COLORS, NAND_COLORS }
 * The reducer part has no THREE dependency (safe to load in Node for tests).
 */
(function () {
  'use strict';
  var root = typeof window !== 'undefined' ? window : globalThis;

  function warn() {
    try { if (root.console && console.warn) console.warn.apply(console, ['[IOPath]'].concat([].slice.call(arguments))); } catch (e) { /* ignore */ }
  }

  /* =====================================================================
   * 1. Deterministic state reducer
   * ===================================================================== */
  var DIES = 4, BLOCKS = 6, PAGES = 8, SLOTS = 8, CELLS = 8;

  function nulls(n) { var a = []; for (var i = 0; i < n; i++) a.push(null); return a; }

  function initialState() {
    var nand = [];
    for (var d = 0; d < DIES; d++) {
      var die = [];
      for (var b = 0; b < BLOCKS; b++) {
        var blk = [];
        for (var p = 0; p < PAGES; p++) blk.push({ st: 'erased', tag: null });
        die.push(blk);
      }
      nand.push(die);
    }
    return {
      sq: { slots: nulls(SLOTS), head: 0, tail: 0 },
      cq: { slots: nulls(SLOTS), head: 0, tail: 0, phase: 1 },
      db: { SQ1TDBL: 0, CQ1HDBL: 0 },
      wbuf: nulls(CELLS),
      l2p: [],
      iotlb: [],
      nand: nand,
      ruh: {},
      counters: { hostWriteB: 0, nandWriteB: 0, hostReadB: 0, c0hMediaWritten: 0, c0hMediaRead: 0, freeBlocks: 24, gcRelocated: 0 },
      latency: [0, 0, 0, 0],
      power: 'on',
      plp: 100,
      notes: []
    };
  }

  function isIdx(v, n) { return typeof v === 'number' && isFinite(v) && v >= 0 && v < n && Math.floor(v) === v; }
  function toNum(v, dflt) { var n = Number(v); return isFinite(n) ? n : dflt; }
  function str(v) { return v == null ? '' : String(v); }

  function applyOp(s, op) {
    if (!op || typeof op !== 'object') return s;
    var t = op.op || op.type;
    try {
      switch (t) {
        case 'sq.put':
          if (isIdx(op.slot, SLOTS)) s.sq.slots[op.slot] = { label: str(op.label), color: op.color || null };
          else warn('sq.put: bad slot', op.slot);
          break;
        case 'sq.clear':
          if (op.slot === 'all' || op.all) s.sq.slots = nulls(SLOTS);
          else if (isIdx(op.slot, SLOTS)) s.sq.slots[op.slot] = null;
          else warn('sq.clear: bad slot', op.slot);
          break;
        case 'sq.tail': s.sq.tail = toNum(op.value, s.sq.tail); break;
        case 'sq.head': s.sq.head = toNum(op.value, s.sq.head); break;
        case 'cq.put':
          if (isIdx(op.slot, SLOTS)) s.cq.slots[op.slot] = { label: str(op.label), phase: op.phase == null ? s.cq.phase : toNum(op.phase, 1) };
          else warn('cq.put: bad slot', op.slot);
          break;
        case 'cq.clear':
          if (op.slot === 'all' || op.all) s.cq.slots = nulls(SLOTS);
          else if (isIdx(op.slot, SLOTS)) s.cq.slots[op.slot] = null;
          else warn('cq.clear: bad slot', op.slot);
          break;
        case 'cq.tail': s.cq.tail = toNum(op.value, s.cq.tail); break;
        case 'cq.head': s.cq.head = toNum(op.value, s.cq.head); break;
        case 'cq.phase': s.cq.phase = toNum(op.value, s.cq.phase); break;
        case 'db':
          if (op.reg != null) s.db[String(op.reg)] = op.value; else warn('db: missing reg');
          break;
        case 'wbuf.put': {
          var wi = op.idx !== undefined ? op.idx : op.slot;
          if (isIdx(wi, CELLS)) s.wbuf[wi] = { label: str(op.label), tag: op.tag || 'host' };
          else warn('wbuf.put: bad idx', wi);
          break;
        }
        case 'wbuf.clear': {
          var wc = op.idx !== undefined ? op.idx : op.slot;
          if (wc === 'all' || op.all || (wc === undefined && op.from === undefined)) s.wbuf = nulls(CELLS);
          else if (Array.isArray(wc)) wc.forEach(function ( idx2 ) { if (isIdx(idx2, CELLS)) s.wbuf[idx2] = null; });
          else if (op.from !== undefined && op.to !== undefined) {
            var wf = Math.max(0, Math.floor(toNum(op.from, 0))), wt = Math.min(CELLS - 1, Math.floor(toNum(op.to, CELLS - 1)));
            for (var wk = wf; wk <= wt; wk++) s.wbuf[wk] = null;
          } else if (isIdx(wc, CELLS)) s.wbuf[wc] = null;
          else warn('wbuf.clear: bad idx', wc);
          break;
        }
        case 'l2p':
        case 'l2p.set':
          s.l2p.push({ lba: str(op.lba), ppa: str(op.ppa), old: op.old == null ? null : str(op.old), note: str(op.note), mode: op.mode === 'read' ? 'read' : 'set' });
          break;
        case 'l2p.read':
          s.l2p.push({ lba: str(op.lba), ppa: str(op.ppa), old: null, note: str(op.note), mode: 'read' });
          break;
        case 'iotlb':
          s.iotlb.push({ iova: str(op.iova), pa: str(op.pa), hit: !!op.hit });
          break;
        case 'nand.set':
          if (isIdx(op.die, DIES) && isIdx(op.block, BLOCKS) && isIdx(op.page, PAGES)) {
            var cur = s.nand[op.die][op.block][op.page];
            var st = op.st || 'valid';
            s.nand[op.die][op.block][op.page] = { st: st, tag: op.tag !== undefined ? op.tag : (st === 'erased' ? null : cur.tag) };
          } else warn('nand.set: bad address', op.die, op.block, op.page);
          break;
        case 'nand.fill':
          if (isIdx(op.die, DIES) && isIdx(op.block, BLOCKS)) {
            var f0 = Math.floor(toNum(op.from, 0)), t0 = Math.floor(toNum(op.to, PAGES - 1));
            var from = Math.max(0, Math.min(f0, t0)), to = Math.min(PAGES - 1, Math.max(f0, t0));
            for (var p = from; p <= to; p++) {
              var c2 = s.nand[op.die][op.block][p], st2 = op.st || 'valid';
              s.nand[op.die][op.block][p] = { st: st2, tag: op.tag !== undefined ? op.tag : (st2 === 'erased' ? null : c2.tag) };
            }
          } else warn('nand.fill: bad address', op.die, op.block);
          break;
        case 'nand.erase':
          if (isIdx(op.die, DIES) && isIdx(op.block, BLOCKS)) {
            for (var q = 0; q < PAGES; q++) s.nand[op.die][op.block][q] = { st: 'erased', tag: null };
          } else warn('nand.erase: bad address', op.die, op.block);
          break;
        case 'ruh.set':
          if (op.ruh != null) s.ruh[String(op.ruh)] = { ru: str(op.ru), ptr: str(op.ptr) };
          break;
        case 'count':
          if (op.key == null) { warn('count: missing key'); break; }
          if (op.set !== undefined) s.counters[op.key] = toNum(op.set, 0);
          else if (op.value !== undefined && op.add === undefined) s.counters[op.key] = toNum(op.value, 0);
          else s.counters[op.key] = toNum(s.counters[op.key], 0) + toNum(op.add, 0);
          break;
        case 'latency':
          if (isIdx(op.bucket, 4)) s.latency[op.bucket] += (op.add != null ? toNum(op.add, 1) : 1);
          else warn('latency: bad bucket', op.bucket);
          break;
        case 'power': s.power = str(op.value) || 'on'; break;
        case 'plp': s.plp = Math.max(0, Math.min(100, toNum(op.value, s.plp))); break;
        case 'note': s.notes.push(str(op.text)); break;
        default: warn('unknown op', t);
      }
    } catch (e) { warn('op failed', t, e && e.message); }
    return s;
  }

  function computeState(scn, stepIndex) {
    var s = initialState();
    if (!scn) return s;
    var init = Array.isArray(scn.init) ? scn.init : [];
    for (var i = 0; i < init.length; i++) applyOp(s, init[i]);
    var steps = Array.isArray(scn.steps) ? scn.steps : [];
    var last = Math.min(typeof stepIndex === 'number' ? stepIndex : -1, steps.length - 1);
    for (var k = 0; k <= last; k++) {
      var ops = steps[k] && Array.isArray(steps[k].ops) ? steps[k].ops : [];
      for (var j = 0; j < ops.length; j++) applyOp(s, ops[j]);
    }
    return s;
  }

  root.IOPathState = { initialState: initialState, applyOp: applyOp, computeState: computeState, NAND: { dies: DIES, blocks: BLOCKS, pages: PAGES } };

  /* =====================================================================
   * 2. Palette
   * ===================================================================== */
  var INK = '#1E293B', ACCENT = '#4F46E5', BG = '#F4F6F9';
  var KIND_COLORS = {
    sqe: '#2563EB', doorbell: '#7C3AED', tlp: '#64748B', data_w: '#10B981', data_r: '#14B8A6', cqe: '#F59E0B',
    irq: '#DC2626', map: '#EAB308', gc: '#F97316', log: '#06B6D4', power: '#EF4444', mgmt: '#84CC16', nand: '#4F46E5'
  };
  var TAG_COLORS = { ruh0: '#2563EB', ruh1: '#7C3AED', ruh2: '#0D9488', ruh3: '#D97706', host: '#10B981', gc: '#F97316' };
  var NAND_COLORS = { erased: '#F8FAFC', valid: '#10B981', invalid: '#C9AFAF', prog: '#F59E0B', read: '#14B8A6', gc: '#F97316' };
  var HOST_ZONES = { A: 1, B: 1, C: 1, D: 1 };
  var LANDMARK_IDS = { app: 1, drv: 1, cpu: 1, dram_sq: 1, dram_cq: 1, iommu: 1, pcie: 1, gpu: 1, hbm: 1, ssd_bar: 1, ssd_fw: 1, ssd_ftl: 1, ssd_wbuf: 1, ssd_plp: 1, nand: 1, bmc: 1 };

  function tagColor(tag) {
    if (tag == null || tag === '') return null;
    var raw = String(tag).trim();
    if (!raw) return null;
    if (TAG_COLORS[raw]) return TAG_COLORS[raw];
    var norm = raw.toLowerCase().replace(/[\s_-]+/g, '');
    if (TAG_COLORS[norm]) return TAG_COLORS[norm];
    if (/^\d+$/.test(norm) && TAG_COLORS['ruh' + norm]) return TAG_COLORS['ruh' + norm];
    if (/^#[0-9a-fA-F]{3,8}$/.test(raw)) return raw;
    return NAND_COLORS.valid;
  }

  function resolveColor(c, fallback) {
    if (!c || typeof c !== 'string') return fallback;
    var s = c.trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
    if (KIND_COLORS[s]) return KIND_COLORS[s];
    var tc = tagColor(s);
    if (tc && (TAG_COLORS[s] || TAG_COLORS[s.toLowerCase()])) return tc;
    if (NAND_COLORS[s]) return NAND_COLORS[s];
    return fallback;
  }

  function pageColor(pg) {
    if (!pg) return NAND_COLORS.erased;
    if (pg.st === 'valid') return tagColor(pg.tag) || NAND_COLORS.valid;
    return NAND_COLORS[pg.st] || (pg.tag ? tagColor(pg.tag) : NAND_COLORS.erased);
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function now() { return (root.performance && performance.now) ? performance.now() : Date.now(); }

  /* =====================================================================
   * 3. World
   * ===================================================================== */
  function World(opts) {
    var THREE = root.THREE;
    var self = this;
    var ENTS = root.IOPATH_ENTITIES || {};
    var ZONES = root.IOPATH_ZONES || [];
    var host = opts.host, labelHost = opts.labels;
    this.opts = opts;

    var renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(root.devicePixelRatio || 1, 2));
    renderer.setClearColor(BG, 1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    if ('outputEncoding' in renderer && THREE.sRGBEncoding) { /* keep linear for flat pastel look */ }
    host.insertBefore(renderer.domElement, host.firstChild);
    renderer.domElement.className = 'gl';

    var scene = new THREE.Scene();
    var FR = 50;
    var camera = new THREE.OrthographicCamera(-FR, FR, FR, -FR, 0.1, 2000);
    var EL = Math.atan(1 / Math.sqrt(2)), AZ = Math.PI / 4;
    var ISO_DIR = new THREE.Vector3(Math.sin(AZ) * Math.cos(EL), Math.sin(EL), Math.cos(AZ) * Math.cos(EL)).normalize();
    var DIST = 260;
    camera.position.copy(ISO_DIR).multiplyScalar(DIST);
    camera.lookAt(0, 0, 0);

    var controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = true;
    controls.minZoom = 0.5;
    controls.maxZoom = 14;
    controls.rotateSpeed = 0.45;
    controls.zoomSpeed = 1.1;
    var DEG = Math.PI / 180;
    controls.minAzimuthAngle = AZ - 25 * DEG;
    controls.maxAzimuthAngle = AZ + 25 * DEG;
    var POLAR = Math.PI / 2 - EL;
    controls.minPolarAngle = POLAR - 8 * DEG;
    controls.maxPolarAngle = POLAR + 8 * DEG;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.target.set(0, 0, 0);
    controls.update();

    /* Lights */
    scene.add(new THREE.HemisphereLight(0xffffff, 0xd9e0ea, 0.62));
    scene.add(new THREE.AmbientLight(0xffffff, 0.18));
    var sun = new THREE.DirectionalLight(0xffffff, 0.62);
    sun.position.set(28, 90, 52);
    sun.target.position.set(0, 0, 0);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    var sc = sun.shadow.camera; sc.left = -95; sc.right = 95; sc.top = 70; sc.bottom = -70; sc.near = 1; sc.far = 300;
    sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.03; sun.shadow.radius = 3;
    scene.add(sun); scene.add(sun.target);

    var shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.07 }));
    shadowCatcher.rotation.x = -Math.PI / 2; shadowCatcher.position.y = -0.31; shadowCatcher.receiveShadow = true;
    scene.add(shadowCatcher);

    /* ---------- material helpers ---------- */
    function col(c) { return new THREE.Color(c); }
    function lighten(c, f) { var a = col(c); return a.lerp(col('#ffffff'), f); }
    function darken(c, f) { var a = col(c); return a.lerp(col('#0F172A'), f); }

    var recs = {}, pickables = [], minorTags = [], tmpV = new THREE.Vector3();

    function newRec(id, def) {
      var rec = {
        id: id, def: def, mats: [], hlMats: [], edgeMats: [], pick: [],
        hl: 0, hlT: 0, dim: 1, dimT: 1, appliedDim: -1, flash: 0, sel: 0, selT: 0
      };
      rec.group = new THREE.Group();
      rec.group.position.set(def.pos[0], def.pos[1], def.pos[2]);
      rec.body = new THREE.Group();
      rec.group.add(rec.body);
      rec.edgeMat = new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.62 });
      rec.edgeMat.userData.base = 0.62;
      rec.edgeMats.push(rec.edgeMat);
      rec.edgeMatSoft = new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.3 });
      rec.edgeMatSoft.userData.base = 0.3;
      rec.edgeMats.push(rec.edgeMatSoft);
      return rec;
    }

    function mat(rec, color, o) {
      o = o || {};
      var m;
      if (o.glossy) m = new THREE.MeshPhongMaterial({ color: col(color), shininess: 90, specular: col('#ffffff') });
      else m = new THREE.MeshLambertMaterial({ color: col(color) });
      m.userData.base = o.opacity != null ? o.opacity : 1;
      if (m.userData.base < 1) { m.transparent = true; m.opacity = m.userData.base; }
      if (rec) { rec.mats.push(m); if (o.hl !== false) rec.hlMats.push(m); }
      return m;
    }

    function addEdges(rec, mesh, soft) {
      var e = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 25), soft ? rec.edgeMatSoft : rec.edgeMat);
      e.raycast = function () { };
      mesh.add(e);
      return e;
    }

    // Box with bottom at y (local), centered at x,z
    function box(rec, parent, w, h, d, x, y, z, color, o) {
      o = o || {};
      var m = o.material || mat(rec, color, o);
      var mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y + h / 2, z);
      if (o.rotY) mesh.rotation.y = o.rotY;
      mesh.castShadow = o.shadow !== false;
      mesh.receiveShadow = true;
      if (o.edges !== false) addEdges(rec, mesh, o.softEdges);
      if (o.pick !== false && rec) { mesh.userData.eid = rec.id; rec.pick.push(mesh); pickables.push(mesh); }
      parent.add(mesh);
      return mesh;
    }

    function cyl(rec, parent, r, h, x, y, z, color, o) {
      o = o || {};
      var m = o.material || mat(rec, color, o);
      var mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, o.seg || 28), m);
      mesh.position.set(x, y + h / 2, z);
      mesh.castShadow = true; mesh.receiveShadow = true;
      if (o.edges !== false) addEdges(rec, mesh, o.softEdges);
      if (o.pick !== false && rec) { mesh.userData.eid = rec.id; rec.pick.push(mesh); pickables.push(mesh); }
      parent.add(mesh);
      return mesh;
    }

    /* ---------- builders ---------- */
    var B = {};

    B.box = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0], s[1], s[2], 0, 0, 0, def.color);
    };

    B.slab = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0], s[1] * 0.34, s[2], 0, 0, 0, darken(def.color, 0.18));
      box(rec, rec.body, s[0], s[1] * 0.66, s[2], 0, s[1] * 0.34, 0, def.color);
      box(rec, rec.body, s[0] * 0.84, 0.05, s[2] * 0.8, 0, s[1], 0, lighten(def.color, 0.45), { edges: false, pick: false, shadow: false });
    };

    function chipPins(rec, s) {
      var pm = mat(rec, '#94A3B8', { hl: false });
      var np = 4;
      for (var k = 0; k < np; k++) {
        var off = (k - (np - 1) / 2) * (s[0] / (np + 0.5));
        box(rec, rec.body, 0.18, 0.12, 0.35, off, 0, s[2] / 2 + 0.17, null, { material: pm, edges: false, pick: false, shadow: false });
        var offz = (k - (np - 1) / 2) * (s[2] / (np + 0.5));
        box(rec, rec.body, 0.35, 0.12, 0.18, s[0] / 2 + 0.17, 0, offz, null, { material: pm, edges: false, pick: false, shadow: false });
      }
    }

    function pinOneDot(rec, x, y, z) {
      var m = mat(rec, '#334155', { hl: false });
      cyl(rec, rec.body, 0.14, 0.03, x, y, z, null, { material: m, edges: false, pick: false, seg: 14 });
    }

    B.chip = function (rec, def) {
      var s = def.size, sub = s[1] * 0.32;
      box(rec, rec.body, s[0], sub, s[2], 0, 0, 0, '#E7EBF0');
      if (def.style === 'cores') {
        var cw = s[0] * 0.36, cd = s[2] * 0.36, g = s[0] * 0.05;
        for (var i = 0; i < 2; i++) for (var j = 0; j < 2; j++) {
          var ccx = (i - 0.5) * (cw + g), ccz = (j - 0.5) * (cd + g);
          box(rec, rec.body, cw, s[1] - sub, cd, ccx, sub, ccz, def.color);
          // per-core L1 / TCM cap
          box(rec, rec.body, cw * 0.62, 0.06, cd * 0.62, ccx, s[1], ccz, lighten(def.color, 0.55), { edges: false, pick: false, shadow: false });
        }
      } else if (def.style === 'sm') {
        box(rec, rec.body, s[0] * 0.78, (s[1] - sub) * 0.55, s[2] * 0.78, 0, sub, 0, darken(def.color, 0.12));
        var n = 3, tw = s[0] * 0.78 / n * 0.8;
        for (var a = 0; a < n; a++) for (var b2 = 0; b2 < n; b2++) {
          box(rec, rec.body, tw, (s[1] - sub) * 0.45, tw, (a - 1) * tw * 1.22, sub + (s[1] - sub) * 0.55, (b2 - 1) * tw * 1.22, def.color, { softEdges: true });
        }
      } else {
        box(rec, rec.body, s[0] * 0.66, s[1] - sub, s[2] * 0.66, 0, sub, 0, def.color);
        // inset die window + pin-1 marker for a more realistic package top
        box(rec, rec.body, s[0] * 0.4, 0.04, s[2] * 0.4, 0, s[1], 0, lighten(def.color, 0.45), { edges: false, pick: false, shadow: false });
        pinOneDot(rec, -s[0] * 0.33 + 0.32, s[1], -s[2] * 0.33 + 0.32);
      }
      chipPins(rec, s);
    };

    /* Host CPU as a chiplet package: 2 compute dies (4 cores each) + I/O die */
    B.chiplets = function (rec, def) {
      var s = def.size, sub = s[1] * 0.28;
      box(rec, rec.body, s[0], sub, s[2], 0, 0, 0, '#E7EBF0');
      var ccdW = s[0] * 0.4, ccdD = s[2] * 0.42;
      [-1, 1].forEach(function (sx) {
        var x = sx * s[0] * 0.235, z = -s[2] * 0.19;
        box(rec, rec.body, ccdW, 0.22, ccdD, x, sub, z, darken(def.color, 0.28));
        for (var i = 0; i < 2; i++) for (var j = 0; j < 2; j++) {
          box(rec, rec.body, ccdW * 0.4, s[1] - sub - 0.22, ccdD * 0.4, x + (i - 0.5) * ccdW * 0.48, sub + 0.22, z + (j - 0.5) * ccdD * 0.48, def.color, { softEdges: true });
        }
      });
      // I/O die: memory controllers, PCIe root ports, interrupt fabric
      box(rec, rec.body, s[0] * 0.8, (s[1] - sub) * 0.5, s[2] * 0.24, 0, sub, s[2] * 0.28, '#CBD5E1');
      for (var k = 0; k < 6; k++) {
        box(rec, rec.body, s[0] * 0.08, 0.05, s[2] * 0.12, (k - 2.5) * s[0] * 0.12, sub + (s[1] - sub) * 0.5, s[2] * 0.28, '#64748B', { edges: false, pick: false, shadow: false });
      }
      pinOneDot(rec, -s[0] * 0.42, sub, -s[2] * 0.42);
      chipPins(rec, s);
    };

    /* IOMMU: IOTLB entry cells on top + 4-level page-walk ladder in front */
    B.iotlb = function (rec, def) {
      var s = def.size, sub = s[1] * 0.3;
      box(rec, rec.body, s[0], sub, s[2], 0, 0, 0, '#E7EBF0');
      var bodyH = (s[1] - sub) * 0.55;
      box(rec, rec.body, s[0] * 0.78, bodyH, s[2] * 0.72, 0, sub, -s[2] * 0.06, def.color);
      var top = sub + bodyH;
      rec.tlbCells = [];
      for (var i = 0; i < 4; i++) {
        var m = mat(rec, '#FFFBEB', { hl: false });
        var c = box(rec, rec.body, s[0] * 0.15, 0.34, s[2] * 0.48, (i - 1.5) * s[0] * 0.18, top, -s[2] * 0.06, null, { material: m, softEdges: true });
        c.userData.base = top;
        rec.tlbCells.push({ mat: m, mesh: c, pop: 0 });
      }
      rec.walkMats = [];
      for (var k = 0; k < 4; k++) {
        var wm = mat(rec, '#FDE68A', { hl: false });
        var ww = s[0] * (0.78 - k * 0.15);
        box(rec, rec.body, ww, 0.18, 0.6, -s[0] * 0.39 + ww / 2, k * 0.2, s[2] / 2 + 0.5, null, { material: wm, softEdges: true });
        rec.walkMats.push(wm);
      }
      rec.walkFlash = 0;
    };

    /* SSD DRAM with a live L2P mapping-table strip on top */
    B.l2p = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0], 0.28, s[2], 0, 0, 0, def.color);
      for (var i = 0; i < 4; i++) {
        box(rec, rec.body, s[0] / 4 * 0.78, s[1] - 0.28, s[2] * 0.62, (i - 1.5) * s[0] / 4, 0.28, -0.15, '#475569');
      }
      box(rec, rec.body, s[0] * 0.9, 0.06, 0.32, 0, 0.28, s[2] / 2 - 0.25, '#FBBF24', { edges: false, pick: false, shadow: false });
      rec.l2pRows = [];
      for (var r2 = 0; r2 < 8; r2++) {
        var m = mat(rec, '#E2E8F0', { hl: false });
        var x = (r2 - 3.5) * s[0] / 8.4;
        var c = box(rec, rec.body, s[0] / 8.4 * 0.74, 0.14, s[2] * 0.46, x, s[1], -0.15, null, { material: m, softEdges: true });
        rec.l2pRows.push({ mat: m, mesh: c, pop: 0 });
      }
    };

    /* LDPC engine drawn as its Tanner graph (variable nodes ↔ check nodes) */
    B.ldpc = function (rec, def) {
      var s = def.size, sub = s[1] * 0.3;
      box(rec, rec.body, s[0], sub, s[2], 0, 0, 0, '#E7EBF0');
      box(rec, rec.body, s[0] * 0.84, 0.34, s[2] * 0.84, 0, sub, 0, def.color);
      var y0 = sub + 0.34;
      var vm = mat(rec, '#FDF2F8'), cm = mat(rec, '#BE185D'), em = mat(rec, '#DB2777', { glossy: true });
      var vx = [], cz = [];
      for (var i = 0; i < 6; i++) {
        var x = (i - 2.5) * s[0] * 0.13;
        vx.push([x, s[2] * 0.24]);
        cyl(rec, rec.body, 0.16, 0.44, x, y0, s[2] * 0.24, null, { material: vm, seg: 14, softEdges: true });
      }
      for (var j = 0; j < 3; j++) {
        var x2 = (j - 1) * s[0] * 0.25;
        cz.push([x2, -s[2] * 0.24]);
        box(rec, rec.body, 0.38, 0.44, 0.38, x2, y0, -s[2] * 0.24, null, { material: cm, softEdges: true });
      }
      var H = [[0, 1, 2, 3], [1, 2, 4, 5], [0, 3, 4, 5]];
      H.forEach(function (row, jj) {
        row.forEach(function (ii) {
          var a = cz[jj], b = vx[ii], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.sqrt(dx * dx + dz * dz);
          var e = new THREE.Mesh(new THREE.BoxGeometry(L, 0.05, 0.06), em);
          e.position.set((a[0] + b[0]) / 2, y0 + 0.22, (a[1] + b[1]) / 2);
          e.rotation.y = -Math.atan2(dz, dx);
          e.raycast = function () { };
          rec.body.add(e);
        });
      });
      chipPins(rec, s);
    };

    /* ONFI back-end: one channel controller per die (CH0–CH3) with busy LEDs */
    var ONFI_CH_Z = [-3.15, -1.05, 3.15, 1.05];
    B.channels = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0], 0.36, s[2], 0, 0, 0, '#E7EBF0');
      rec.chanLeds = [];
      var cols = ['#A5B4FC', '#C4B5FD', '#A5B4FC', '#C4B5FD'];
      for (var ch = 0; ch < 4; ch++) {
        var z = ONFI_CH_Z[ch];
        box(rec, rec.body, s[0] * 0.74, s[1] - 0.36, 1.7, -0.15, 0.36, z, cols[ch]);
        for (var f = 0; f < 3; f++) {
          box(rec, rec.body, s[0] * 0.5, 0.05, 0.24, -0.15, s[1], z - 0.45 + f * 0.45, lighten(cols[ch], 0.55), { edges: false, pick: false, shadow: false });
        }
        var lm = new THREE.MeshBasicMaterial({ color: col('#22C55E') });
        var led = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.12, 14), lm);
        led.position.set(s[0] / 2 - 0.3, s[1] - 0.02, z);
        led.raycast = function () { };
        rec.body.add(led);
        rec.chanLeds.push({ mesh: led, mat: lm, on: false });
      }
    };

    function ringAngle(i) { return (225 + i * 45) * DEG; }

    B.ring = function (rec, def) {
      var s = def.size, R = s[0] / 2;
      cyl(rec, rec.body, R, 0.22, 0, 0, 0, lighten(def.color, 0.55), { seg: 48 });
      cyl(rec, rec.body, 1.05, 0.55, 0, 0.22, 0, def.color, { seg: 32 });
      rec.slots = [];
      var rr = R * 0.7;
      for (var i = 0; i < SLOTS; i++) {
        var a = ringAngle(i), x = Math.cos(a) * rr, z = Math.sin(a) * rr;
        var seg = box(rec, rec.body, 1.55, 0.42, 1.05, x, 0.22, z, '#FFFFFF', { rotY: -(a + Math.PI / 2) });
        seg.userData.slot = i;
        var cm = mat(rec, def.id === 'dram_cq' ? KIND_COLORS.cqe : KIND_COLORS.sqe, { hl: false });
        var cube = box(rec, rec.body, 1.05, 0.72, 0.72, x, 0.64, z, null, { material: cm, rotY: -(a + Math.PI / 2) });
        cube.visible = false; cube.userData.slot = i;
        rec.slots.push({ seg: seg, cube: cube, mat: cm, x: x, z: z, pop: 0, label: null });
      }
      // head / tail pins
      function pin(color) {
        var g = new THREE.Group();
        var m = mat(rec, color, { hl: false });
        cyl(rec, g, 0.07, 1.25, 0, 0, 0, null, { material: m, edges: false, pick: false, seg: 8 });
        var head = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.6, 16), m);
        head.rotation.x = Math.PI; head.position.y = 1.55; head.castShadow = true;
        addEdges(rec, head, true);
        g.add(head);
        rec.body.add(g);
        g.userData.ang = ringAngle(0); g.userData.angT = g.userData.ang;
        return g;
      }
      rec.pinTail = pin(ACCENT);
      rec.pinHead = pin('#D97706');
      rec.pinR = R + 0.45;
    };

    B.regs = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0], s[1] * 0.35, s[2], 0, 0, 0, '#E7EBF0');
      var n = 4, dd = s[2] / n;
      var cols = [def.color, '#FCD34D', lighten(def.color, 0.35), '#FDE68A'];
      rec.regBars = [];
      for (var i = 0; i < n; i++) {
        rec.regBars.push(box(rec, rec.body, s[0] * 0.78, s[1] * 0.65, dd * 0.72, 0, s[1] * 0.35, (i - (n - 1) / 2) * dd, cols[i]));
      }
    };

    B.dimm = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0], 0.28, s[2], 0, 0, 0, def.color);
      for (var i = 0; i < 4; i++) {
        box(rec, rec.body, s[0] / 4 * 0.74, s[1] - 0.28, s[2] * 0.62, (i - 1.5) * s[0] / 4, 0.28, -0.15, '#475569');
      }
      box(rec, rec.body, s[0] * 0.9, 0.06, 0.32, 0, 0.28, s[2] / 2 - 0.25, '#FBBF24', { edges: false, pick: false, shadow: false });
    };

    B.cells = function (rec, def) {
      var s = def.size, n = CELLS, cw = s[0] / n;
      box(rec, rec.body, s[0], 0.32, s[2], 0, 0, 0, '#CBD5E1');
      rec.cells = [];
      for (var i = 0; i < n; i++) {
        var x = (i - (n - 1) / 2) * cw;
        box(rec, rec.body, cw * 0.84, 0.18, s[2] * 0.78, x, 0.32, 0, '#F8FAFC', { softEdges: true });
        var m = mat(rec, TAG_COLORS.host, { hl: false });
        var cube = box(rec, rec.body, cw * 0.66, 0.62, s[2] * 0.5, x, 0.5, 0, null, { material: m });
        cube.visible = false; cube.userData.cell = i;
        rec.cells.push({ cube: cube, mat: m, x: x, pop: 0 });
      }
    };

    B.caps = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0], 0.2, s[2], 0, 0, 0, '#E7EBF0');
      for (var i = 0; i < 4; i++) {
        var x = (i - 1.5) * (s[0] / 4.1);
        cyl(rec, rec.body, 0.42, s[1] * 0.78, x, 0.2, -0.55, def.color, { seg: 24 });
        cyl(rec, rec.body, 0.43, 0.12, x, 0.2 + s[1] * 0.78, -0.55, '#92400E', { seg: 24, edges: false, pick: false });
      }
      var bw = s[0] * 0.86;
      box(rec, rec.body, bw, 0.42, 0.55, 0, 0.2, 1.25, '#FFFFFF', { softEdges: true });
      rec.plpMat = mat(rec, '#22C55E', { hl: false });
      rec.plpFill = box(rec, rec.body, bw - 0.14, 0.34, 0.45, 0, 0.24, 1.25, null, { material: rec.plpMat, edges: false });
      rec.plpW = bw - 0.14;
      rec.capMats = rec.hlMats.slice();
    };

    B.pages = function (rec, def) {
      var s = def.size;
      for (var i = 0; i < 4; i++) {
        box(rec, rec.body, s[0] * 0.82, 0.2, s[2] * 0.82, -0.3 + i * 0.2, i * 0.34, 0.3 - i * 0.2, i === 3 ? def.color : lighten(def.color, 0.35 - i * 0.08), { softEdges: i < 3 });
      }
    };

    B.sheets = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0] * 0.9, 0.18, s[2] * 0.9, -0.15, 0, 0.15, lighten(def.color, 0.4), { softEdges: true });
      box(rec, rec.body, s[0] * 0.9, 0.18, s[2] * 0.9, 0.12, 0.3, -0.12, def.color);
      var lm = mat(rec, '#6D28D9', { hl: false });
      for (var i = 0; i < 4; i++) {
        box(rec, rec.body, s[0] * 0.62, 0.04, 0.16, 0.12, 0.48, -0.12 - s[2] * 0.3 + i * s[2] * 0.2, null, { material: lm, edges: false, pick: false, shadow: false });
      }
    };

    B.hbm = function (rec, def) {
      var s = def.size;
      box(rec, rec.body, s[0], 0.22, s[2], 0, 0, 0, '#E7EBF0'); // silicon interposer
      var nL = 8, base = 0.22, baseH = 0.3, lh = (s[1] - base - baseH) / nL;
      for (var k = 0; k < 2; k++) {
        var x = (k - 0.5) * s[0] * 0.48;
        box(rec, rec.body, s[0] * 0.4, baseH, s[2] * 0.82, x, base, 0, '#475569'); // base logic die
        for (var i = 0; i < nL; i++) {
          box(rec, rec.body, s[0] * 0.38, lh * 0.8, s[2] * 0.78, x, base + baseH + i * lh, 0, i % 2 ? def.color : lighten(def.color, 0.32), { softEdges: true });
        }
        // TSV columns visible on the front face
        var tm = mat(rec, '#166534', { hl: false });
        for (var t = 0; t < 3; t++) {
          box(rec, rec.body, 0.06, s[1] - base - baseH, 0.06, x + (t - 1) * s[0] * 0.1, base + baseH, s[2] * 0.39 + 0.02, null, { material: tm, edges: false, pick: false, shadow: false });
        }
      }
    };

    B.lanes = function (rec, def) {
      var g = rec.body, ox = def.pos[0], oz = def.pos[2];
      var mTx = mat(rec, '#475569', { glossy: true }), mRx = mat(rec, '#5B6B82', { glossy: true });
      rec.laneMat = mTx;
      rec.laneMats = [mTx, mRx];
      rec.laneBeads = [];
      var segs = [[-14.4, -8.5], [-4.3, 8.3]];
      var zs = [-1.35, -0.45, 0.45, 1.35];
      var beadGeo = new THREE.BoxGeometry(0.62, 0.08, 0.13);
      segs.forEach(function (sg) {
        var L = sg[1] - sg[0], cx = (sg[0] + sg[1]) / 2 - ox;
        zs.forEach(function (z, li) {
          // each lane = TX differential pair (host → device) + RX differential pair (device → host)
          [[-0.13, mTx, 1, '#A5B4FC'], [0.13, mRx, -1, '#5EEAD4']].forEach(function (pr, pi) {
            box(rec, g, L, 0.14, 0.15, cx, 0, z + pr[0] - oz, null, { material: pr[1], softEdges: true });
            for (var bi = 0; bi < 2; bi++) {
              var bm = new THREE.MeshBasicMaterial({ color: col(pr[3]), transparent: true, opacity: 0, depthWrite: false });
              var bead = new THREE.Mesh(beadGeo, bm);
              bead.position.set(cx, 0.19, z + pr[0] - oz);
              bead.visible = false; bead.raycast = function () { };
              g.add(bead);
              rec.laneBeads.push({ mesh: bead, x0: sg[0] - ox, L: L, dir: pr[2], ph: bi * 0.5 + li * 0.17 + pi * 0.09 });
            }
          });
        });
      });
      // gold edge-connector fingers where the link lands on the SSD
      var gm = mat(rec, '#FBBF24', { hl: false });
      box(rec, g, 1.2, 0.22, 4.2, 7.6 - ox, 0, -oz, null, { material: gm, softEdges: true });
      for (var f = 0; f < 9; f++) {
        box(rec, g, 1.0, 0.04, 0.24, 7.6 - ox, 0.22, -1.8 + f * 0.45 - oz, '#B45309', { edges: false, pick: false, shadow: false });
      }
    };

    B.rail = function (rec, def) {
      var g = rec.body, ox = def.pos[0], oz = def.pos[2];
      var m = mat(rec, def.color, { glossy: true });
      var pts = def.rail || [];
      for (var i = 0; i < pts.length - 1; i++) {
        var a = pts[i], b = pts[i + 1];
        var dx = b[0] - a[0], dz = b[1] - a[1];
        var L = Math.sqrt(dx * dx + dz * dz);
        var w = Math.abs(dx) > Math.abs(dz) ? L + 0.4 : 0.4, d = Math.abs(dx) > Math.abs(dz) ? 0.4 : L + 0.4;
        var y0 = (a[1] < 13.5 || b[1] < 13.5) && Math.abs(dz) > 0.1 ? 0 : 0;
        box(rec, g, w, 0.2, d, (a[0] + b[0]) / 2 - ox, y0, (a[1] + b[1]) / 2 - oz, null, { material: m, softEdges: true });
      }
      var last = pts[pts.length - 1];
      if (last) box(rec, g, 1.2, 0.5, 0.7, last[0] - ox, 0.0, last[1] + 0.6 - oz, '#4D7C0F');
    };

    /* =====================================================================
     * 3D NAND: Die → Plane → Block → Page (wordline layer)
     * Scenario addressing stays (die 0–3, block 0–5, page 0–7); the block
     * address LSB selects the plane (even → PL0, odd → PL1), 3 blocks/plane.
     * ===================================================================== */
    var PLANES = 2;
    var NG = {
      dieW: 13.0, dieD: 9.4, subH: 0.3, cuaH: 0.2, trayH: 0.08, srcH: 0.06,
      layerH: 0.27, layerGap: 0.075, towerW: 2.55, towerD: 3.0, stepW: 0.16,
      towerX: [-2.1, 1.05, 4.2], planeZ: [-2.3, 2.3], pbX: -4.3, pbW: 0.75, periX: -5.78, periW: 1.05
    };
    NG.base = NG.subH + NG.cuaH;
    NG.layer0 = NG.base + NG.trayH + NG.srcH;
    NG.pitch = NG.layerH + NG.layerGap;
    NG.top = NG.layer0 + PAGES * NG.pitch - NG.layerGap;
    function nandDieCenter(d) { return [d % 2 ? 7 : -7, d < 2 ? -5.1 : 5.1]; }
    function planeOf(b) { return b % PLANES; }
    function slotOf(b) { return Math.floor(b / PLANES); }

    B.dies = function (rec, def) {
      var g = rec.body;
      rec.pages = []; rec.dieCenters = []; rec.nandDies = []; rec.blockFrames = []; rec.blockTops = [];
      var subM = mat(rec, '#1E293B'), cuaM = mat(rec, '#334155'), periM = mat(rec, '#64748B');
      var padM = mat(rec, '#FBBF24', { hl: false });
      var trayM = [mat(rec, '#3B4A66'), mat(rec, '#463F6E')];
      var srcM = mat(rec, '#0F172A', { hl: false });
      var pilM = mat(rec, '#0B1220', { hl: false });
      var blM = mat(rec, '#D4A373', { hl: false, glossy: true });
      var pilLen = NG.top - NG.layer0 + 0.18;
      var pilGeo = new THREE.CylinderGeometry(0.075, 0.075, pilLen, 8);
      var ledGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.12, 14);
      var frameGeo = new THREE.BoxGeometry(NG.towerW + 0.62, 0.04, NG.towerD + 0.62);
      for (var d = 0; d < DIES; d++) {
        var c = nandDieCenter(d), cx = c[0], cz = c[1];
        rec.dieCenters.push([cx, cz]);
        // package substrate + CMOS-under-Array periphery layer
        box(rec, g, NG.dieW, NG.subH, NG.dieD, cx, 0, cz, null, { material: subM });
        box(rec, g, NG.dieW - 0.6, NG.cuaH, NG.dieD - 0.6, cx + 0.05, NG.subH, cz, null, { material: cuaM, softEdges: true });
        // ONFI bond pads along the I/O edge (faces the controller)
        for (var k = 0; k < 9; k++) {
          box(rec, g, 0.32, 0.06, 0.42, cx - NG.dieW / 2 + 0.24, NG.subH, cz - 3.6 + k * 0.9, null, { material: padM, edges: false, pick: false, shadow: false });
        }
        // periphery: I/O + control logic + status register, with R/B# ready/busy LED
        box(rec, g, NG.periW, 0.42, NG.dieD - 1.2, cx + NG.periX, NG.base, cz, null, { material: periM });
        var ledM = new THREE.MeshBasicMaterial({ color: col('#22C55E') });
        var led = new THREE.Mesh(ledGeo, ledM);
        led.position.set(cx + NG.periX, NG.base + 0.48, cz - (NG.dieD / 2 - 1.15));
        led.raycast = function () { };
        g.add(led);
        var dieRec = { led: led, ledM: ledM, ledOn: false, pbMats: [] };
        for (var pl = 0; pl < PLANES; pl++) {
          var pz = cz + NG.planeZ[pl];
          box(rec, g, 10.7, NG.trayH, NG.towerD + 1.1, cx + 0.55, NG.base, pz, null, { material: trayM[pl], softEdges: true });
          // page buffer = data/cache register for this plane
          var pbM = mat(rec, '#38BDF8', { hl: false });
          box(rec, g, NG.pbW, 0.5, NG.towerD + 0.3, cx + NG.pbX, NG.base + NG.trayH, pz, null, { material: pbM, softEdges: true });
          for (var s3 = 0; s3 < 4; s3++) {
            box(rec, g, NG.pbW * 0.7, 0.03, 0.22, cx + NG.pbX, NG.base + NG.trayH + 0.5, pz - 1.05 + s3 * 0.7, '#E0F2FE', { edges: false, pick: false, shadow: false });
          }
          dieRec.pbMats.push(pbM);
        }
        var dp = [], frames = [], tops = [];
        for (var b = 0; b < BLOCKS; b++) {
          var tx = cx + NG.towerX[slotOf(b)], tz = cz + NG.planeZ[planeOf(b)], left = tx - NG.towerW / 2;
          // common source line plate under the string stack
          box(rec, g, NG.towerW + 0.12, NG.srcH, NG.towerD + 0.12, tx, NG.layer0 - NG.srcH, tz, null, { material: srcM, edges: false, pick: false });
          // active-block highlight frame
          var fm = new THREE.MeshBasicMaterial({ color: col(ACCENT), transparent: true, opacity: 0, depthWrite: false });
          var fr = new THREE.Mesh(frameGeo, fm);
          fr.position.set(tx, NG.base + NG.trayH + 0.03, tz);
          fr.visible = false; fr.renderOrder = 2; fr.raycast = function () { };
          g.add(fr); frames.push(fr);
          var row = [];
          for (var p = 0; p < PAGES; p++) {
            // WL staircase: every higher wordline layer steps back on the +x side
            var w = NG.towerW - p * NG.stepW, y = NG.layer0 + p * NG.pitch;
            var m = mat(rec, NAND_COLORS.erased, { hl: false });
            var slab = box(rec, g, w, NG.layerH, NG.towerD, left + w / 2, y, tz, null, { material: m, softEdges: true });
            slab.userData.page = [d, b, p];
            var ax = p === PAGES - 1 ? left + w / 2 : left + w - NG.stepW / 2;
            row.push({ mesh: slab, mat: m, x: ax, y: y + NG.layerH, z: tz, st: 'erased', pulse: false });
          }
          dp.push(row);
          // vertical channel-hole strings + copper bitlines across the top
          var wTop = NG.towerW - (PAGES - 1) * NG.stepW;
          for (var ci = 0; ci < 3; ci++) {
            var px = left + 0.26 + ci * (wTop - 0.52) / 2;
            for (var zi = -1; zi <= 1; zi += 2) {
              var pil = new THREE.Mesh(pilGeo, pilM);
              pil.position.set(px, NG.layer0 + pilLen / 2, tz + zi * 0.8);
              pil.raycast = function () { };
              g.add(pil);
            }
            box(rec, g, 0.09, 0.03, NG.towerD + 0.2, px, NG.top, tz, null, { material: blM, edges: false, pick: false, shadow: false });
          }
          tops.push([tx, tz]);
        }
        rec.pages.push(dp); rec.blockFrames.push(frames); rec.blockTops.push(tops);
        rec.nandDies.push(dieRec);
      }
    };

    // ONFI channel buses: CHd → Die d (Manhattan routes avoid crossings)
    var ONFI_ROUTES = [
      [[40.1, -3.15], [43.2, -3.15], [43.2, -5.1], [44.6, -5.1]],
      [[40.1, -1.05], [42.4, -1.05], [42.4, -0.3], [58.0, -0.3], [58.0, -5.1], [58.6, -5.1]],
      [[40.1, 3.15], [43.2, 3.15], [43.2, 5.1], [44.6, 5.1]],
      [[40.1, 1.05], [42.4, 1.05], [42.4, 0.3], [58.0, 0.3], [58.0, 5.1], [58.6, 5.1]]
    ];
    function polyLen(pts) {
      var L = 0;
      for (var i = 1; i < pts.length; i++) L += Math.abs(pts[i][0] - pts[i - 1][0]) + Math.abs(pts[i][1] - pts[i - 1][1]);
      return L;
    }
    function polyAt(pts, L, t) {
      var dd = t * L;
      for (var i = 1; i < pts.length; i++) {
        var a = pts[i - 1], b = pts[i], sl = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
        if (dd <= sl || i === pts.length - 1) {
          var f = sl > 0 ? Math.min(1, dd / sl) : 0;
          return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])];
        }
        dd -= sl;
      }
      return [pts[0][0], pts[0][1], true];
    }

    function onfiTraces(rec) {
      var def = rec.def, ox = def.pos[0], oz = def.pos[2];
      rec.chanMats = []; rec.chanBeads = [];
      var beadGeo = new THREE.BoxGeometry(0.5, 0.12, 0.24);
      ONFI_ROUTES.forEach(function (pts) {
        var m = mat(rec, '#818CF8', { glossy: true, hl: false });
        rec.chanMats.push(m);
        for (var i = 0; i < pts.length - 1; i++) {
          var a = pts[i], b = pts[i + 1];
          var dx = b[0] - a[0], dz = b[1] - a[1];
          var horiz = Math.abs(dx) > Math.abs(dz);
          var L = Math.abs(horiz ? dx : dz) + 0.22;
          box(rec, rec.group, horiz ? L : 0.22, 0.1, horiz ? 0.22 : L, (a[0] + b[0]) / 2 - ox, 0.02, (a[1] + b[1]) / 2 - oz, null, { material: m, edges: false, pick: false, shadow: false });
        }
        var local = pts.map(function (q) { return [q[0] - ox, q[1] - oz]; });
        var beads = [];
        for (var bi = 0; bi < 3; bi++) {
          var bm = new THREE.MeshBasicMaterial({ color: col('#C7D2FE') });
          var bead = new THREE.Mesh(beadGeo, bm);
          bead.visible = false; bead.raycast = function () { }; bead.renderOrder = 3;
          rec.group.add(bead);
          beads.push(bead);
        }
        rec.chanBeads.push({ pts: local, len: polyLen(local), beads: beads });
      });
    }

    function gpuLanes(rec) {
      var def = rec.def, ox = def.pos[0], oz = def.pos[2];
      var m = mat(rec, '#64748B', { glossy: true });
      [-0.9, -0.3, 0.3, 0.9].forEach(function (dx) {
        var z0 = -2.3, z1 = -15.1;
        box(rec, rec.group, 0.32, 0.14, Math.abs(z1 - z0), -6.4 + dx - ox, 0, (z0 + z1) / 2 - oz, null, { material: m, softEdges: true, pick: false });
      });
    }

    /* ---------- build zones ---------- */
    var zoneMeshes = [];
    var floorTexts = [];
    function floorText(text, color, x0, z, h, maxW) {
      var cv = document.createElement('canvas');
      var ctx = cv.getContext('2d');
      var fs = 96;
      var font = '700 ' + fs + 'px "Space Grotesk", "IBM Plex Sans", "Segoe UI", system-ui, sans-serif';
      ctx.font = font;
      var spaced = text.toUpperCase().split('').join(String.fromCharCode(8202));
      var tw = Math.ceil(ctx.measureText(spaced).width) + 24;
      cv.width = tw; cv.height = 128;
      ctx = cv.getContext('2d');
      ctx.font = font; ctx.fillStyle = color; ctx.textBaseline = 'middle';
      ctx.globalAlpha = 0.85;
      ctx.fillText(spaced, 12, 66);
      var tex = new THREE.CanvasTexture(cv);
      tex.anisotropy = 8;
      var w = h * tw / 128;
      if (maxW && w > maxW) { h = h * maxW / w; w = maxW; }
      var mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(x0 + w / 2, 0.025, z);
      mesh.renderOrder = 1;
      scene.add(mesh);
      floorTexts.push({ mesh: mesh, text: text, color: color, x0: x0, z: z, h: h, maxW: maxW });
      return mesh;
    }

    ZONES.forEach(function (zn) {
      var r = zn.rect, w = r[2] - r[0], d = r[3] - r[1];
      var cx = (r[0] + r[2]) / 2, cz = (r[1] + r[3]) / 2;
      if (zn.sub) {
        var pm = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshLambertMaterial({ color: col(zn.color), transparent: true, opacity: 0.55, depthWrite: false }));
        pm.rotation.x = -Math.PI / 2; pm.position.set(cx, 0.015, cz); pm.receiveShadow = true;
        scene.add(pm);
        var pts = [new THREE.Vector3(r[0], 0.03, r[1]), new THREE.Vector3(r[2], 0.03, r[1]), new THREE.Vector3(r[2], 0.03, r[3]), new THREE.Vector3(r[0], 0.03, r[3]), new THREE.Vector3(r[0], 0.03, r[1])];
        var lg = new THREE.BufferGeometry().setFromPoints(pts);
        var ln = new THREE.Line(lg, new THREE.LineDashedMaterial({ color: col(zn.ink), dashSize: 0.6, gapSize: 0.4, transparent: true, opacity: 0.6 }));
        ln.computeLineDistances();
        scene.add(ln);
        floorText(zn.title, zn.ink, r[0] + 0.5, r[3] - 0.55, 0.85, w - 1);
        zoneMeshes.push({ zone: zn, mesh: pm });
        return;
      }
      var m = new THREE.MeshLambertMaterial({ color: col(zn.color) });
      var plate = new THREE.Mesh(new THREE.BoxGeometry(w, 0.3, d), m);
      plate.position.set(cx, -0.15, cz);
      plate.receiveShadow = true;
      var e = new THREE.LineSegments(new THREE.EdgesGeometry(plate.geometry), new THREE.LineBasicMaterial({ color: col(INK), transparent: true, opacity: 0.32 }));
      plate.add(e);
      scene.add(plate);
      floorText(zn.title, zn.ink, r[0] + 0.7, r[3] - 1.15, 1.55, w - 1.4);
      zoneMeshes.push({ zone: zn, mesh: plate });
    });

    // SSD PCB board slab
    (function () {
      var zE = ZONES.filter(function (z) { return z.id === 'E'; })[0];
      if (!zE) return;
      var r = zE.rect;
      var bm = new THREE.MeshLambertMaterial({ color: col('#B9E4D8') });
      var board = new THREE.Mesh(new THREE.BoxGeometry(r[2] - r[0] - 1.2, 0.35, r[3] - r[1] - 3.2), bm);
      board.position.set((r[0] + r[2]) / 2 + 0.2, 0.175, (r[1] + r[3]) / 2 - 0.9);
      board.receiveShadow = true; board.castShadow = true;
      board.add(new THREE.LineSegments(new THREE.EdgesGeometry(board.geometry), new THREE.LineBasicMaterial({ color: col(INK), transparent: true, opacity: 0.5 })));
      scene.add(board);
    })();

    // Zone A layer-cake posts
    (function () {
      var a = ENTS.app, d = ENTS.drv;
      if (!a || !d) return;
      var top = a.pos[1];
      var pm = new THREE.MeshLambertMaterial({ color: col('#C7D2FE') });
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (c) {
        var x = a.pos[0] + c[0] * (a.size[0] / 2 - 0.5), z = a.pos[2] + c[1] * (a.size[2] / 2 - 0.5);
        var m = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, top, 8), pm);
        m.position.set(x, top / 2, z); m.castShadow = true;
        scene.add(m);
      });
    })();

    /* ---------- build entities ---------- */
    Object.keys(ENTS).forEach(function (id) {
      var def = ENTS[id];
      if (!def || !def.pos || !def.size) { warn('entity missing pos/size', id); return; }
      def.id = id;
      var rec = newRec(id, def);
      var b = B[def.style] || B[def.shape] || B.box;
      if (def.shape === 'ring') b = B.ring;
      try { b(rec, def); } catch (e) { warn('builder failed for', id, e && e.message); }
      if (id === 'ssd_onfi') onfiTraces(rec);
      if (id === 'pcie_sw') gpuLanes(rec);
      // highlight halo (footprint glow)
      var s = def.size;
      var hm = new THREE.MeshBasicMaterial({ color: col(ACCENT), transparent: true, opacity: 0, depthWrite: false });
      var halo = new THREE.Mesh(new THREE.PlaneGeometry(s[0] + 1.4, s[2] + 1.4), hm);
      halo.rotation.x = -Math.PI / 2; halo.position.y = 0.04; halo.renderOrder = 2;
      if (def.shape === 'link') halo.visible = false;
      rec.group.add(halo);
      rec.halo = halo; rec.haloMat = hm;
      scene.add(rec.group);
      recs[id] = rec;
      makeLabel(rec);
    });

    /* =====================================================================
     * Labels (HTML overlay)
     * ===================================================================== */
    var labelsOn = true, isolate = false, actors = {}, actorList = [], selectedId = null;

    function makeLabel(rec) {
      var el = document.createElement('div');
      el.className = 'lbl' + (rec.def.labelAt === 'left' ? ' lbl-left' : '');
      el.innerHTML = '<div class="lt">' + esc(rec.def.label) + '</div><div class="ls">' + esc(rec.def.sub || '') + '</div>';
      labelHost.appendChild(el);
      rec.label = { el: el, w: 0, h: 0, cls: '', vis: null };
    }

    function addTag(owner, cls, getPos, opts2) {
      var el = document.createElement('div');
      el.className = 'tag ' + (cls || '');
      el.style.display = 'none';
      labelHost.appendChild(el);
      var t = { el: el, owner: owner, getPos: getPos, text: '', w: 0, h: 0, vis: null, prio: (opts2 && opts2.prio) || 3, show: (opts2 && opts2.show) || null, place: (opts2 && opts2.place) || 'above' };
      minorTags.push(t);
      return t;
    }
    function setTagText(t, html) {
      if (t.text === html) return;
      t.text = html; t.el.innerHTML = html; t.w = 0;
    }

    // ring slot tags, pins
    ['dram_sq', 'dram_cq'].forEach(function (id) {
      var rec = recs[id]; if (!rec || !rec.slots) return;
      rec.slots.forEach(function (sl, i) {
        sl.tag = addTag(id, 'tag-slot', function () { return tmpV.set(sl.x, 1.45 + rec.body.position.y, sl.z).applyMatrix4(rec.group.matrixWorld); }, { prio: 3, show: 'slot' });
        void i;
      });
      ['pinTail', 'pinHead'].forEach(function (k) {
        var p = rec[k];
        p.tag = addTag(id, 'tag-pin ' + (k === 'pinTail' ? 'is-tail' : 'is-head'), function () { return tmpV.set(p.position.x, 2.1 + rec.body.position.y, p.position.z).applyMatrix4(rec.group.matrixWorld); }, { prio: 2, show: 'pin' });
      });
    });
    if (recs.ssd_wbuf && recs.ssd_wbuf.cells) {
      recs.ssd_wbuf.cells.forEach(function (c) {
        c.tag = addTag('ssd_wbuf', 'tag-slot', function () { var r = recs.ssd_wbuf; return tmpV.set(c.x, 1.3 + r.body.position.y, 0).applyMatrix4(r.group.matrixWorld); }, { prio: 3, show: 'slot' });
      });
    }
    var blockTags = [];
    if (recs.nand && recs.nand.dieCenters) {
      recs.nand.dieCenters.forEach(function (c, d) {
        var t = addTag('nand', 'tag-die', function () { var r = recs.nand; return tmpV.set(c[0] - NG.dieW / 2, NG.subH + r.body.position.y, c[1] - NG.dieD / 2).applyMatrix4(r.group.matrixWorld); }, { prio: 4, show: 'die', place: 'corner' });
        setTagText(t, 'Die ' + d + ' · LUN' + d + ' · CH' + d);
        for (var pl = 0; pl < PLANES; pl++) {
          (function (pl2) {
            var pt = addTag('nand', 'tag-plane', function () { var r = recs.nand; return tmpV.set(c[0] + NG.pbX, NG.base + 0.7 + r.body.position.y, c[1] + NG.planeZ[pl2] + NG.towerD / 2 + 0.4).applyMatrix4(r.group.matrixWorld); }, { prio: 5, show: 'plane', place: 'below' });
            setTagText(pt, 'Plane ' + pl2);
          })(pl);
        }
        recs.nand.blockTops[d].forEach(function (tp, b) {
          var bt = addTag('nand', 'tag-blk', function () { var r = recs.nand; return tmpV.set(tp[0], NG.top + 0.35 + r.body.position.y, tp[1]).applyMatrix4(r.group.matrixWorld); }, { prio: 4, show: 'blk' });
          setTagText(bt, 'B' + b);
          blockTags.push({ d: d, b: b, tag: bt });
        });
      });
    }
    var chanTags = [];
    if (recs.ssd_onfi && recs.ssd_onfi.chanLeds) {
      ONFI_CH_Z.forEach(function (z, ch) {
        var ct = addTag('ssd_onfi', 'tag-chan', function () { var r = recs.ssd_onfi; return tmpV.set(r.def.size[0] / 2 + 0.1, r.def.size[1] + r.body.position.y, z).applyMatrix4(r.group.matrixWorld); }, { prio: 4, show: 'chan', place: 'right' });
        setTagText(ct, 'CH' + ch + ' → Die ' + ch);
        chanTags.push(ct);
      });
    }
    var iotlbTag = recs.iommu ? addTag('iommu', 'tag-iotlb', function () { var r = recs.iommu; return tmpV.set(0, r.def.size[1] + 0.3 + r.body.position.y, 0).applyMatrix4(r.group.matrixWorld); }, { prio: 2, show: 'iotlb', place: 'left' }) : null;
    var l2pTag = recs.ssd_dram ? addTag('ssd_dram', 'tag-l2p', function () { var r = recs.ssd_dram; return tmpV.set(0, r.def.size[1] + 0.3 + r.body.position.y, -0.2).applyMatrix4(r.group.matrixWorld); }, { prio: 2, show: 'l2p', place: 'below' }) : null;
    var dbTag = recs.ssd_bar ? addTag('ssd_bar', 'tag-db', function () { var r = recs.ssd_bar; return tmpV.set(0, r.def.size[1] + 0.4 + r.body.position.y, 0).applyMatrix4(r.group.matrixWorld); }, { prio: 2, show: 'db', place: 'left' }) : null;
    var plpTag = recs.ssd_plp ? addTag('ssd_plp', 'tag-plp', function () { var r = recs.ssd_plp; return tmpV.set(0, 0.8 + r.body.position.y, 1.9).applyMatrix4(r.group.matrixWorld); }, { prio: 3, show: 'plp', place: 'below' }) : null;
    var powerTag = addTag('ssd_plp', 'tag-power', function () { var r = recs.ssd_plp; return r ? tmpV.set(r.def.pos[0], 5.2, r.def.pos[2]) : tmpV.set(11.2, 5.2, 8.8); }, { prio: 0, show: 'power' });
    var ruhTag = recs.ssd_fdp ? addTag('ssd_fdp', 'tag-ruh', function () { var r = recs.ssd_fdp; return tmpV.set(0, r.def.size[1] + 0.4 + r.body.position.y, 0).applyMatrix4(r.group.matrixWorld); }, { prio: 2, show: 'ruh', place: 'right' }) : null;

    // Architectural zone header badges for zoomed-out overview clarity
    var zoneTags = [];
    ZONES.forEach(function (zn) {
      if (zn.sub) return;
      var r = zn.rect, cx = (r[0] + r[2]) / 2;
      var back = zn.id === 'A' || zn.id === 'D' || zn.id === 'E' || zn.id === 'F';
      var wx = zn.id === 'C' ? -5.2 : cx;
      var wy = zn.id === 'A' ? 14.2 : 0.05;
      var wz = zn.id === 'A' ? -4.5 : (back ? (r[1] - 1.0) : (zn.id === 'C' ? r[3] + 1.4 : r[3] + 1.15));
      var el = document.createElement('div');
      el.className = 'zlbl';
      el.style.setProperty('--zc', zn.ink || INK);
      el.style.display = 'none';
      el.textContent = zn.title;
      labelHost.appendChild(el);
      zoneTags.push({ el: el, zone: zn, wx: wx, wy: wy, wz: wz, back: back, w: 0, h: 0, vis: false });
    });

    /* =====================================================================
     * Camera framing
     * ===================================================================== */
    var vw = 1, vh = 1;
    var padding = { l: 24, r: 24, t: 64, b: 28 };
    var tween = null;
    controls.addEventListener('start', function () { tween = null; });

    function ppu() { return vh * camera.zoom / (2 * FR); }

    function entBox(id, out) {
      var rec = recs[id]; if (!rec) return false;
      var d = rec.def, s = d.size;
      var x0 = d.pos[0] - s[0] / 2, x1 = d.pos[0] + s[0] / 2, z0 = d.pos[2] - s[2] / 2, z1 = d.pos[2] + s[2] / 2;
      var y0 = d.pos[1], y1 = d.pos[1] + s[1] + 1.2;
      if (id === 'pcie') { x0 = -14.4; x1 = 8.3; z0 = -2; z1 = 2; }
      if (id === 'smbus' && d.rail) { x0 = 10.6; x1 = 18; z0 = 10.4; z1 = 20.2; }
      out.push([x0, y0, z0], [x1, y1, z1]);
      return true;
    }

    function frameCorners(pts, animate, opt) {
      opt = opt || {};
      if (!pts.length) return;
      var mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      pts.forEach(function (p) { for (var i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], p[i]); mx[i] = Math.max(mx[i], p[i]); } });
      var dir = opt.dir ? opt.dir.clone() : camera.position.clone().sub(controls.target).normalize();
      var up0 = new THREE.Vector3(0, 1, 0);
      var right = new THREE.Vector3().crossVectors(up0, dir).normalize();
      var up = new THREE.Vector3().crossVectors(dir, right).normalize();
      var a = [Infinity, -Infinity, Infinity, -Infinity];
      for (var i = 0; i < 8; i++) {
        var c = new THREE.Vector3(i & 1 ? mx[0] : mn[0], i & 2 ? mx[1] : mn[1], i & 4 ? mx[2] : mn[2]);
        var px = c.dot(right), py = c.dot(up);
        a[0] = Math.min(a[0], px); a[1] = Math.max(a[1], px); a[2] = Math.min(a[2], py); a[3] = Math.max(a[3], py);
      }
      var w = Math.max(a[1] - a[0], 4), h = Math.max(a[3] - a[2], 4);
      var pad = opt.pad || padding;
      var extra = opt.extraPx || 0;
      var availW = Math.max(120, vw - pad.l - pad.r - extra * 2), availH = Math.max(120, vh - pad.t - pad.b - extra * 2);
      var z = Math.min(availW * 2 * FR / (vh * w), availH * 2 * FR / (vh * h));
      if (opt.maxZoom) z = Math.min(z, opt.maxZoom);
      z = clamp(z, controls.minZoom, controls.maxZoom);
      var wpp = 2 * FR / (vh * z);
      var cx = (a[0] + a[1]) / 2 - (pad.l - pad.r) / 2 * wpp;
      var cy = (a[2] + a[3]) / 2 + (pad.t - pad.b) / 2 * wpp;
      var P = right.clone().multiplyScalar(cx).add(up.clone().multiplyScalar(cy));
      var yRef = (mn[1] + mx[1]) / 2 * 0.3;
      var k = (yRef - P.y) / dir.y;
      P.add(dir.clone().multiplyScalar(k));
      startTween(P, z, dir, animate);
    }

    function startTween(target, zoom, dir, animate) {
      if (!animate) {
        controls.target.copy(target);
        camera.position.copy(target).add(dir.clone().multiplyScalar(DIST));
        camera.zoom = zoom; camera.updateProjectionMatrix();
        controls.update();
        tween = null;
        return;
      }
      tween = {
        t0: now(), dur: 750,
        fT: controls.target.clone(), tT: target.clone(),
        fZ: camera.zoom, tZ: zoom,
        fD: camera.position.clone().sub(controls.target).normalize(), tD: dir.clone().normalize()
      };
    }

    function stepTween() {
      if (!tween) return;
      var t = clamp((now() - tween.t0) / tween.dur, 0, 1), e = ease(t);
      var tg = tween.fT.clone().lerp(tween.tT, e);
      var d = tween.fD.clone().lerp(tween.tD, e).normalize();
      controls.target.copy(tg);
      camera.position.copy(tg).add(d.multiplyScalar(DIST));
      camera.zoom = Math.exp(Math.log(tween.fZ) + (Math.log(tween.tZ) - Math.log(tween.fZ)) * e);
      camera.updateProjectionMatrix();
      if (t >= 1) tween = null;
    }

    function allBoundsPts() {
      var pts = [[-67.5, 0, 10]]; // extra left clearance for Zone A stack labels
      ZONES.forEach(function (zn) { if (!zn.sub) { pts.push([zn.rect[0], 0, zn.rect[1]], [zn.rect[2], 0, zn.rect[3]]); } });
      if (recs.app) pts.push([recs.app.def.pos[0], recs.app.def.pos[1] + recs.app.def.size[1] + 1.5, recs.app.def.pos[2]]);
      if (pts.length <= 1) Object.keys(recs).forEach(function (id) { entBox(id, pts); });
      return pts;
    }

    this.fitAll = function (animate, opt) {
      frameCorners(allBoundsPts(), animate !== false, opt);
    };
    this.resetView = function (animate) {
      frameCorners(allBoundsPts(), animate !== false, { dir: ISO_DIR });
    };
    this.focusOn = function (ids, animate) {
      var pts = [], hasLeftLbl = false;
      (ids || []).forEach(function (id) {
        if (!entBox(id, pts)) warn('focusOn: unknown entity', id);
        else if (recs[id] && recs[id].def.labelAt === 'left') hasLeftLbl = true;
      });
      if (!pts.length) return self.fitAll(animate);
      var fpad = hasLeftLbl ? { l: padding.l + 152, r: padding.r, t: padding.t, b: padding.b } : padding;
      frameCorners(pts, animate !== false, { pad: fpad, extraPx: 40, maxZoom: 4.0 });
    };
    this.zoomBy = function (f) {
      var z = clamp(camera.zoom * f, controls.minZoom, controls.maxZoom);
      startTween(controls.target.clone(), z, camera.position.clone().sub(controls.target).normalize(), true);
      tween && (tween.dur = 260);
    };
    this.setPadding = function (p) { for (var k in p) padding[k] = p[k]; };

    /* =====================================================================
     * Packets
     * ===================================================================== */
    var packets = [], anim = null, trailGroup = new THREE.Group();
    scene.add(trailGroup);
    var haloTex = (function () {
      var c = document.createElement('canvas'); c.width = c.height = 64;
      var g = c.getContext('2d');
      var gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
      return new THREE.CanvasTexture(c);
    })();
    var KIND_GEO = {};
    function kindGeo(kind) {
      if (KIND_GEO[kind]) return KIND_GEO[kind];
      var g;
      switch (kind) {
        case 'sqe': g = new THREE.BoxGeometry(1.18, 0.64, 0.84); break;
        case 'cqe': g = new THREE.BoxGeometry(0.95, 0.5, 0.66); break;
        case 'doorbell': g = new THREE.OctahedronGeometry(0.64); break;
        case 'tlp': g = new THREE.TetrahedronGeometry(0.68); break;
        case 'data_w': case 'data_r': case 'log':
          g = THREE.CapsuleGeometry ? new THREE.CapsuleGeometry(0.36, 0.92, 5, 12) : new THREE.CylinderGeometry(0.36, 0.36, 1.35, 14); break;
        case 'irq': g = new THREE.IcosahedronGeometry(0.58); break;
        case 'map': g = new THREE.OctahedronGeometry(0.56); break;
        case 'gc': g = new THREE.BoxGeometry(0.88, 0.88, 0.88); break;
        case 'power': g = new THREE.IcosahedronGeometry(0.64); break;
        case 'mgmt': g = new THREE.BoxGeometry(0.84, 0.52, 0.84); break;
        case 'nand': g = new THREE.CylinderGeometry(0.4, 0.4, 0.95, 16); break;
        default: g = new THREE.SphereGeometry(0.52, 16, 12);
      }
      KIND_GEO[kind] = g;
      return g;
    }

    function topAnchor(rec, hover) {
      var d = rec.def;
      if (d.anchor) return new THREE.Vector3(d.anchor[0], d.anchor[1] + (hover == null ? 0.9 : hover), d.anchor[2]);
      if (d.style === 'slab') return new THREE.Vector3(d.pos[0] + d.size[0] / 2 + 1.2, d.pos[1] + d.size[1] * 0.5, d.pos[2] + 1.2);
      return new THREE.Vector3(d.pos[0], d.pos[1] + d.size[1] + (hover == null ? 0.9 : hover), d.pos[2]);
    }

    function opsOf(step, names) {
      var out = [];
      (step && step.ops || []).forEach(function (o) { if (o && names.indexOf(o.op || o.type) >= 0) out.push(o); });
      return out;
    }

    function anchorFor(id, role, step) {
      var rec = recs[id];
      var d = rec.def;
      if ((id === 'dram_sq' || id === 'dram_cq') && rec.slots) {
        var pre = id === 'dram_sq' ? 'sq' : 'cq';
        var os = opsOf(step, [pre + '.put', pre + '.clear']);
        if (os.length && isIdx(os[0].slot, SLOTS)) {
          var sl = rec.slots[os[0].slot];
          return new THREE.Vector3(d.pos[0] + sl.x, d.pos[1] + 1.5, d.pos[2] + sl.z);
        }
        return new THREE.Vector3(d.pos[0], d.pos[1] + 1.6, d.pos[2]);
      }
      if (id === 'ssd_wbuf' && rec.cells) {
        var ow = opsOf(step, ['wbuf.put', 'wbuf.clear']).filter(function (o) { return isIdx(o.idx, CELLS); });
        if (ow.length) return new THREE.Vector3(d.pos[0] + rec.cells[ow[role === 'start' ? 0 : ow.length - 1].idx].x, d.pos[1] + 1.6, d.pos[2]);
      }
      if (id === 'nand' && rec.pages) {
        var on = opsOf(step, ['nand.set', 'nand.fill']).filter(function (o) { return isIdx(o.die, DIES) && isIdx(o.block, BLOCKS); });
        if (on.length && role !== 'mid') {
          var pick = null;
          var srcSt = ['read', 'gc', 'invalid'], dstSt = ['prog', 'valid'];
          var want = role === 'start' ? srcSt : dstSt;
          for (var i = 0; i < on.length && !pick; i++) if (want.indexOf(on[i].st) >= 0) pick = on[i];
          if (!pick) pick = on[0];
          var pg = isIdx(pick.page, PAGES) ? pick.page : (isIdx(pick.from, PAGES) ? pick.from : 0);
          var c = rec.pages[pick.die][pick.block][pg];
          return new THREE.Vector3(d.pos[0] + c.x, d.pos[1] + c.y + 1.1, d.pos[2] + c.z);
        }
      }
      return topAnchor(rec);
    }

    function routePoints(ids, step) {
      var pts = [];
      ids.forEach(function (id, i) {
        var role = i === 0 ? 'start' : (i === ids.length - 1 ? 'end' : 'mid');
        var a = anchorFor(id, role, step);
        if (pts.length) {
          var p = pts[pts.length - 1];
          var dx = a.x - p.x, dz = a.z - p.z, hd = Math.sqrt(dx * dx + dz * dz);
          if (hd > 2.0) {
            var lift = Math.min(6.0, 1.55 + hd * 0.135);
            pts.push(new THREE.Vector3((p.x + a.x) / 2, Math.max(p.y, a.y) + lift, (p.z + a.z) / 2));
          }
          if (a.distanceTo(p) < 0.05) a.x += 0.05;
        }
        pts.push(a);
      });
      return pts;
    }

    function clearPackets() {
      packets.forEach(function (p) {
        scene.remove(p.mesh); scene.remove(p.halo);
        if (p.trail) { trailGroup.remove(p.trail); p.trail.geometry.dispose(); p.trail.material.dispose(); }
        p.mesh.material.dispose(); p.halo.material.dispose();
        if (p.el && p.el.parentNode) p.el.parentNode.removeChild(p.el);
      });
      packets = [];
      anim = null;
    }

    /* Live NAND activity derived from the step's ops: which dies/blocks are being
       programmed, read (incl. GC source reads) or erased in this step. 'invalid'
       marks are pure FTL metadata and do not touch the flash array. */
    var nandAct = null;
    function computeNandAct(step) {
      var a = { dies: {}, blocks: {}, any: false };
      // Only steps that actually send a command/data packet into the array are flash operations;
      // otherwise page-state changes are FTL bookkeeping (e.g. L2P compare-and-swap) and the dies stay ready.
      var touchesFlash = ((step && step.packets) || []).some(function (pk) { return pk && Array.isArray(pk.path) && pk.path.indexOf('nand') >= 0; });
      if (!touchesFlash) return null;
      (step && step.ops || []).forEach(function (o) {
        if (!o) return;
        var t = o.op || o.type;
        if ((t !== 'nand.set' && t !== 'nand.fill' && t !== 'nand.erase') || !isIdx(o.die, DIES) || !isIdx(o.block, BLOCKS)) return;
        if (t !== 'nand.erase' && o.st === 'invalid') return;
        var k = o.die + ',' + o.block, cur = a.blocks[k] || { erase: false, read: false, prog: false };
        if (t === 'nand.erase' || o.st === 'erased') cur.erase = true;
        else if (o.st === 'read' || o.st === 'gc') cur.read = true;
        else cur.prog = true;
        a.blocks[k] = cur;
        var dd = a.dies[o.die] || { read: false, prog: false };
        if (cur.read) dd.read = true;
        if (cur.prog || cur.erase) dd.prog = true;
        a.dies[o.die] = dd;
        a.any = true;
      });
      return a.any ? a : null;
    }
    function refreshBlockTags() {
      blockTags.forEach(function (bt) {
        var a = nandAct && nandAct.blocks[bt.d + ',' + bt.b];
        var on = !!a;
        bt.tag.active = on;
        var txt = on ? ('D' + bt.d + '·B' + bt.b + ' · PL' + planeOf(bt.b) + ' · <b>' + (a.erase ? 'ERASE' : (a.read && !a.prog ? 'READ' : 'PROGRAM')) + '</b>') : ('B' + bt.b);
        setTagText(bt.tag, txt);
        var cls = 'tag tag-blk' + (on ? ' is-active' + (a.erase ? ' is-erase' : (a.read && !a.prog ? ' is-read' : '')) : '');
        if (bt.tag.el.className !== cls) { bt.tag.el.className = cls; bt.tag.w = 0; }
      });
      chanTags.forEach(function (ct, ch) {
        var da = nandAct && nandAct.dies[ch];
        ct.active = !!da;
        setTagText(ct, 'CH' + ch + ' → Die ' + ch + (da ? ' · <b>' + (da.read && !da.prog ? 'data-out' : 'busy') + '</b>' : ''));
      });
    }

    this.playStep = function (step, o) {
      o = o || {};
      clearPackets();
      nandAct = computeNandAct(step);
      refreshBlockTags();
      var dur = Math.max(250, o.duration || 2200);
      var list = (step && step.packets) || [];
      list.forEach(function (pk) {
        if (!pk || !Array.isArray(pk.path)) return;
        var ids = pk.path.filter(function (id) { if (!recs[id]) { warn('unknown entity in path', id); return false; } return true; });
        if (!ids.length) return;
        var color = KIND_COLORS[pk.kind] || '#475569';
        var pts = routePoints(ids, step);
        var curve = null, trail = null;
        if (pts.length >= 2) {
          curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
          var tg = new THREE.TubeGeometry(curve, Math.max(28, pts.length * 24), 0.135, 8, false);
          trail = new THREE.Mesh(tg, new THREE.MeshBasicMaterial({ color: col(color), transparent: true, opacity: 0.0, depthWrite: false }));
          trail.renderOrder = 3;
          trailGroup.add(trail);
        }
        var m = new THREE.MeshLambertMaterial({ color: col(color), emissive: col(color).multiplyScalar(0.45) });
        var mesh = new THREE.Mesh(kindGeo(pk.kind), m);
        mesh.castShadow = true;
        mesh.renderOrder = 5;
        var e = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30), new THREE.LineBasicMaterial({ color: col(INK), transparent: true, opacity: 0.7 }));
        mesh.add(e);
        var halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, color: col(color), transparent: true, opacity: 0.55, depthWrite: false, depthTest: false }));
        halo.scale.set(2.6, 2.6, 2.6); halo.renderOrder = 4;
        scene.add(halo); scene.add(mesh);
        var el = document.createElement('div');
        el.className = 'pkt';
        el.style.setProperty('--c', color);
        el.innerHTML = '<i></i>' + esc(pk.label || pk.kind || 'packet');
        labelHost.appendChild(el);
        packets.push({ kind: pk.kind, curve: curve, pts: pts, mesh: mesh, halo: halo, trail: trail, el: el, w: 0, h: 0, pos: pts[0].clone() });
      });
      anim = { t0: now(), dur: dur, freezeT: (typeof o.freezeT === 'number' ? clamp(o.freezeT, 0, 1) : null), onDone: o.onDone || null, done: false, t: 0 };
      updatePackets();
    };

    this.finishStep = function () {
      if (anim && !anim.done) { anim.freezeT = null; anim.t0 = now() - anim.dur; updatePackets(); }
    };
    this.clearPackets = function () { clearPackets(); nandAct = null; refreshBlockTags(); };
    this.getProgress = function () { return anim ? anim.t : 0; };
    this.isAnimating = function () { return !!(anim && !anim.done); };

    var Y = new THREE.Vector3(0, 1, 0);
    function updatePackets() {
      if (!anim) return;
      var t = anim.freezeT != null ? anim.freezeT : clamp((now() - anim.t0) / anim.dur, 0, 1);
      anim.t = t;
      var e = ease(t);
      var fadeIn = clamp(t / 0.08, 0, 1);
      var fadeOut = anim.done ? clamp(1 - (now() - anim.doneAt) / 500, 0, 1) : 1;
      packets.forEach(function (p, i) {
        var pos;
        if (p.curve) {
          pos = p.curve.getPointAt(e);
          var tan = p.curve.getTangentAt(clamp(e, 0.001, 0.999));
          if (p.kind === 'data_w' || p.kind === 'data_r' || p.kind === 'log' || p.kind === 'nand') p.mesh.quaternion.setFromUnitVectors(Y, tan.normalize());
          else p.mesh.rotation.y = now() * 0.002 + i;
        } else {
          pos = p.pts[0].clone(); pos.y += 0.5 + Math.sin(now() * 0.006) * 0.3;
          p.mesh.rotation.y = now() * 0.003;
        }
        p.pos.copy(pos);
        p.mesh.position.copy(pos);
        p.halo.position.copy(pos);
        var sc2 = 0.4 + 0.6 * fadeIn;
        p.mesh.scale.setScalar(sc2 * (0.6 + 0.4 * fadeOut));
        p.halo.material.opacity = 0.55 * fadeIn * fadeOut * (0.85 + 0.15 * Math.sin(now() * 0.01));
        p.mesh.visible = fadeOut > 0.02;
        if (p.trail) p.trail.material.opacity = 0.56 * fadeIn * fadeOut;
      });
      if (t >= 1 && !anim.done) {
        anim.done = true; anim.doneAt = now();
        var cb = anim.onDone; anim.onDone = null;
        if (cb) { try { cb(); } catch (er) { warn('onDone failed', er && er.message); } }
      }
    }

    /* =====================================================================
     * Highlight / isolate / selection
     * ===================================================================== */
    var powerState = 'on';
    function recomputeTargets() {
      Object.keys(recs).forEach(function (id) {
        var r = recs[id];
        r.hlT = actors[id] ? 1 : 0;
        var dt = 1;
        if (isolate && actorList.length && !actors[id]) dt = 0.22;
        if (powerState === 'fail' && HOST_ZONES[r.def.zone] && !actors[id]) dt = Math.min(dt, 0.4);
        r.dimT = dt;
        r.selT = id === selectedId ? 1 : 0;
      });
    }
    this.setActors = function (ids) {
      actors = {}; actorList = [];
      (ids || []).forEach(function (id) { if (recs[id]) { actors[id] = true; actorList.push(id); } else warn('unknown actor', id); });
      recomputeTargets();
    };
    this.setIsolate = function (b) { isolate = !!b; recomputeTargets(); };
    this.setLabels = function (b) { labelsOn = !!b; };
    this.setSelected = function (id) { selectedId = recs[id] ? id : null; recomputeTargets(); };

    var INKC = col(INK), ACC = col(ACCENT), tmpC = new THREE.Color();
    function applyDim(r) {
      r.mats.forEach(function (m) {
        var o = m.userData.base * r.dim;
        m.opacity = o;
        var tr = o < 0.995;
        if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true; }
        m.depthWrite = o > 0.6;
      });
      r.edgeMats.forEach(function (m) { m.opacity = m.userData.base * (0.25 + 0.75 * r.dim); });
      r.appliedDim = r.dim;
    }

    function updateRecs(dt) {
      var k = 1 - Math.pow(0.0015, dt);
      var tt = now() * 0.001;
      Object.keys(recs).forEach(function (id) {
        var r = recs[id];
        r.hl += (r.hlT - r.hl) * k;
        r.dim += (r.dimT - r.dim) * k;
        r.sel += (r.selT - r.sel) * k;
        if (Math.abs(r.hl - r.hlT) < 0.002) r.hl = r.hlT;
        if (Math.abs(r.dim - r.dimT) < 0.002) r.dim = r.dimT;
        r.flash = Math.max(0, r.flash - dt * 0.6);
        var lift = r.def.shape === 'link' ? 0 : 0.5 * r.hl;
        r.body.position.y = lift;
        tmpC.copy(INKC).lerp(ACC, Math.min(1, r.hl * 0.9 + r.sel * 0.6));
        r.edgeMat.color.copy(tmpC);
        var em = 0.16 * r.hl + 0.22 * r.flash * (0.6 + 0.4 * Math.sin(tt * 9));
        r.hlMats.forEach(function (m) { if (m.emissive) m.emissive.setRGB(0.31 * em, 0.27 * em, 0.9 * em); });
        if (r.laneMats) r.laneMats.forEach(function (lm) { if (lm.emissive) lm.emissive.setRGB(0.25 * r.hl, 0.22 * r.hl, 0.8 * r.hl); });
        else if (r.laneMat && r.laneMat.emissive) r.laneMat.emissive.setRGB(0.25 * r.hl, 0.22 * r.hl, 0.8 * r.hl);
        // PCIe: TX (host→device) and RX (device→host) data beads stream while the link is active
        if (r.laneBeads) {
          var lb = r.hl;
          r.laneBeads.forEach(function (bd) {
            var vis = lb > 0.08;
            bd.mesh.visible = vis;
            if (!vis) return;
            var ph = (tt * 0.7 + bd.ph) % 1;
            if (bd.dir < 0) ph = 1 - ph;
            bd.mesh.position.x = bd.x0 + ph * bd.L;
            bd.mesh.material.opacity = 0.92 * lb;
          });
        }
        r.haloMat.opacity = (0.14 + 0.06 * Math.sin(tt * 4)) * r.hl + 0.22 * r.sel + 0.18 * r.flash;
        if (Math.abs(r.appliedDim - r.dim) > 0.001) applyDim(r);
        // slot / cell pops
        if (r.slots) r.slots.forEach(function (s) { if (s.pop > 0) { s.pop = Math.max(0, s.pop - dt * 2.2); s.cube.scale.setScalar(1 + 0.45 * s.pop); } });
        if (r.cells) r.cells.forEach(function (c) { if (c.pop > 0) { c.pop = Math.max(0, c.pop - dt * 2.2); c.cube.scale.setScalar(1 + 0.45 * c.pop); } });
        // ring pins
        ['pinTail', 'pinHead'].forEach(function (pk) {
          var p = r[pk]; if (!p) return;
          var a = p.userData.ang, at = p.userData.angT;
          var dd = Math.atan2(Math.sin(at - a), Math.cos(at - a));
          a += dd * k; p.userData.ang = a;
          var off = pk === 'pinTail' ? -0.11 : 0.11;
          if (r.pinSame) a += off;
          p.position.set(Math.cos(a) * r.pinR, 0, Math.sin(a) * r.pinR);
        });
        // IOTLB / L2P entry pops and page-walk flash
        [r.tlbCells, r.l2pRows].forEach(function (lst) {
          if (!lst) return;
          lst.forEach(function (c) { if (c.pop > 0) { c.pop = Math.max(0, c.pop - dt * 1.8); c.mesh.scale.y = 1 + 1.6 * c.pop; c.mat.emissive.setRGB(0.45 * c.pop, 0.3 * c.pop, 0.05 * c.pop); } });
        });
        if (r.walkMats) {
          if (r.walkFlash > 0) {
            r.walkFlash = Math.max(0, r.walkFlash - dt * 0.45);
            var wf = r.walkFlash;
            r.walkMats.forEach(function (m, wi) { var ph = 0.5 + 0.5 * Math.sin(tt * 9 - wi * 1.1); m.emissive.setRGB(0.55 * wf * ph, 0.38 * wf * ph, 0.02); });
          } else if (r.walkLit) r.walkMats.forEach(function (m) { m.emissive.setRGB(0, 0, 0); });
          r.walkLit = r.walkFlash > 0;
        }
        // ONFI channels: busy LED + glowing bus + data beads (to the die on program/erase, back on read)
        if (r.chanBeads) {
          var liveC = !!(anim && !anim.done);
          r.chanBeads.forEach(function (cb, ch) {
            var da = nandAct && nandAct.dies[ch];
            var on = !!da, rd = on && da.read && !da.prog;
            var ce = on ? (liveC ? 0.55 + 0.45 * Math.sin(tt * 10 + ch) : 0.28) : 0;
            if (r.chanMats[ch].emissive) r.chanMats[ch].emissive.setRGB((rd ? 0.05 : 0.32) * ce, (rd ? 0.55 : 0.28) * ce, (rd ? 0.5 : 0.95) * ce);
            var led = r.chanLeds && r.chanLeds[ch];
            if (led && led.on !== on) { led.on = on; led.mat.color.set(on ? '#F59E0B' : '#22C55E'); }
            cb.beads.forEach(function (bd, bi) {
              bd.visible = on && liveC;
              if (!bd.visible) return;
              var ph = (tt * 0.42 + bi / cb.beads.length) % 1;
              if (rd) ph = 1 - ph;
              var q = polyAt(cb.pts, cb.len, ph);
              bd.position.set(q[0], 0.2, q[1]);
              bd.rotation.y = q[2] ? 0 : Math.PI / 2;
              bd.material.color.set(rd ? '#5EEAD4' : '#C7D2FE');
            });
          });
        }
        // 3D NAND: page programming / read pulses, erase flash, active-block frames,
        // page-buffer glow and per-die R/B# (ready = green, busy = amber)
        if (r.pages) {
          var pulse = 0.5 + 0.5 * Math.sin(tt * 6);
          var liveN = anim && !anim.done ? 1 : 0.4;
          for (var nd = 0; nd < r.pages.length; nd++) {
            var dieA = nandAct && nandAct.dies[nd];
            var dr = r.nandDies && r.nandDies[nd];
            if (dr) {
              var busy = !!dieA;
              if (dr.ledOn !== busy) { dr.ledOn = busy; dr.ledM.color.set(busy ? '#F59E0B' : '#22C55E'); }
              var pv = busy ? liveN * (0.55 + 0.45 * Math.sin(tt * 8 + nd)) : 0;
              dr.pbMats.forEach(function (m) { m.emissive.setRGB(0.05 * pv, 0.4 * pv, 0.75 * pv); });
            }
            for (var nb = 0; nb < r.pages[nd].length; nb++) {
              var bk = nandAct && nandAct.blocks[nd + ',' + nb];
              var fr = r.blockFrames && r.blockFrames[nd][nb];
              if (fr) {
                var fo = bk ? (0.3 + 0.2 * Math.sin(tt * 5)) * (0.55 + 0.45 * liveN) : 0;
                fr.visible = fo > 0.01;
                if (fr.visible) { fr.material.opacity = fo; fr.material.color.set(bk.erase ? '#0EA5E9' : (bk.read && !bk.prog ? '#14B8A6' : ACCENT)); }
              }
              var er = bk && bk.erase && liveN > 0.5;
              r.pages[nd][nb].forEach(function (pg) {
                if (er) { pg.mat.emissive.setRGB(0.22 * pulse, 0.42 * pulse, 0.7 * pulse); pg.hadPulse = true; }
                else if (pg.pulse) { pg.mat.emissive.setRGB(0.5 * pulse, 0.32 * pulse, 0.05 * pulse); pg.hadPulse = true; }
                else if (pg.hadPulse) { pg.mat.emissive.setRGB(0, 0, 0); pg.hadPulse = false; }
              });
            }
          }
        }
        if (r.capMats && powerState === 'holdup') {
          var pp = 0.5 + 0.5 * Math.sin(tt * 7);
          r.capMats.forEach(function (m) { m.emissive.setRGB(0.55 * pp, 0.38 * pp, 0.02); });
        }
      });
    }

    /* =====================================================================
     * State → scene
     * ===================================================================== */
    var lastState = null;
    this.applyState = function (st, o) {
      o = o || {};
      if (!st) return;
      var prev = lastState;
      try {
        // rings
        [['dram_sq', st.sq, KIND_COLORS.sqe], ['dram_cq', st.cq, KIND_COLORS.cqe]].forEach(function (x) {
          var r = recs[x[0]], q = x[1]; if (!r || !r.slots || !q) return;
          var isCQ = x[0] === 'dram_cq';
          r.slots.forEach(function (s, i) {
            var v = q.slots ? q.slots[i] : null;
            var key = v ? JSON.stringify(v) : '';
            if (s.key !== key && v && !o.instant) s.pop = 1;
            s.key = key;
            s.cube.visible = !!v;
            if (v) {
              var c = isCQ ? (v.phase === 0 ? '#FCD34D' : KIND_COLORS.cqe) : resolveColor(v.color, x[2]);
              s.mat.color.set(c);
              setTagText(s.tag, esc(v.label || (isCQ ? 'CQE' : 'SQE')) + (isCQ ? ' <b>P' + esc(v.phase) + '</b>' : ''));
            } else setTagText(s.tag, '');
          });
          var h = ((toNum(q.head, 0) % SLOTS) + SLOTS) % SLOTS, t = ((toNum(q.tail, 0) % SLOTS) + SLOTS) % SLOTS;
          r.pinHead.userData.angT = ringAngle(h);
          r.pinTail.userData.angT = ringAngle(t);
          r.pinSame = h === t;
          if (o.instant) { r.pinHead.userData.ang = r.pinHead.userData.angT; r.pinTail.userData.ang = r.pinTail.userData.angT; }
          var pfx = isCQ ? 'CQ' : 'SQ';
          setTagText(r.pinTail.tag, pfx + ' tail ' + t);
          setTagText(r.pinHead.tag, pfx + ' head ' + h);
        });
        // doorbells
        if (dbTag) {
          var rows = Object.keys(st.db || {}).map(function (k2) { return '<span>' + esc(k2) + '</span><b>' + esc(st.db[k2]) + '</b>'; });
          setTagText(dbTag, rows.join(''));
          if (prev && JSON.stringify(prev.db) !== JSON.stringify(st.db) && recs.ssd_bar) recs.ssd_bar.flash = 1;
        }
        // write buffer
        var wb = recs.ssd_wbuf;
        if (wb && wb.cells) wb.cells.forEach(function (c, i) {
          var v = st.wbuf ? st.wbuf[i] : null;
          var key = v ? JSON.stringify(v) : '';
          if (c.key !== key && v && !o.instant) c.pop = 1;
          c.key = key;
          c.cube.visible = !!v;
          if (v) { c.mat.color.set(tagColor(v.tag) || TAG_COLORS.host); setTagText(c.tag, esc(v.label)); } else setTagText(c.tag, '');
        });
        // NAND
        var nr = recs.nand;
        if (nr && nr.pages && st.nand) {
          for (var d = 0; d < DIES; d++) for (var b = 0; b < BLOCKS; b++) for (var p = 0; p < PAGES; p++) {
            var pg = st.nand[d] && st.nand[d][b] ? st.nand[d][b][p] : null;
            var c3 = nr.pages[d][b][p];
            c3.mat.color.set(pageColor(pg));
            var pulse = !!pg && (pg.st === 'prog' || pg.st === 'read');
            if (c3.pulse && !pulse) c3.hadPulse = true;
            c3.pulse = pulse;
            c3.st = pg ? pg.st : 'erased'; c3.tag = pg ? pg.tag : null;
          }
        }
        // IOMMU: IOTLB cells mirror the 4 most recent translations (green hit / amber miss)
        var im = recs.iommu;
        if (im && im.tlbCells) {
          var tl = st.iotlb || [];
          var recent = tl.slice(-4);
          im.tlbCells.forEach(function (cc, ci) {
            var e = recent[ci];
            cc.mat.color.set(e ? (e.hit ? '#86EFAC' : '#FCD34D') : '#FFFBEB');
          });
          var lastT = tl[tl.length - 1];
          if (prev && !o.instant && tl.length > (prev.iotlb || []).length && recent.length) {
            im.tlbCells[recent.length - 1].pop = 1;
            if (lastT && !lastT.hit) im.walkFlash = 1;
          }
          if (iotlbTag) setTagText(iotlbTag, lastT ? ('IOTLB <b>' + (lastT.hit ? 'HIT' : 'MISS → 4-level walk') + '</b><br>' + esc(lastT.iova) + ' → ' + esc(lastT.pa)) : '');
        }
        // SSD DRAM: L2P strip mirrors the 8 most recent lookups / remaps
        var dr2 = recs.ssd_dram;
        if (dr2 && dr2.l2pRows) {
          var lp = st.l2p || [];
          var rec8 = lp.slice(-8);
          var newL2p = prev && !o.instant && lp.length > (prev.l2p || []).length;
          dr2.l2pRows.forEach(function (rw, ri) {
            var e2 = rec8[ri];
            var isLast = ri === rec8.length - 1;
            var c4 = '#E2E8F0';
            if (e2) c4 = e2.mode === 'read' ? '#5EEAD4' : (isLast && newL2p ? '#F59E0B' : '#34D399');
            rw.mat.color.set(c4);
            if (isLast && newL2p) rw.pop = 1;
          });
          var lastL = lp[lp.length - 1];
          if (l2pTag) setTagText(l2pTag, lastL ? ('L2P ' + (lastL.mode === 'read' ? 'lookup' : 'remap') + ' <b>' + esc(lastL.lba) + ' → ' + esc(lastL.ppa) + '</b>' + (lastL.old ? '<br><span>was ' + esc(lastL.old) + '</span>' : '')) : '');
        }
        // PLP
        var pr = recs.ssd_plp;
        if (pr && pr.plpFill) {
          var f = clamp(toNum(st.plp, 100) / 100, 0.001, 1);
          pr.plpFill.scale.x = f;
          pr.plpFill.position.x = -pr.plpW / 2 + pr.plpW * f / 2;
          pr.plpMat.color.set(f > 0.6 ? '#22C55E' : f > 0.3 ? '#F59E0B' : '#EF4444');
          if (plpTag) setTagText(plpTag, 'PLP <b>' + Math.round(f * 100) + '%</b>');
        }
        // power
        powerState = st.power || 'on';
        if (powerState !== 'holdup' && pr && pr.capMats) pr.capMats.forEach(function (m) { m.emissive.setRGB(0, 0, 0); });
        var pmap = { fail: ['is-fail', '⚡ HOST POWER LOST'], holdup: ['is-holdup', '⚡ PLP HOLD-UP · flushing'], safe: ['is-safe', '✓ FLUSH COMPLETE · DATA SAFE'] };
        if (pmap[powerState]) { powerTag.el.className = 'tag tag-power ' + pmap[powerState][0]; setTagText(powerTag, pmap[powerState][1]); }
        else setTagText(powerTag, '');
        // RUH
        if (ruhTag) {
          var rk = Object.keys(st.ruh || {});
          setTagText(ruhTag, rk.map(function (k3) { return '<span>' + esc(k3) + '</span><b>' + esc(st.ruh[k3].ru) + ' · ' + esc(st.ruh[k3].ptr) + '</b>'; }).join(''));
        }
        // flashes for table-type changes
        if (prev && !o.instant) {
          if ((st.iotlb || []).length > (prev.iotlb || []).length && recs.iommu) recs.iommu.flash = 1;
          if ((st.l2p || []).length > (prev.l2p || []).length) { if (recs.ssd_dram) recs.ssd_dram.flash = 1; if (recs.ssd_ftl) recs.ssd_ftl.flash = 1; }
          if (JSON.stringify(st.ruh) !== JSON.stringify(prev.ruh) && recs.ssd_fdp) recs.ssd_fdp.flash = 1;
          if ((JSON.stringify(st.counters) !== JSON.stringify(prev.counters) || JSON.stringify(st.latency) !== JSON.stringify(prev.latency)) && recs.ssd_telem) recs.ssd_telem.flash = 1;
        }
      } catch (e) { warn('applyState failed', e && e.message); }
      lastState = JSON.parse(JSON.stringify(st));
      recomputeTargets();
    };

    /* =====================================================================
     * Hover / click
     * ===================================================================== */
    var ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hoverDirty = false, hoverXY = null, hoverId = null;
    var tip = document.createElement('div'); tip.className = 'tip'; tip.style.display = 'none'; host.appendChild(tip);
    var dom = renderer.domElement;
    dom.addEventListener('pointermove', function (ev) {
      var r = dom.getBoundingClientRect();
      hoverXY = { x: ev.clientX - r.left, y: ev.clientY - r.top };
      hoverDirty = true;
    });
    dom.addEventListener('pointerleave', function () { hoverXY = null; hoverDirty = true; });
    var downAt = null;
    dom.addEventListener('pointerdown', function (ev) { downAt = { x: ev.clientX, y: ev.clientY }; });
    dom.addEventListener('pointerup', function (ev) {
      if (!downAt || ev.button !== 0) return;
      var moved = Math.abs(ev.clientX - downAt.x) + Math.abs(ev.clientY - downAt.y);
      downAt = null;
      if (moved > 5) return;
      var hit = pick(ev.clientX - dom.getBoundingClientRect().left, ev.clientY - dom.getBoundingClientRect().top);
      if (opts.onSelect) opts.onSelect(hit ? hit.id : null, hit);
    });

    function pick(x, y) {
      ndc.set(x / vw * 2 - 1, -(y / vh) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      var hits = ray.intersectObjects(pickables, false);
      for (var i = 0; i < hits.length; i++) {
        var o = hits[i].object;
        if (!o.visible) continue;
        var id = o.userData.eid;
        if (id) return { id: id, page: o.userData.page, slot: o.userData.slot, cell: o.userData.cell };
      }
      return null;
    }

    function updateHover() {
      if (!hoverDirty) return;
      hoverDirty = false;
      if (!hoverXY) { tip.style.display = 'none'; hoverId = null; dom.style.cursor = ''; return; }
      var h = pick(hoverXY.x, hoverXY.y);
      if (!h) { tip.style.display = 'none'; hoverId = null; dom.style.cursor = ''; return; }
      dom.style.cursor = 'pointer';
      var def = recs[h.id].def;
      var extra = '';
      if (h.page && lastState) {
        var pg = lastState.nand[h.page[0]][h.page[1]][h.page[2]];
        extra = '<div class="tip-x">Die ' + h.page[0] + ' · Plane ' + planeOf(h.page[1]) + ' · Block ' + h.page[1] + ' · Page ' + h.page[2] + ' (WL' + h.page[2] + ') — <b>' + esc(pg.st) + '</b>' + (pg.tag ? ' · ' + esc(pg.tag) : '') + '</div>';
      } else if (h.slot != null && lastState) {
        var q = h.id === 'dram_sq' ? lastState.sq : lastState.cq;
        var v = q.slots[h.slot];
        extra = '<div class="tip-x">Slot ' + h.slot + ' — ' + (v ? esc(v.label) : 'empty') + '</div>';
      } else if (h.cell != null && lastState) {
        var c = lastState.wbuf[h.cell];
        extra = '<div class="tip-x">Cell ' + h.cell + ' — ' + (c ? esc(c.label) + ' · ' + esc(c.tag) : 'empty') + '</div>';
      }
      tip.innerHTML = '<div class="tip-t">' + esc(def.label) + '</div><div class="tip-s">' + esc(def.sub || '') + '</div>' + extra + '<div class="tip-h">Click for details</div>';
      tip.style.display = 'block';
      var tx = Math.min(hoverXY.x + 16, vw - 260), ty = Math.min(hoverXY.y + 16, vh - 90);
      tip.style.transform = 'translate(' + tx + 'px,' + ty + 'px)';
      hoverId = h.id;
    }

    /* =====================================================================
     * Label layout (per frame, greedy collision avoidance)
     * ===================================================================== */
    var projV = new THREE.Vector3();
    function toScreen(v) {
      projV.copy(v).project(camera);
      return { x: (projV.x + 1) / 2 * vw, y: (1 - projV.y) / 2 * vh };
    }
    function measure(o) { if (!o.w) { o.w = o.el.offsetWidth; o.h = o.el.offsetHeight; } }
    function overlaps(r, placed, pad) {
      var px = pad != null ? pad : 3, py = pad != null ? Math.max(2, pad - 1) : 2;
      for (var i = 0; i < placed.length; i++) {
        var q = placed[i];
        if (r.x < q.x + q.w + px && r.x + r.w + px > q.x && r.y < q.y + q.h + py && r.y + r.h + py > q.y) return q;
      }
      return null;
    }
    function inBounds(r, minX, minY, maxX, maxY) {
      return r.x >= minX && r.y >= minY && r.x + r.w <= maxX && r.y + r.h <= maxY;
    }
    function solveMustShow(rr, placed, minX, minY, maxX, maxY) {
      var bx = clamp(rr.x, minX, Math.max(minX, maxX - rr.w));
      var by = clamp(rr.y, minY, Math.max(minY, maxY - rr.h));
      var base = { x: bx, y: by, w: rr.w, h: rr.h };
      if (!overlaps(base, placed, 3)) return base;
      var stepY = rr.h + 5;
      var dys = [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5];
      var dxs = [0, -44, 44, -88, 88, -132, 132];
      var best = null, bestD = Infinity;
      for (var iy = 0; iy < dys.length; iy++) {
        for (var ix = 0; ix < dxs.length; ix++) {
          if (iy === 0 && ix === 0) continue;
          var cx = clamp(bx + dxs[ix], minX, Math.max(minX, maxX - rr.w));
          var cy = clamp(by + dys[iy] * stepY, minY, Math.max(minY, maxY - rr.h));
          var cand = { x: cx, y: cy, w: rr.w, h: rr.h };
          if (!overlaps(cand, placed, 3)) {
            var dx = cx - rr.x, dy = cy - rr.y, dist = dx * dx + dy * dy * 1.15;
            if (dist < bestD) { bestD = dist; best = cand; }
          }
        }
      }
      return best || base;
    }
    function setVis(o, v) {
      if (o.vis === v) return;
      o.vis = v;
      o.el.style.display = v ? '' : 'none';
    }

    function layoutLabels() {
      var placed = [];
      var minX = 8, minY = 8, maxX = Math.max(80, vw - 8), maxY = Math.max(80, vh - 26);
      // Reserve HUD banner and zoom controls so 3D pills never collide with UI chrome
      var bnEl = host.querySelector('#banner'), zmEl = host.querySelector('.zoomctl');
      if (bnEl && bnEl.offsetWidth > 0) {
        var bw2 = bnEl.offsetWidth, bh2 = bnEl.offsetHeight;
        placed.push({ x: (vw - bw2) / 2 - 6, y: 0, w: bw2 + 12, h: bh2 + 16 });
      }
      if (zmEl && zmEl.offsetWidth > 0) {
        placed.push({ x: vw - zmEl.offsetWidth - 16, y: 0, w: zmEl.offsetWidth + 16, h: zmEl.offsetHeight + 16 });
      }

      var P = ppu();
      var zoomedOut = P < 7.0;
      var compact = P < 7.4;
      var compactActors = zoomedOut && actorList.length >= 4;

      // 1. Packet labels first (highest priority, never clipped or overlapping)
      packets.forEach(function (p) {
        if (!p.el) return;
        var visible = p.mesh.visible && anim && (anim.t < 1 || (now() - (anim.doneAt || 0)) < 450);
        if (!visible) { p.el.style.display = 'none'; return; }
        p.el.style.display = '';
        if (!p.w) { p.w = p.el.offsetWidth; p.h = p.el.offsetHeight; }
        var s = toScreen(p.pos);
        var r = solveMustShow({ x: s.x + 12, y: s.y - p.h - 8, w: p.w, h: p.h }, placed, minX, minY, maxX, maxY);
        placed.push(r);
        p.el.style.transform = 'translate(' + Math.round(r.x) + 'px,' + Math.round(r.y) + 'px)';
      });

      // 2. Collect entity labels, minor state tags, and overview zone headers
      var items = [];
      Object.keys(recs).forEach(function (id) {
        var r = recs[id], L = r.label;
        var isA = !!actors[id];
        var isFocus = isA || id === selectedId || id === hoverId;
        var show = isFocus || labelsOn;
        if (zoomedOut && !isFocus) {
          // When zoomed out: during a step, declutter non-actors so actors + zone headers shine;
          // in overview (no actors), show clean landmark entities + zone headers.
          if (actorList.length > 0) show = false;
          else if (!LANDMARK_IDS[id]) show = false;
        }
        if (powerState === 'fail' && HOST_ZONES[r.def.zone] && !isFocus && !labelsOn) show = false;
        var useCompact = (!isFocus && compact) || (isA && compactActors);
        var cls = 'lbl' + (r.def.labelAt === 'left' ? ' lbl-left' : '') + (isA ? ' is-actor' : '') + (id === selectedId ? ' is-sel' : '') + (!isFocus && (actorList.length || compact) ? ' is-quiet' : '') + (useCompact ? ' is-compact' : '') + (isolate && actorList.length && !isFocus ? ' is-dim' : '');
        if (L.cls !== cls) { L.el.className = cls; L.cls = cls; L.w = 0; }
        if (!show) { setVis(L, false); return; }
        items.push({ kind: 'lbl', rec: r, o: L, must: isFocus, prio: isA ? 1 : (isFocus ? 1 : 5) });
      });

      minorTags.forEach(function (t) {
        if (!t.text) { setVis(t, false); return; }
        var r = recs[t.owner];
        var isA = !!actors[t.owner];
        var inStep = actorList.length > 0;
        var ok = false;
        switch (t.show) {
          case 'slot': ok = isA ? P > 5.0 : (!inStep && labelsOn && P > 14); break;
          case 'pin': ok = isA ? P > 6.5 : (!inStep && labelsOn && P > 11); break;
          case 'die': ok = (isA && P > 6.8) || (!inStep && labelsOn && P > 8.5); break;
          case 'plane': ok = (isA && P > 22) || (!inStep && labelsOn && P > 13); break;
          case 'blk': ok = t.active ? P > 4.2 : (!inStep && labelsOn && P > 12.5); break;
          case 'chan': ok = t.active ? P > 5 : (!inStep && labelsOn && P > 10.5); break;
          case 'iotlb': case 'l2p': ok = isA && P > 4.5; break;
          case 'db': ok = isA || (!inStep && labelsOn && P > 10); break;
          case 'plp': ok = isA || powerState !== 'on' || (!inStep && labelsOn && P > 10); break;
          case 'ruh': ok = isA && P > 5.0; break;
          case 'power': ok = true; break;
          default: ok = labelsOn && !zoomedOut;
        }
        if (!ok || !r) { setVis(t, false); return; }
        var isPower = t.show === 'power';
        items.push({ kind: 'tag', rec: r, o: t, must: isPower, prio: isPower ? 0 : (isA ? Math.min(t.prio, 3) : t.prio + 3) });
      });

      var showZones = labelsOn && P < 8.6;
      zoneTags.forEach(function (zt) {
        if (!showZones || (isolate && actorList.length)) { setVis(zt, false); return; }
        items.push({ kind: 'zone', o: zt, must: false, prio: 4 });
      });

      items.sort(function (a, b) { return a.prio - b.prio; });
      var optPad = zoomedOut ? 6 : 3;
      for (var i = 0; i < items.length; i++) {
        var it = items[i], o = it.o, r = it.rec, rr, origX = 0;
        if (o.vis === false) { o.el.style.display = ''; o.vis = true; }
        measure(o);
        if (it.kind === 'lbl') {
          var d = r.def, wp;
          if (d.labelAt === 'left') wp = tmpV.set(d.pos[0] - d.size[0] / 2, d.pos[1] + d.size[1] * 0.5 + r.body.position.y, d.pos[2] + d.size[2] / 2);
          else if (d.anchor) wp = tmpV.set(d.anchor[0], d.anchor[1] + 0.4, d.anchor[2] + (d.id === 'pcie' ? 2.2 : 0));
          else wp = tmpV.set(d.pos[0], d.pos[1] + d.size[1] + r.body.position.y, d.pos[2]);
          var s = toScreen(wp);
          if (d.labelAt === 'left') rr = { x: s.x - o.w - 10, y: s.y - o.h / 2, w: o.w, h: o.h };
          else if (d.id === 'pcie') rr = { x: s.x - o.w / 2, y: s.y + 6, w: o.w, h: o.h };
          else rr = { x: s.x - o.w / 2, y: s.y - o.h - 7, w: o.w, h: o.h };
          origX = rr.x;
        } else if (it.kind === 'zone') {
          var sz = toScreen(tmpV.set(o.wx, o.wy, o.wz));
          var zx = clamp(sz.x - o.w / 2, minX, Math.max(minX, maxX - o.w));
          rr = { x: zx, y: o.back ? (sz.y - o.h - 5) : (sz.y + 3), w: o.w, h: o.h };
        } else {
          var s2 = toScreen(o.getPos());
          if (o.place === 'left') rr = { x: s2.x - o.w - 12, y: s2.y - o.h / 2, w: o.w, h: o.h };
          else if (o.place === 'right') rr = { x: s2.x + 14, y: s2.y - o.h / 2, w: o.w, h: o.h };
          else if (o.place === 'below') rr = { x: s2.x - o.w / 2, y: s2.y + 4, w: o.w, h: o.h };
          else if (o.place === 'corner') rr = { x: s2.x - o.w - 4, y: s2.y - o.h, w: o.w, h: o.h };
          else rr = { x: s2.x - o.w / 2, y: s2.y - o.h - 3, w: o.w, h: o.h };
        }

        if (it.must) {
          // If completely way offscreen (> 160px away from viewport), skip; otherwise clamp & solve
          if (rr.x + rr.w < -160 || rr.y + rr.h < -160 || rr.x > vw + 160 || rr.y > vh + 160) { setVis(o, false); continue; }
          rr = solveMustShow(rr, placed, minX, minY, maxX, maxY);
          if (it.kind === 'lbl' && r.def.labelAt === 'left') {
            o.el.classList.toggle('is-clamped', Math.abs(rr.x - origX) > 4);
          }
        } else {
          if (!inBounds(rr, minX, minY, maxX, maxY)) { setVis(o, false); continue; }
          var hit = overlaps(rr, placed, optPad);
          if (hit && it.prio <= 3) {
            var cand1 = { x: rr.x, y: hit.y - rr.h - 3, w: rr.w, h: rr.h };
            var cand2 = { x: rr.x, y: hit.y + hit.h + 3, w: rr.w, h: rr.h };
            if (inBounds(cand1, minX, minY, maxX, maxY) && !overlaps(cand1, placed, optPad)) { rr = cand1; hit = null; }
            else if (inBounds(cand2, minX, minY, maxX, maxY) && !overlaps(cand2, placed, optPad)) { rr = cand2; hit = null; }
          }
          if (hit) { setVis(o, false); continue; }
        }
        setVis(o, true);
        placed.push(rr);
        o.el.style.transform = 'translate(' + Math.round(rr.x) + 'px,' + Math.round(rr.y) + 'px)';
      }
    }

    /* =====================================================================
     * Resize + loop
     * ===================================================================== */
    function resize() {
      var w = host.clientWidth || 800, h = host.clientHeight || 600;
      if (w === vw && h === vh) return;
      vw = w; vh = h;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = w + 'px';
      renderer.domElement.style.height = h + 'px';
      var asp = w / h;
      camera.left = -FR * asp; camera.right = FR * asp; camera.top = FR; camera.bottom = -FR;
      camera.updateProjectionMatrix();
    }
    this.resize = resize;
    resize();
    if (root.ResizeObserver) { try { new ResizeObserver(function () { resize(); }).observe(host); } catch (e) { /* ignore */ } }
    root.addEventListener('resize', resize);

    var last = now();
    var frameHooks = [];
    this.onFrame = function (fn) { frameHooks.push(fn); };
    function loop() {
      root.requestAnimationFrame(loop);
      var t = now(), dt = Math.min(0.1, (t - last) / 1000); last = t;
      try {
        stepTween();
        controls.update();
        updatePackets();
        updateRecs(dt);
        scene.updateMatrixWorld();
        renderer.render(scene, camera);
        layoutLabels();
        updateHover();
        frameHooks.forEach(function (f) { f(); });
      } catch (e) { warn('frame error', e && e.message); }
    }
    root.requestAnimationFrame(loop);

    // redraw floor texts after webfonts load
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        floorTexts.slice().forEach(function (ft) {
          scene.remove(ft.mesh); ft.mesh.geometry.dispose(); ft.mesh.material.map.dispose(); ft.mesh.material.dispose();
        });
        var copy = floorTexts.slice(); floorTexts.length = 0;
        copy.forEach(function (ft) { floorText(ft.text, ft.color, ft.x0, ft.z, ft.h, ft.maxW); });
      }).catch(function () { });
    }

    this.getEntity = function (id) { return recs[id] ? recs[id].def : null; };
    this.entityIds = function () { return Object.keys(recs); };
    this.ppu = ppu;
    this.camera = camera; this.controls = controls; this.renderer = renderer; this.scene = scene;
  }

  root.IOPathWorld = {
    create: function (opts) {
      try {
        if (!root.THREE || !root.THREE.OrbitControls) { warn('THREE / OrbitControls not loaded'); return null; }
        return new World(opts || {});
      } catch (e) { warn('World init failed', e && e.message); return null; }
    },
    computeState: computeState,
    initialState: initialState,
    applyOp: applyOp,
    KIND_COLORS: KIND_COLORS,
    TAG_COLORS: TAG_COLORS,
    NAND_COLORS: NAND_COLORS,
    pageColor: pageColor,
    tagColor: tagColor,
    resolveColor: resolveColor
  };
})();
