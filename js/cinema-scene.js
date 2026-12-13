/* ==========================================================================
   IOPath Cinema — Dark Silicon Keynote Studio 3D Engine (Three.js PBR)
   Classic browser IIFE (zero ES modules; works on file:// and GitHub Pages).
   Depends on: THREE, THREE.OrbitControls, window.IOPATH_CINEMA_DATA.
   Exposes window.IOPATH_CINEMA_ENGINE
   ========================================================================== */
(function () {
  'use strict';

  function makeBrushedMetalTexture() {
    var c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#2B3445';
    ctx.fillRect(0, 0, 256, 256);
    for (var y = 0; y < 256; y += 2) {
      var v = 36 + Math.floor(Math.sin(y * 0.45) * 6 + ((y * 37) % 9));
      ctx.fillStyle = 'rgb(' + v + ',' + (v + 7) + ',' + (v + 18) + ')';
      ctx.fillRect(0, y, 256, 1.5);
    }
    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  function makePcbTraceTexture() {
    var c = document.createElement('canvas');
    c.width = 512; c.height = 512;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#0B1220';
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.lineWidth = 1.5;
    for (var i = 16; i < 512; i += 24) {
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(180, i);
      ctx.lineTo(220, i + 16);
      ctx.lineTo(512, i + 16);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
    for (var x = 24; x < 512; x += 48) {
      for (var y = 24; y < 512; y += 48) {
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 2);
    return tex;
  }

  function makeStudioFloorTexture() {
    var c = document.createElement('canvas');
    c.width = 512; c.height = 512;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#050811';
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
    ctx.lineWidth = 1;
    for (var i = 0; i <= 512; i += 32) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 512); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(512, i); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(129, 140, 248, 0.16)';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(0, 0, 512, 512);
    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(14, 10);
    return tex;
  }

  function makeGlowSpriteTexture() {
    var c = document.createElement('canvas');
    c.width = 128; c.height = 128;
    var ctx = c.getContext('2d');
    var grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.28, 'rgba(255,255,255,0.72)');
    grad.addColorStop(0.6, 'rgba(255,255,255,0.18)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }

  function buildStudioEnvMap(renderer) {
    try {
      if (!THREE.PMREMGenerator) return null;
      var pmrem = new THREE.PMREMGenerator(renderer);
      var envScene = new THREE.Scene();
      envScene.background = new THREE.Color(0x060b16);

      var stripMat1 = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
      var stripMat2 = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
      var stripMat3 = new THREE.MeshBasicMaterial({ color: 0xffffff });

      var topBar = new THREE.Mesh(new THREE.BoxGeometry(24, 0.5, 4), stripMat3);
      topBar.position.set(0, 14, 0);
      envScene.add(topBar);

      var cyanSide = new THREE.Mesh(new THREE.BoxGeometry(18, 2, 1), stripMat1);
      cyanSide.position.set(-12, 6, -12);
      envScene.add(cyanSide);

      var amberRim = new THREE.Mesh(new THREE.BoxGeometry(16, 2, 1), stripMat2);
      amberRim.position.set(14, 5, 12);
      envScene.add(amberRim);

      var rt = pmrem.fromScene(envScene, 0.04);
      pmrem.dispose();
      return rt.texture;
    } catch (e) {
      return null;
    }
  }

  function create(opts) {
    opts = opts || {};
    var container = opts.container;
    var labelsHost = opts.labelsHost;
    var data = window.IOPATH_CINEMA_DATA;
    if (!container || !window.THREE || !data) return null;

    var w = container.clientWidth || 1280;
    var h = container.clientHeight || 720;

    var renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    if (THREE.ACESFilmicToneMapping !== undefined) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.2;
    }
    if (THREE.SRGBColorSpace !== undefined) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    } else if (THREE.sRGBEncoding !== undefined) {
      renderer.outputEncoding = THREE.sRGBEncoding;
    }
    container.appendChild(renderer.domElement);

    var scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050811);
    scene.fog = new THREE.FogExp2(0x050811, 0.0075);

    var envTex = buildStudioEnvMap(renderer);
    if (envTex) scene.environment = envTex;

    var initAspect = w / h;
    var camera = new THREE.PerspectiveCamera(initAspect < 0.75 ? 60 : (initAspect < 0.9 ? 54 : 38), initAspect, 0.2, 260);
    camera.position.set(-0.5, 25.5, 42.5);

    var controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 6;
    controls.maxDistance = 68;
    controls.target.set(0, 1.0, 0);

    // Keynote 3-point Lighting
    scene.add(new THREE.HemisphereLight(0x93c5fd, 0x0f172a, 0.72));

    var keyLight = new THREE.DirectionalLight(0xe0f2fe, 1.9);
    keyLight.position.set(-14, 24, 18);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -32; keyLight.shadow.camera.right = 32;
    keyLight.shadow.camera.top = 20; keyLight.shadow.camera.bottom = -20;
    scene.add(keyLight);

    var rimLight = new THREE.DirectionalLight(0xfbbf24, 0.95);
    rimLight.position.set(22, 14, -18);
    scene.add(rimLight);

    var fillLight = new THREE.DirectionalLight(0x818cf8, 0.65);
    fillLight.position.set(0, 10, -24);
    scene.add(fillLight);

    // Dynamic Roving Packet Light (follows primary data packet across the board)
    var packetLight = new THREE.PointLight(0x38bdf8, 2.4, 14, 1.8);
    packetLight.position.set(0, 3.0, 0);
    scene.add(packetLight);

    var metalTex = makeBrushedMetalTexture();
    var pcbTex = makePcbTraceTexture();
    var floorTex = makeStudioFloorTexture();
    var glowTex = makeGlowSpriteTexture();

    // Dark Studio Reflective Grid Floor
    var floor = new THREE.Mesh(
      new THREE.PlaneGeometry(140, 96),
      new THREE.MeshStandardMaterial({
        map: floorTex,
        color: 0xffffff,
        roughness: 0.34,
        metalness: 0.55
      })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.35;
    floor.receiveShadow = true;
    scene.add(floor);

    /* ------------------------------------------------------------------
       STATE & MATERIAL REGISTRY (FOR ACTOR ISOLATE, X-RAY & EXPLODE)
       ------------------------------------------------------------------ */
    var actorGroups = {};      // id -> Group
    var liftables = [];        // { mesh, baseY, deltaY }
    var xrayShells = [];       // { mesh, solidOpacity, xrayOpacity, origColor }
    var nandCells = [];        // { die, plane, blk, wl, mesh, mat, baseColor }
    var dieChannelPillars = [];// { die, mesh, mat }
    var dieRbLeds = [];        // { die, mat }
    var sqSlots = [];
    var cqSlots = [];
    var wbufCells = [];
    var activeBeamSystem = null;
    var cpuHaloRing = null;
    var bar0Block = null;
    var asicCores = {};

    function regActor(id, group) {
      group.userData.actorId = id;
      actorGroups[id] = group;
      scene.add(group);
      return group;
    }

    function addXrayShell(mesh, solidOpacity, xrayOpacity) {
      mesh.material.transparent = true;
      xrayShells.push({
        mesh: mesh,
        solidOpacity: solidOpacity,
        xrayOpacity: xrayOpacity
      });
    }

    function makeStdMat(hex, rough, metal, emHex, emInt) {
      return new THREE.MeshStandardMaterial({
        color: hex,
        roughness: rough != null ? rough : 0.4,
        metalness: metal != null ? metal : 0.6,
        emissive: emHex != null ? emHex : 0x000000,
        emissiveIntensity: emInt || 0
      });
    }

    function buildTube(pts, radius, hex, glowInt) {
      var curve = new THREE.CatmullRomCurve3(pts.map(function (p) { return new THREE.Vector3(p[0], p[1], p[2]); }));
      var geo = new THREE.TubeGeometry(curve, 28, radius, 10, false);
      var mat = makeStdMat(hex, 0.25, 0.85, hex, glowInt || 0.22);
      var m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      return { mesh: m, curve: curve };
    }

    /* ------------------------------------------------------------------
       ZONE 1: HOST MOTHERBOARD (-25 .. -11)
       ------------------------------------------------------------------ */
    var hostBoard = new THREE.Mesh(
      new THREE.BoxGeometry(15.5, 0.36, 16.5),
      new THREE.MeshStandardMaterial({ map: pcbTex, color: 0x94a3b8, roughness: 0.45, metalness: 0.45 })
    );
    hostBoard.position.set(-17.8, -0.1, -0.5);
    hostBoard.receiveShadow = true;
    scene.add(hostBoard);

    // 1A. Host CPU + Chiplets + Liftable IHS + io_uring Ring
    (function () {
      var g = regActor('cpu', new THREE.Group());
      g.position.set(-21.0, 0.1, -1.5);

      var socket = new THREE.Mesh(new THREE.BoxGeometry(5.0, 0.32, 5.0), makeStdMat(0x1e293b, 0.5, 0.7));
      socket.position.y = 0.16;
      socket.castShadow = true;
      g.add(socket);

      var pkg = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.22, 4.4), makeStdMat(0x0f766e, 0.4, 0.5));
      pkg.position.y = 0.42;
      g.add(pkg);

      // 4 Compute Chiplets + Central I/O Die
      var chipOffsets = [[-1.0, -1.0], [1.0, -1.0], [-1.0, 1.0], [1.0, 1.0]];
      chipOffsets.forEach(function (off) {
        var chip = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.26, 1.4), makeStdMat(0x1e3a8a, 0.2, 0.85, 0x38bdf8, 0.35));
        chip.position.set(off[0], 0.65, off[1]);
        g.add(chip);
      });
      var iod = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.28, 3.0), makeStdMat(0x312e81, 0.2, 0.85, 0x818cf8, 0.42));
      iod.position.set(0, 0.66, 0);
      g.add(iod);

      // VRM chokes beside CPU
      for (var v = -1.6; v <= 1.61; v += 0.8) {
        var choke = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.45, 0.55), makeStdMat(0x475569, 0.35, 0.85));
        choke.position.set(-3.1, 0.25, v);
        choke.castShadow = true;
        g.add(choke);
      }

      // Liftable Brushed Aluminum IHS Lid
      var ihs = new THREE.Mesh(
        new THREE.BoxGeometry(4.3, 0.26, 4.3),
        new THREE.MeshStandardMaterial({ map: metalTex, color: 0xcbd5e1, roughness: 0.26, metalness: 0.88 })
      );
      ihs.position.set(0, 1.02, 0);
      ihs.castShadow = true;
      g.add(ihs);
      liftables.push({ mesh: ihs, baseY: 1.02, deltaY: 3.8 });
      addXrayShell(ihs, 0.92, 0.16);

      // Spinning Floating io_uring Ring
      cpuHaloRing = new THREE.Mesh(
        new THREE.TorusGeometry(2.55, 0.07, 12, 48),
        makeStdMat(0x38bdf8, 0.2, 0.8, 0x38bdf8, 0.9)
      );
      cpuHaloRing.rotation.x = Math.PI / 2;
      cpuHaloRing.position.set(0, 1.75, 0);
      g.add(cpuHaloRing);
    })();

    // 1B. Twin DDR5 DIMMs + Holographic SQ1 / CQ1 Rings
    (function () {
      var g = regActor('ddr5', new THREE.Group());
      g.position.set(-15.8, 0.1, -5.2);

      [-1.0, 1.0].forEach(function (dz) {
        var dimm = new THREE.Mesh(
          new THREE.BoxGeometry(6.8, 1.5, 0.48),
          new THREE.MeshStandardMaterial({ map: metalTex, color: 0x334155, roughness: 0.3, metalness: 0.85 })
        );
        dimm.position.set(0, 0.85, dz);
        dimm.castShadow = true;
        g.add(dimm);
        addXrayShell(dimm, 0.95, 0.22);

        // Glowing DRAM chips inside
        for (var c = -2.7; c <= 2.71; c += 0.77) {
          var ic = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.75, 0.56), makeStdMat(0x0f172a, 0.25, 0.8, 0x60a5fa, 0.35));
          ic.position.set(c, 0.75, dz);
          g.add(ic);
        }
      });

      // Floating Circular SQ1 Ring (8 glowing cells) & CQ1 Ring
      for (var s = 0; s < 8; s++) {
        var ang = (s / 8) * Math.PI * 2;
        var sq = new THREE.Mesh(
          new THREE.BoxGeometry(0.45, 0.14, 0.45),
          makeStdMat(0x38bdf8, 0.2, 0.5, 0x38bdf8, s === 3 ? 1.1 : 0.28)
        );
        sq.position.set(-1.3 + Math.cos(ang) * 1.15, 2.35, Math.sin(ang) * 1.15);
        g.add(sq);
        sqSlots.push(sq);

        var cq = new THREE.Mesh(
          new THREE.BoxGeometry(0.42, 0.14, 0.42),
          makeStdMat(0x34d399, 0.2, 0.5, 0x34d399, s === 3 ? 0.9 : 0.22)
        );
        cq.position.set(1.5 + Math.cos(ang) * 1.05, 2.35, Math.sin(ang) * 1.05);
        g.add(cq);
        cqSlots.push(cq);
      }
    })();

    // 1C. Root Complex + Smoked-Glass IOMMU & 4-Level IOTLB Matrix
    (function () {
      var g = regActor('iommu', new THREE.Group());
      g.position.set(-12.2, 0.1, 2.8);

      var base = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.28, 3.8), makeStdMat(0x1e293b, 0.4, 0.75));
      base.position.y = 0.14;
      g.add(base);

      // 4 glowing IOTLB translation levels inside
      for (var lvl = 0; lvl < 4; lvl++) {
        var plate = new THREE.Mesh(
          new THREE.BoxGeometry(2.3 - lvl * 0.2, 0.1, 2.5 - lvl * 0.2),
          makeStdMat(0x06b6d4, 0.2, 0.6, 0x22d3ee, 0.45 + lvl * 0.12)
        );
        plate.position.y = 0.48 + lvl * 0.34;
        g.add(plate);
      }

      var glass = new THREE.Mesh(
        new THREE.BoxGeometry(3.1, 1.85, 3.4),
        new THREE.MeshStandardMaterial({ color: 0x22d3ee, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.26 })
      );
      glass.position.y = 1.08;
      g.add(glass);
      addXrayShell(glass, 0.26, 0.14);
    })();

    /* ------------------------------------------------------------------
       ZONE 2: PCIe GEN5 x4 LINK (-10.0 .. -2.5)
       ------------------------------------------------------------------ */
    (function () {
      var g = regActor('pcie', new THREE.Group());

      // Gold EDSFF/M.2 Connector Slot
      var slotBody = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.72, 7.6), makeStdMat(0x0f172a, 0.5, 0.5));
      slotBody.position.set(-3.2, 0.35, 0);
      slotBody.castShadow = true;
      g.add(slotBody);

      for (var p = -3.3; p <= 3.31; p += 0.48) {
        var pin = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.28, 0.2), makeStdMat(0xf59e0b, 0.2, 0.95, 0xd97706, 0.25));
        pin.position.set(-3.2, 0.56, p);
        g.add(pin);
      }

      // 4 TX + 4 RX Sculpted Differential Copper Tubes bridging Root Complex <-> Controller
      var zLanes = [-2.7, -1.8, -0.9, 0.0, 0.9, 1.8, 2.7, 3.4];
      zLanes.forEach(function (z, idx) {
        var col = idx < 4 ? 0x38bdf8 : 0xa78bfa;
        var tube = buildTube([
          [-10.4, 0.45, z * 0.65 + 0.5],
          [-6.8, 0.48, z * 0.85],
          [-3.1, 0.45, z]
        ], 0.075, col, 0.32);
        g.add(tube.mesh);
      });
    })();

    /* ------------------------------------------------------------------
       ZONE 3: NVMe eSSD PCB + BAR0 + CONTROLLER ASIC + PLP DRAM (-2.8 .. +24)
       ------------------------------------------------------------------ */
    var ssdBoard = new THREE.Mesh(
      new THREE.BoxGeometry(27.5, 0.36, 15.2),
      new THREE.MeshStandardMaterial({ map: pcbTex, color: 0x64748b, roughness: 0.42, metalness: 0.52 })
    );
    ssdBoard.position.set(11.0, -0.1, 0.0);
    ssdBoard.receiveShadow = true;
    scene.add(ssdBoard);

    // 3A. BAR0 MMIO Doorbell Monolith
    (function () {
      var g = regActor('bar0', new THREE.Group());
      g.position.set(-1.2, 0.1, -4.8);
      bar0Block = new THREE.Mesh(
        new THREE.BoxGeometry(2.3, 1.35, 2.0),
        makeStdMat(0xf59e0b, 0.25, 0.78, 0xf59e0b, 0.42)
      );
      bar0Block.position.y = 0.68;
      bar0Block.castShadow = true;
      g.add(bar0Block);
    })();

    // 3B. NVMe Controller ASIC + Finned Liftable Heatsink
    (function () {
      var g = regActor('asic', new THREE.Group());
      g.position.set(3.6, 0.1, -0.5);

      var sub = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.24, 5.8), makeStdMat(0x0f766e, 0.4, 0.5));
      sub.position.y = 0.12;
      g.add(sub);

      var dieSlab = new THREE.Mesh(new THREE.BoxGeometry(4.7, 0.22, 4.9), makeStdMat(0x0f172a, 0.18, 0.9));
      dieSlab.position.y = 0.34;
      g.add(dieSlab);

      // 3 Internal Functional Cores on ASIC Die
      asicCores.dma = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.24, 4.1), makeStdMat(0x0284c7, 0.2, 0.75, 0x38bdf8, 0.45));
      asicCores.dma.position.set(-1.45, 0.5, 0);
      g.add(asicCores.dma);

      asicCores.ftl = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.26, 2.1), makeStdMat(0x5b21b6, 0.2, 0.75, 0xa78bfa, 0.55));
      asicCores.ftl.position.set(0.65, 0.51, -1.0);
      g.add(asicCores.ftl);

      asicCores.gc = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.26, 1.7), makeStdMat(0x9f1239, 0.2, 0.75, 0xf43f5e, 0.35));
      asicCores.gc.position.set(0.65, 0.51, 1.2);
      g.add(asicCores.gc);

      // Liftable Finned Gunmetal Heatsink Lid
      var hsGroup = new THREE.Group();
      hsGroup.position.set(0, 1.05, 0);
      var hsBase = new THREE.Mesh(
        new THREE.BoxGeometry(5.4, 0.24, 5.6),
        new THREE.MeshStandardMaterial({ map: metalTex, color: 0x94a3b8, roughness: 0.28, metalness: 0.88, transparent: true, opacity: 0.92 })
      );
      hsGroup.add(hsBase);
      for (var f = -2.4; f <= 2.41; f += 0.6) {
        var fin = new THREE.Mesh(
          new THREE.BoxGeometry(5.2, 0.62, 0.16),
          new THREE.MeshStandardMaterial({ map: metalTex, color: 0xcbd5e1, roughness: 0.25, metalness: 0.9, transparent: true, opacity: 0.92 })
        );
        fin.position.set(0, 0.42, f);
        fin.castShadow = true;
        hsGroup.add(fin);
        addXrayShell(fin, 0.92, 0.14);
      }
      addXrayShell(hsBase, 0.92, 0.14);
      g.add(hsGroup);
      liftables.push({ mesh: hsGroup, baseY: 1.05, deltaY: 4.5 });
    })();

    // 3C. Controller DRAM (Write Buffer & L2P) + 6 Tantalum PLP Hold-Up Capacitors
    (function () {
      var g = regActor('dramPlp', new THREE.Group());
      g.position.set(3.6, 0.1, 5.6);

      var dramPkg = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.28, 2.4), makeStdMat(0x1e293b, 0.3, 0.75));
      dramPkg.position.set(-0.9, 0.14, -0.9);
      dramPkg.castShadow = true;
      g.add(dramPkg);

      for (var wIdx = 0; wIdx < 6; wIdx++) {
        var wc = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.18, 0.9), makeStdMat(0xf59e0b, 0.2, 0.5, 0xfbbf24, 0.5));
        wc.position.set(-2.55 + wIdx * 0.66, 0.34, -0.9);
        g.add(wc);
        wbufCells.push(wc);
      }

      // 6 Machined Amber-Gold Cylindrical Tantalum PLP Capacitors
      for (var k = 0; k < 6; k++) {
        var cx = -2.4 + k * 0.96;
        var cap = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 1.35, 20), makeStdMat(0xd97706, 0.24, 0.85, 0xfbbf24, 0.2));
        cap.position.set(cx, 0.68, 1.15);
        cap.castShadow = true;
        g.add(cap);

        var ring = new THREE.Mesh(new THREE.TorusGeometry(0.37, 0.045, 8, 24), makeStdMat(0x38bdf8, 0.2, 0.6, 0x38bdf8, 0.75));
        ring.rotation.x = Math.PI / 2;
        ring.position.set(cx, 1.15, 1.15);
        g.add(ring);
      }
    })();

    // 3D. LDPC Hardware ECC Core
    (function () {
      var g = regActor('ldpc', new THREE.Group());
      g.position.set(8.2, 0.1, -0.5);

      var base = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.38, 4.4), makeStdMat(0x064e3b, 0.3, 0.75, 0x10b981, 0.35));
      base.position.y = 0.2;
      base.castShadow = true;
      g.add(base);

      // Parity Matrix Nodes
      for (var r = -1.3; r <= 1.31; r += 0.65) {
        for (var c = -0.7; c <= 0.71; c += 0.7) {
          var nd = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.24, 0.38), makeStdMat(0x34d399, 0.2, 0.6, 0x34d399, 0.65));
          nd.position.set(c, 0.5, r);
          g.add(nd);
        }
      }
    })();

    /* ------------------------------------------------------------------
       ZONE 4: ONFI 5.1 BUS + MACRO 3D NAND ARRAY (4 DIES x 2 PLANES x 3 BLKS x 8 WLs)
       ------------------------------------------------------------------ */
    (function () {
      var gOnfi = regActor('onfi', new THREE.Group());
      var dieZs = [-4.2, -1.4, 1.4, 4.2];
      dieZs.forEach(function (dz) {
        var t = buildTube([
          [9.5, 0.35, dz * 0.35],
          [12.2, 0.42, dz * 0.78],
          [15.0, 0.35, dz]
        ], 0.085, 0x2dd4bf, 0.35);
        gOnfi.add(t.mesh);
      });
    })();

    (function () {
      var gNand = regActor('nand', new THREE.Group());
      var dieZs = [-4.2, -1.4, 1.4, 4.2];

      dieZs.forEach(function (dz, dIdx) {
        var dieGrp = new THREE.Group();
        dieGrp.position.set(19.0, 0.1, dz);
        gNand.add(dieGrp);

        // Die Silicon Substrate
        var dieSub = new THREE.Mesh(new THREE.BoxGeometry(8.0, 0.18, 2.35), makeStdMat(0x0f172a, 0.35, 0.8));
        dieSub.position.y = 0.09;
        dieSub.receiveShadow = true;
        dieGrp.add(dieSub);

        // Copper Page Buffer along left edge of Die
        var pbuf = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.28, 2.05), makeStdMat(0xd97706, 0.25, 0.9, 0xf59e0b, 0.3));
        pbuf.position.set(-3.55, 0.26, 0);
        dieGrp.add(pbuf);

        // R/B# Ready/Busy LED
        var ledMat = makeStdMat(0x10b981, 0.2, 0.5, 0x10b981, 0.85);
        var led = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 12), ledMat);
        led.position.set(-3.55, 0.55, -0.88);
        dieGrp.add(led);
        dieRbLeds.push({ die: dIdx, mat: ledMat });

        // Channel Hole Pillar Glow Material per Die
        var chMat = makeStdMat(0x38bdf8, 0.2, 0.4, 0x38bdf8, 0.2);
        dieChannelPillars.push({ die: dIdx, mat: chMat });

        // 2 Planes per Die (z = -0.52, +0.52) x 3 Block Towers per Plane x 8 WLs per Block
        [-0.52, 0.52].forEach(function (pz, plIdx) {
          for (var blkIdx = 0; blkIdx < 3; blkIdx++) {
            var bx = -2.1 + blkIdx * 2.15;

            // Vertical 3D Channel-Hole Pillars running through the Block Tower
            [-0.5, 0.5].forEach(function (cxOff) {
              var pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.15, 8), chMat);
              pillar.position.set(bx + cxOff, 1.2, pz);
              dieGrp.add(pillar);
            });

            // Overhead Copper Bitline Strap
            var bitline = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.05, 0.14), makeStdMat(0xf59e0b, 0.25, 0.9));
            bitline.position.set(bx, 2.28, pz);
            dieGrp.add(bitline);

            // 8 Stepped Wordlines (WL 0..7)
            for (var wl = 0; wl < 8; wl++) {
              var wlMat = makeStdMat(0x1e293b, 0.3, 0.65, 0x0f172a, 0.12);
              wlMat.transparent = true;
              wlMat.opacity = 0.88;
              var wMesh = new THREE.Mesh(new THREE.BoxGeometry(1.65 - wl * 0.04, 0.13, 0.72), wlMat);
              wMesh.position.set(bx, 0.34 + wl * 0.22, pz);
              dieGrp.add(wMesh);

              nandCells.push({
                die: dIdx, plane: plIdx, blk: blkIdx, wl: wl,
                mesh: wMesh, mat: wlMat
              });
            }
          }
        });

        // Liftable Smoked-Glass / Epoxy NAND Package Lid
        var lid = new THREE.Mesh(
          new THREE.BoxGeometry(8.2, 0.2, 2.45),
          new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.18, metalness: 0.4, transparent: true, opacity: 0.34 })
        );
        lid.position.set(0, 2.62, 0);
        dieGrp.add(lid);
        liftables.push({ mesh: lid, baseY: 2.62, deltaY: 3.2 });
        addXrayShell(lid, 0.34, 0.12);
      });
    })();

    /* ------------------------------------------------------------------
       ANIMATED FIBER-OPTIC DATA PACKET PIPELINE
       ------------------------------------------------------------------ */
    function rebuildBeams(beamsDef) {
      if (activeBeamSystem) {
        scene.remove(activeBeamSystem.group);
        activeBeamSystem = null;
      }
      if (!beamsDef || !beamsDef.length) return;

      var grp = new THREE.Group();
      var runners = [];

      beamsDef.forEach(function (b, idx) {
        var col = new THREE.Color(b.color || '#38BDF8');
        var p0 = new THREE.Vector3(b.from[0], b.from[1], b.from[2]);
        var p2 = new THREE.Vector3(b.to[0], b.to[1], b.to[2]);
        var mid = p0.clone().lerp(p2, 0.5);
        mid.y += Math.max(1.2, p0.distanceTo(p2) * 0.14);
        var curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);

        // Luminous guiding spline tube
        var tubeGeo = new THREE.TubeGeometry(curve, 36, 0.065, 8, false);
        var tubeMat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.48 });
        grp.add(new THREE.Mesh(tubeGeo, tubeMat));

        // 3 Staggered glowing energy packets + halo sprites per beam
        for (var k = 0; k < 3; k++) {
          var head = new THREE.Mesh(
            new THREE.SphereGeometry(0.24, 14, 14),
            new THREE.MeshBasicMaterial({ color: 0xffffff })
          );
          var halo = new THREE.Sprite(new THREE.SpriteMaterial({
            map: glowTex,
            color: col,
            transparent: true,
            opacity: 0.92,
            blending: THREE.AdditiveBlending,
            depthWrite: false
          }));
          halo.scale.set(1.9, 1.9, 1.9);
          head.add(halo);
          grp.add(head);
          runners.push({
            curve: curve,
            mesh: head,
            color: col,
            phase: k / 3,
            speed: b.speed || 1.4,
            isPrimary: idx === 0 && k === 0
          });
        }
      });

      scene.add(grp);
      activeBeamSystem = { group: grp, runners: runners };
    }

    /* ------------------------------------------------------------------
       FLOATING 3D ACTOR CALLOUT PINS
       ------------------------------------------------------------------ */
    var anchorDom = {};
    if (labelsHost) {
      Object.keys(data.anchors).forEach(function (aid) {
        var anc = data.anchors[aid];
        var el = document.createElement('div');
        el.className = 'c-pin';
        el.style.setProperty('--pin-c', anc.color);
        el.innerHTML =
          '<span class="c-pin-dot"></span>' +
          '<span class="c-pin-txt"><strong>' + anc.label + '</strong><small>' + anc.sub + '</small></span>';
        el.addEventListener('click', function () {
          focusActor(aid);
        });
        labelsHost.appendChild(el);
        anchorDom[aid] = { el: el, pos: new THREE.Vector3(anc.pos[0], anc.pos[1], anc.pos[2]) };
      });
    }

    /* ------------------------------------------------------------------
       STAGE CONTROLLER STATE & PLAYBACK
       ------------------------------------------------------------------ */
    var rt = {
      journeyId: 'write',
      stageIdx: 0,
      playing: true,
      speed: 1,
      autoCam: true,
      xray: false,
      labels: true,
      explode: 0.25,
      targetCamPos: new THREE.Vector3(-27.5, 9.5, 11.5),
      targetCamLook: new THREE.Vector3(-20.0, 1.2, -2.0),
      userGrabbedCam: false,
      stageTimer: 0,
      frameCount: 0,
      onStageChange: typeof opts.onStageChange === 'function' ? opts.onStageChange : null,
      onCameraRelease: typeof opts.onCameraRelease === 'function' ? opts.onCameraRelease : null
    };

    controls.addEventListener('start', function () {
      if (rt.autoCam) {
        rt.autoCam = false;
        rt.userGrabbedCam = true;
        if (rt.onCameraRelease) rt.onCameraRelease(false);
      }
    });

    function getJourney() {
      for (var i = 0; i < data.journeys.length; i++) {
        if (data.journeys[i].id === rt.journeyId) return data.journeys[i];
      }
      return data.journeys[0];
    }

    function applyXrayState() {
      xrayShells.forEach(function (it) {
        it.mesh.material.opacity = rt.xray ? it.xrayOpacity : it.solidOpacity;
        it.mesh.material.wireframe = !!rt.xray && it.mesh.geometry && it.mesh.geometry.type === 'BoxGeometry';
      });
    }

    function applyExplodeState() {
      liftables.forEach(function (l) {
        l.mesh.position.y = l.baseY + l.deltaY * rt.explode;
      });
    }

    function setActorEmissiveBoost(activeIds) {
      var activeMap = {};
      (activeIds || []).forEach(function (id) { activeMap[id] = true; });
      Object.keys(anchorDom).forEach(function (aid) {
        var el = anchorDom[aid].el;
        el.classList.toggle('is-active', !!activeMap[aid]);
        el.classList.toggle('is-dim', !activeMap[aid]);
      });

      if (bar0Block) {
        bar0Block.material.emissiveIntensity = activeMap.bar0 ? 1.45 : 0.28;
      }
      if (asicCores.dma) asicCores.dma.material.emissiveIntensity = activeMap.asic ? 0.95 : 0.3;
      if (asicCores.ftl) asicCores.ftl.material.emissiveIntensity = activeMap.asic ? 1.05 : 0.35;
      if (asicCores.gc) asicCores.gc.material.emissiveIntensity = activeMap.nand && rt.journeyId === 'fdp-gc' ? 1.25 : 0.28;
    }

    function applyNandOp(op, timeSec) {
      op = op || { mode: 'idle' };
      var pulse = 0.5 + 0.5 * Math.sin(timeSec * 5.2);

      dieRbLeds.forEach(function (l) {
        var isTarget = !op.dies || op.dies.indexOf(l.die) !== -1;
        if (op.mode === 'program' && isTarget) {
          l.mat.color.setHex(0xf59e0b);
          l.mat.emissive.setHex(0xf59e0b);
          l.mat.emissiveIntensity = 0.8 + pulse * 0.7;
        } else if (op.mode === 'conv-gc-storm' && l.die === 3) {
          l.mat.color.setHex(0xf43f5e);
          l.mat.emissive.setHex(0xf43f5e);
          l.mat.emissiveIntensity = 1.2;
        } else {
          l.mat.color.setHex(0x10b981);
          l.mat.emissive.setHex(0x10b981);
          l.mat.emissiveIntensity = 0.65;
        }
      });

      dieChannelPillars.forEach(function (c) {
        var isTarget = !op.dies || op.dies.indexOf(c.die) !== -1;
        if ((op.mode === 'program' || op.mode === 'sense' || op.mode === 'load') && isTarget) {
          c.mat.color.set(op.color || '#10B981');
          c.mat.emissive.set(op.color || '#10B981');
          c.mat.emissiveIntensity = 0.5 + pulse * 1.1;
        } else {
          c.mat.color.setHex(0x38bdf8);
          c.mat.emissive.setHex(0x38bdf8);
          c.mat.emissiveIntensity = 0.14;
        }
      });

      for (var i = 0; i < nandCells.length; i++) {
        var cell = nandCells[i];
        var m = cell.mat;
        var dMatch = op.dies && op.dies.indexOf(cell.die) !== -1;

        if (op.mode === 'program' || op.mode === 'load') {
          if (dMatch && cell.plane === op.plane && cell.blk === op.blk && cell.wl <= op.wl) {
            var isHead = cell.wl === op.wl;
            m.color.set(op.color || '#10B981');
            m.emissive.set(op.color || '#10B981');
            m.emissiveIntensity = isHead ? (0.85 + pulse * 0.75) : 0.42;
          } else {
            m.color.setHex(0x1e293b);
            m.emissive.setHex(0x0f172a);
            m.emissiveIntensity = 0.1;
          }
        } else if (op.mode === 'sense') {
          if (dMatch && cell.plane === op.plane && cell.blk === op.blk && cell.wl === op.wl) {
            m.color.set(op.color || '#22D3EE');
            m.emissive.set(op.color || '#22D3EE');
            m.emissiveIntensity = 0.9 + pulse * 0.85;
          } else if (cell.wl < 4 && cell.blk === 0) {
            m.color.setHex(0x334155);
            m.emissive.setHex(0x1e293b);
            m.emissiveIntensity = 0.18;
          } else {
            m.color.setHex(0x1e293b);
            m.emissive.setHex(0x0f172a);
            m.emissiveIntensity = 0.08;
          }
        } else if (op.mode === 'fdp-segregated') {
          if (cell.die === 0 && cell.blk === 0) {
            m.color.setHex(0xf43f5e); m.emissive.setHex(0xf43f5e); m.emissiveIntensity = 0.55;
          } else if (cell.die === 1 && cell.blk === 0) {
            m.color.setHex(0xf59e0b); m.emissive.setHex(0xf59e0b); m.emissiveIntensity = 0.52;
          } else if (cell.die === 2 && cell.blk === 0) {
            m.color.setHex(0x3b82f6); m.emissive.setHex(0x3b82f6); m.emissiveIntensity = 0.52;
          } else {
            m.color.setHex(0x1e293b); m.emissive.setHex(0x0f172a); m.emissiveIntensity = 0.1;
          }
        } else if (op.mode === 'conv-mixed' || op.mode === 'conv-gc-storm') {
          if (cell.die === 3 && cell.blk === 0) {
            var isInvalidHole = cell.wl % 2 === 1;
            var isBlueCold = cell.wl === 0 || cell.wl === 4;
            if (isInvalidHole) {
              m.color.setHex(0x090d16); m.emissive.setHex(0x000000); m.emissiveIntensity = 0.0;
            } else if (isBlueCold) {
              m.color.setHex(op.mode === 'conv-gc-storm' ? 0xf43f5e : 0x3b82f6);
              m.emissive.setHex(op.mode === 'conv-gc-storm' ? 0xf43f5e : 0x3b82f6);
              m.emissiveIntensity = op.mode === 'conv-gc-storm' ? (0.7 + pulse * 0.8) : 0.6;
            } else {
              m.color.setHex(0xf59e0b); m.emissive.setHex(0xf59e0b); m.emissiveIntensity = 0.6;
            }
          } else {
            m.color.setHex(0x1e293b); m.emissive.setHex(0x0f172a); m.emissiveIntensity = 0.1;
          }
        } else if (op.mode === 'fdp-zero-erase') {
          if (cell.die === 0 && cell.blk === 0) {
            m.color.setHex(0x34d399); m.emissive.setHex(0x34d399); m.emissiveIntensity = 0.25 + pulse * 0.55;
          } else if (cell.die === 1 && cell.blk === 0) {
            m.color.setHex(0xf59e0b); m.emissive.setHex(0xf59e0b); m.emissiveIntensity = 0.52;
          } else if (cell.die === 2 && cell.blk === 0) {
            m.color.setHex(0x3b82f6); m.emissive.setHex(0x3b82f6); m.emissiveIntensity = 0.52;
          } else {
            m.color.setHex(0x1e293b); m.emissive.setHex(0x0f172a); m.emissiveIntensity = 0.1;
          }
        } else {
          m.color.setHex(0x1e293b);
          m.emissive.setHex(0x0f172a);
          m.emissiveIntensity = 0.12;
        }
      }
    }

    function setCameraGoal(px, py, pz, lx, ly, lz, instant) {
      var cw = container.clientWidth || w;
      var ch = container.clientHeight || h;
      var aspect = cw / ch;
      if (aspect < 0.75) {
        // Portrait phones reserve bottom ~38% for HUD card + dock: widen offset & shift look target down
        var dx = px - lx;
        var dy = py - ly;
        var dz = pz - lz;
        rt.targetCamLook.set(lx, ly - 2.2, lz);
        rt.targetCamPos.set(lx + dx * 1.32, Math.max(8.5, ly + dy * 1.28 + 1.8), lz + dz * 1.32);
      } else {
        rt.targetCamLook.set(lx, ly, lz);
        rt.targetCamPos.set(px, py, pz);
      }
      if (instant) {
        camera.position.copy(rt.targetCamPos);
        controls.target.copy(rt.targetCamLook);
        controls.update();
      }
    }

    function applyStage(idx, instant) {
      var j = getJourney();
      var clamped = Math.max(0, Math.min(j.stages.length - 1, idx));
      rt.stageIdx = clamped;
      rt.stageTimer = 0;
      var st = j.stages[clamped];

      setCameraGoal(
        st.camPos[0], st.camPos[1], st.camPos[2],
        st.camTarget[0], st.camTarget[1], st.camTarget[2],
        !!instant || rt.frameCount === 0
      );
      rt.autoCam = true;
      rt.userGrabbedCam = false;
      if (rt.onCameraRelease) rt.onCameraRelease(true);

      rebuildBeams(st.beams);
      setActorEmissiveBoost(st.activeActors);
      if (rt.onStageChange) rt.onStageChange(j, st, clamped);
    }

    function focusActor(aid) {
      var anc = data.anchors[aid];
      if (!anc) return;
      rt.autoCam = true;
      setCameraGoal(anc.pos[0] - 4.0, 9.2, anc.pos[2] + 10.5, anc.pos[0], 1.2, anc.pos[2], false);
    }

    /* ------------------------------------------------------------------
       MAIN RENDER LOOP (60 FPS ANIMATION & CAMERA INTERPOLATION)
       ------------------------------------------------------------------ */
    var lastTime = performance.now();
    var rafId = 0;

    function animate(now) {
      rafId = window.requestAnimationFrame(animate);
      var dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      var tSec = now * 0.001;

      // Spin io_uring halo ring
      if (cpuHaloRing) cpuHaloRing.rotation.z += dt * 0.85;

      // Animate glowing fiber-optic data packets + roving light
      if (activeBeamSystem) {
        activeBeamSystem.runners.forEach(function (r) {
          r.phase = (r.phase + dt * 0.45 * r.speed * rt.speed) % 1;
          var pos = r.curve.getPoint(r.phase);
          r.mesh.position.copy(pos);
          if (r.isPrimary) {
            packetLight.position.set(pos.x, pos.y + 1.4, pos.z);
            packetLight.color.copy(r.color);
          }
        });
      }

      // Live NAND physical illumination
      var curStage = getJourney().stages[rt.stageIdx];
      applyNandOp(curStage ? curStage.nandOp : null, tSec);

      // Smooth Auto-Camera Flythrough
      if (rt.autoCam) {
        var lerpFactor = 1 - Math.exp(-3.4 * dt);
        camera.position.lerp(rt.targetCamPos, lerpFactor);
        controls.target.lerp(rt.targetCamLook, lerpFactor);
      }
      controls.update();

      // Auto-advance stages gently while playing
      if (rt.playing) {
        rt.stageTimer += dt * rt.speed;
        if (rt.stageTimer >= 4.2) {
          var j = getJourney();
          var nextIdx = (rt.stageIdx + 1) % j.stages.length;
          applyStage(nextIdx);
        }
      }

      renderer.render(scene, camera);
      rt.frameCount += 1;

      // Project 3D Floating Actor Callouts onto viewport
      if (labelsHost) {
        labelsHost.hidden = !rt.labels;
        if (rt.labels) {
          var cw = container.clientWidth || w;
          var ch = container.clientHeight || h;
          Object.keys(anchorDom).forEach(function (aid) {
            var item = anchorDom[aid];
            var p = item.pos.clone().project(camera);
            var visible = p.z > -1 && p.z < 1 && p.x >= -1.05 && p.x <= 1.05 && p.y >= -1.05 && p.y <= 1.05;
            item.el.style.display = visible ? '' : 'none';
            if (visible) {
              var sx = (p.x * 0.5 + 0.5) * cw;
              var sy = (-p.y * 0.5 + 0.5) * ch;
              item.el.style.transform = 'translate(' + sx.toFixed(1) + 'px,' + sy.toFixed(1) + 'px) translate(-50%,-100%)';
            }
          });
        }
      }
    }

    function onResize() {
      if (!container) return;
      var nw = container.clientWidth || 1280;
      var nh = container.clientHeight || 720;
      var aspect = nw / nh;
      camera.fov = aspect < 0.75 ? 60 : (aspect < 0.9 ? 54 : 38);
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
      applyStage(rt.stageIdx, false);
    }
    window.addEventListener('resize', onResize);

    // Boot initial visual states cleanly
    applyExplodeState();
    applyXrayState();
    applyStage(0);
    rafId = window.requestAnimationFrame(animate);

    return {
      setJourney: function (id, startStage, instant) {
        rt.journeyId = id || 'write';
        applyStage(startStage || 0, !!instant || rt.frameCount === 0);
      },
      setStage: function (idx, instant) {
        applyStage(idx, !!instant);
      },
      step: function (delta) {
        var j = getJourney();
        var next = (rt.stageIdx + delta + j.stages.length) % j.stages.length;
        applyStage(next, false);
      },
      play: function () { rt.playing = true; rt.stageTimer = 0; },
      pause: function () { rt.playing = false; },
      setPlaying: function (flag) { rt.playing = !!flag; rt.stageTimer = 0; },
      setSpeed: function (spd) { rt.speed = Number(spd) || 1; },
      setExplode: function (val) { rt.explode = Math.max(0, Math.min(1, Number(val) || 0)); applyExplodeState(); },
      setXray: function (flag) { rt.xray = !!flag; applyXrayState(); },
      setLabels: function (flag) { rt.labels = !!flag; },
      setAutoCam: function (flag) { rt.autoCam = !!flag; if (rt.autoCam) applyStage(rt.stageIdx, false); },
      resetCamera: function () {
        rt.autoCam = true;
        setCameraGoal(-0.5, 25.5, 42.5, -0.5, 0.8, 0.0, false);
      },
      getState: function () {
        var j = getJourney();
        return {
          journeyId: rt.journeyId,
          stageIdx: rt.stageIdx,
          stageCount: j.stages.length,
          stageId: j.stages[rt.stageIdx].id,
          playing: rt.playing,
          speed: rt.speed,
          explode: rt.explode,
          xray: rt.xray,
          labels: rt.labels,
          autoCam: rt.autoCam,
          frameCount: rt.frameCount
        };
      },
      destroy: function () {
        window.cancelAnimationFrame(rafId);
        window.removeEventListener('resize', onResize);
        renderer.dispose();
      }
    };
  }

  window.IOPATH_CINEMA_ENGINE = { create: create };
})();
