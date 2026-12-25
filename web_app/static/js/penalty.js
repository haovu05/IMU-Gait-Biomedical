/**
 * Tab 2: PENALTY SHOWDOWN — 3D Low-Poly Stylized Three.js Game
 * 100% Offline procedural geometry & textures, capped pixelRatio <= 1.5 for 60 FPS.
 */
(function () {
  const GOAL_W = 7.4;
  const GOAL_H = 2.6;
  const GOAL_D = 2.3;
  const PENALTY_Z = 11.2;
  const BALL_R = 0.23;

  // 5 Target Zones on the goal mouth
  const TARGET_ZONES = [
    { id: "TL", label: "TRÊN TRÁI", x: -2.45, y: 1.92 },
    { id: "TR", label: "TRÊN PHẢI", x: 2.45, y: 1.92 },
    { id: "C",  label: "GIỮA",      x: 0.0,   y: 1.32 },
    { id: "BL", label: "DƯỚI TRÁI", x: -2.45, y: 0.62 },
    { id: "BR", label: "DƯỚI PHẢI", x: 2.45, y: 0.62 },
  ];

  class PenaltyShowdownGame {
    constructor() {
      this.active = false;
      this.initialized = false;

      // Match settings
      this.difficulty = "medium"; // easy | medium | hard
      this.legSide = "right";     // right | left
      this.invertDir = false;

      // Match state (5 shots)
      this.totalShots = 5;
      this.shotIndex = 0;
      this.goals = 0;
      this.maxKmh = 0;
      this.history = [];

      // Shot state machine: READY | FLYING | RESULT | FINISHED
      this.phase = "READY";
      this.resultTimer = 0;
      this.slowMoTimer = 0;
      this.hitstopTimer = 0;
      this.shakeTimer = 0;
      this.shakeAmp = 0;

      // Phase 1 & 2: Charge/Run-up + Aim
      this.runupCharge = 0;       // 0..100 from marching/tapping M
      this.comboMult = 1.0;       // 1.0 .. 1.35 accuracy & speed bonus
      this.aimX = 0;              // -1 (left) .. +1 (right)
      this.aimHigh = true;        // toggles high/low with Up arrow or power
      this.spaceCharging = false;
      this.spacePower = 0;        // 0..100 while holding Space in Mock Mode
      this.spaceDir = 1;
      this.lastStepCount = 0;

      // Ball physics
      this.ballPos = null;
      this.ballVel = null;
      this.ballSpin = null;
      this.ballActive = false;
      this.ballOutcome = null;    // null | GOAL | SAVE | POST | MISS

      // Goalkeeper dive state
      this.gkTargetX = 0;
      this.gkTargetY = 0;
      this.gkDiveDir = 0; // -1 left, 0 center, +1 right
      this.gkDiveProg = 0;
      this.gkDiving = false;
      this.gkReactDelay = 0;

      // Three.js objects
      this.renderer = null;
      this.scene = null;
      this.camera = null;
      this.ballMesh = null;
      this.gkGroup = null;
      this.gkParts = {};
      this.netBack = null;
      this.netBasePos = null;
      this.netVel = null;
      this.targetMeshes = [];
      this.reticleMesh = null;
      this.trailPoints = [];
      this.trailMeshes = [];
      this.confetti = [];
      this.flashes = [];
      this.clockTime = 0;
      this.lastFrameTime = 0;
    }

    init() {
      this._bindUI();
      this._initThree();
      this.resetMatch();
      this.initialized = true;
      this.lastFrameTime = performance.now();
      requestAnimationFrame((t) => this._loop(t));
    }

    setActive(isActive) {
      this.active = isActive;
      if (isActive && this.renderer) {
        this._resize();
      }
    }

    _bindUI() {
      const diffEl = document.getElementById("pen-difficulty");
      diffEl.addEventListener("change", () => {
        this.difficulty = diffEl.value;
      });

      const legR = document.getElementById("pen-leg-right");
      const legL = document.getElementById("pen-leg-left");
      legR.addEventListener("click", () => {
        this.legSide = "right";
        legR.classList.add("active");
        legL.classList.remove("active");
      });
      legL.addEventListener("click", () => {
        this.legSide = "left";
        legL.classList.add("active");
        legR.classList.remove("active");
      });

      const invBtn = document.getElementById("pen-invert-btn");
      invBtn.addEventListener("click", () => {
        this.invertDir = !this.invertDir;
        invBtn.textContent = `⇄ Đảo chiều hướng: ${this.invertDir ? "Bật" : "Tắt"}`;
        invBtn.classList.toggle("btn-primary", this.invertDir);
        invBtn.classList.toggle("btn-secondary", !this.invertDir);
      });

      document.getElementById("pen-restart-btn").addEventListener("click", () => this.resetMatch());
      document.getElementById("pen-play-again").addEventListener("click", () => this.resetMatch());
      window.addEventListener("resize", () => {
        if (this.active) this._resize();
      });
    }

    // ==================== THREE.JS SCENE BUILDER ====================
    _initThree() {
      const THREE = window.THREE;
      if (!THREE) return;

      const canvas = document.getElementById("penalty-canvas");
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      this.renderer.setClearColor(0x050914, 1);

      this.scene = new THREE.Scene();
      this.scene.fog = new THREE.FogExp2(0x070d1c, 0.015);

      this.camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.2, 160);
      this.camera.position.set(0, 2.55, PENALTY_Z + 4.9);
      this.camera.lookAt(0, 1.35, 0);

      // Lighting (Optimized, no expensive shadow maps)
      this.scene.add(new THREE.AmbientLight(0x8aa8d8, 0.72));
      const hemi = new THREE.HemisphereLight(0xbcd8ff, 0x10331c, 0.55);
      this.scene.add(hemi);

      const dirLight = new THREE.DirectionalLight(0xfff5e4, 0.95);
      dirLight.position.set(12, 22, 18);
      this.scene.add(dirLight);

      const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.55);
      rimLight.position.set(-14, 10, -10);
      this.scene.add(rimLight);

      this._buildPitch();
      this._buildStadiumAndLights();
      this._buildGoalAndNet();
      this._buildTargetZones();
      this._buildGoalkeeper();
      this._buildBallAndTrail();

      this._resize();
    }

    _resize() {
      const wrap = document.getElementById("penalty-stage-wrap");
      if (!wrap || !this.renderer || !this.camera) return;
      const w = Math.max(320, wrap.clientWidth);
      const h = Math.max(240, wrap.clientHeight);
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }

    _buildPitch() {
      const THREE = window.THREE;
      // Procedural 2-tone striped grass texture
      const c = document.createElement("canvas");
      c.width = 512;
      c.height = 512;
      const g = c.getContext("2d");
      const stripes = 12;
      const sh = c.height / stripes;
      for (let i = 0; i < stripes; i++) {
        g.fillStyle = i % 2 === 0 ? "#14532d" : "#166534";
        g.fillRect(0, i * sh, c.width, sh);
      }
      // Subtle grass grain
      g.fillStyle = "rgba(255,255,255,0.03)";
      for (let i = 0; i < 600; i++) {
        g.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
      }
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(3, 3);

      const pitch = new THREE.Mesh(
        new THREE.PlaneGeometry(76, 66),
        new THREE.MeshLambertMaterial({ map: tex })
      );
      pitch.rotation.x = -Math.PI / 2;
      pitch.position.set(0, 0, 12);
      this.scene.add(pitch);

      // Crisp white pitch markings
      const lineMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
      const addLine = (w, d, x, z) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), lineMat);
        m.rotation.x = -Math.PI / 2;
        m.position.set(x, 0.015, z);
        this.scene.add(m);
      };

      // Goal line
      addLine(52, 0.14, 0, 0);
      // 6-yard box
      addLine(14, 0.12, 0, 5.5);
      addLine(0.12, 5.5, -7, 2.75);
      addLine(0.12, 5.5, 7, 2.75);
      // 18-yard penalty box
      addLine(30, 0.14, 0, 16.5);
      addLine(0.14, 16.5, -15, 8.25);
      addLine(0.14, 16.5, 15, 8.25);

      // Penalty spot
      const spot = new THREE.Mesh(new THREE.CircleGeometry(0.18, 16), lineMat);
      spot.rotation.x = -Math.PI / 2;
      spot.position.set(0, 0.02, PENALTY_Z);
      this.scene.add(spot);

      // Penalty arc
      const arcGeo = new THREE.RingGeometry(8.9, 9.04, 32, 1, Math.PI * 0.22, Math.PI * 0.56);
      const arc = new THREE.Mesh(arcGeo, lineMat);
      arc.rotation.x = -Math.PI / 2;
      arc.position.set(0, 0.018, PENALTY_Z);
      this.scene.add(arc);
    }

    _buildStadiumAndLights() {
      const THREE = window.THREE;
      // Multi-tier Low-Poly stands behind and beside goal
      const tierColors = [0x111a2e, 0x17243d, 0x1e2e4f, 0x24365c];
      const buildStand = (width, x, z, rotY) => {
        const grp = new THREE.Group();
        for (let t = 0; t < 4; t++) {
          const step = new THREE.Mesh(
            new THREE.BoxGeometry(width, 1.8, 2.4),
            new THREE.MeshLambertMaterial({ color: tierColors[t] })
          );
          step.position.set(0, 0.9 + t * 1.75, -t * 2.1);
          grp.add(step);

          // Low-poly colored crowd blocks
          const crowdCols = [0x38bdf8, 0xf59e0b, 0xef4444, 0x10b981, 0xe2e8f0, 0xa855f7];
          const count = Math.floor(width / 2.2);
          for (let i = 0; i < count; i++) {
            const cMesh = new THREE.Mesh(
              new THREE.BoxGeometry(0.75, 0.85, 0.65),
              new THREE.MeshLambertMaterial({ color: crowdCols[(i * 7 + t * 3) % crowdCols.length] })
            );
            cMesh.position.set(-width / 2 + 1.1 + i * 2.2 + (t % 2) * 0.6, 2.0 + t * 1.75, -t * 2.1 + 0.35);
            grp.add(cMesh);
          }
        }
        // Advertising boards
        const board = new THREE.Mesh(
          new THREE.BoxGeometry(width, 1.0, 0.25),
          new THREE.MeshBasicMaterial({ color: 0x0ea5e9 })
        );
        board.position.set(0, 0.5, 1.45);
        grp.add(board);

        grp.position.set(x, 0, z);
        grp.rotation.y = rotY;
        this.scene.add(grp);
      };

      buildStand(56, 0, -9.5, 0);
      buildStand(40, -29, 7, Math.PI / 2);
      buildStand(40, 29, 7, -Math.PI / 2);

      // 4 Stadium Floodlight Towers with glowing halos
      const towerPositions = [
        [-25, -13], [25, -13],
        [-27, 22],  [27, 22],
      ];
      const poleMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
      const lampMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 });
      const glowMat = new THREE.MeshBasicMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      });

      towerPositions.forEach(([tx, tz]) => {
        const tower = new THREE.Group();
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.55, 22, 6), poleMat);
        pole.position.y = 11;
        tower.add(pole);

        const head = new THREE.Mesh(new THREE.BoxGeometry(4.2, 1.8, 0.7), poleMat);
        head.position.set(0, 22, 0);
        head.lookAt(0, 2, 6);
        tower.add(head);

        const bulbs = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 1.4), lampMat);
        bulbs.position.set(0, 0, 0.38);
        head.add(bulbs);

        // Soft volumetric light cone
        const cone = new THREE.Mesh(new THREE.ConeGeometry(8.5, 24, 12, 1, true), glowMat);
        cone.position.set(0, -12, 5.5);
        cone.rotation.x = -0.35;
        head.add(cone);

        tower.position.set(tx, 0, tz);
        this.scene.add(tower);
      });

      // Twinkling camera flashes in the stands
      const flashMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0 });
      const flashGeo = new THREE.PlaneGeometry(0.45, 0.45);
      for (let i = 0; i < 28; i++) {
        const m = new THREE.Mesh(flashGeo, flashMat.clone());
        m.position.set(
          (Math.random() - 0.5) * 48,
          2.6 + Math.random() * 6.5,
          -9.2 - Math.random() * 6.5
        );
        this.scene.add(m);
        this.flashes.push({
          mesh: m,
          timer: Math.random() * 3.5,
          dur: 0.12 + Math.random() * 0.1,
        });
      }
    }

    _buildGoalAndNet() {
      const THREE = window.THREE;
      const postMat = new THREE.MeshPhongMaterial({ color: 0xf8fafc, shininess: 90 });
      const r = 0.085;

      // Left post, Right post, Crossbar
      const leftPost = new THREE.Mesh(new THREE.CylinderGeometry(r, r, GOAL_H, 10), postMat);
      leftPost.position.set(-GOAL_W / 2, GOAL_H / 2, 0);
      this.scene.add(leftPost);

      const rightPost = new THREE.Mesh(new THREE.CylinderGeometry(r, r, GOAL_H, 10), postMat);
      rightPost.position.set(GOAL_W / 2, GOAL_H / 2, 0);
      this.scene.add(rightPost);

      const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(r, r, GOAL_W + r * 2, 10), postMat);
      crossbar.rotation.z = Math.PI / 2;
      crossbar.position.set(0, GOAL_H, 0);
      this.scene.add(crossbar);

      // Rear support bars
      const supMat = new THREE.MeshLambertMaterial({ color: 0x94a3b8 });
      [-GOAL_W / 2, GOAL_W / 2].forEach((sx) => {
        const backPost = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, GOAL_H, 6), supMat);
        backPost.position.set(sx, GOAL_H / 2, -GOAL_D);
        this.scene.add(backPost);

        const topBar = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, GOAL_D, 6), supMat);
        topBar.rotation.x = Math.PI / 2;
        topBar.position.set(sx, GOAL_H, -GOAL_D / 2);
        this.scene.add(topBar);
      });

      // Physics-deformable back net mesh (subdivided grid)
      const netMat = new THREE.MeshBasicMaterial({
        color: 0xe2e8f0,
        wireframe: true,
        transparent: true,
        opacity: 0.52,
      });

      const backGeo = new THREE.PlaneGeometry(GOAL_W, GOAL_H, 20, 10);
      this.netBack = new THREE.Mesh(backGeo, netMat);
      this.netBack.position.set(0, GOAL_H / 2, -GOAL_D);
      this.scene.add(this.netBack);

      // Store rest vertices & spring velocities for realistic ripple
      const posAttr = backGeo.attributes.position;
      this.netBasePos = new Float32Array(posAttr.array.length);
      this.netBasePos.set(posAttr.array);
      this.netVel = new Float32Array(posAttr.count);

      // Side & top static nets
      const sideGeo = new THREE.PlaneGeometry(GOAL_D, GOAL_H, 8, 10);
      const leftNet = new THREE.Mesh(sideGeo, netMat);
      leftNet.rotation.y = Math.PI / 2;
      leftNet.position.set(-GOAL_W / 2, GOAL_H / 2, -GOAL_D / 2);
      this.scene.add(leftNet);

      const rightNet = new THREE.Mesh(sideGeo, netMat);
      rightNet.rotation.y = -Math.PI / 2;
      rightNet.position.set(GOAL_W / 2, GOAL_H / 2, -GOAL_D / 2);
      this.scene.add(rightNet);

      const topNet = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_W, GOAL_D, 20, 8), netMat);
      topNet.rotation.x = Math.PI / 2;
      topNet.position.set(0, GOAL_H, -GOAL_D / 2);
      this.scene.add(topNet);
    }

    _buildTargetZones() {
      const THREE = window.THREE;
      this.targetMeshes = [];
      TARGET_ZONES.forEach((z) => {
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.42, 0.56, 20),
          new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: 0.25,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        ring.position.set(z.x, z.y, 0.05);
        this.scene.add(ring);
        this.targetMeshes.push({ zone: z, mesh: ring });
      });

      // Active aiming reticle
      const retGroup = new THREE.Group();
      const outer = new THREE.Mesh(
        new THREE.RingGeometry(0.46, 0.56, 24),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
      );
      const inner = new THREE.Mesh(
        new THREE.CircleGeometry(0.11, 16),
        new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.95 })
      );
      retGroup.add(outer, inner);
      retGroup.position.set(0, 1.32, 0.08);
      this.scene.add(retGroup);
      this.reticleMesh = retGroup;
    }

    _buildGoalkeeper() {
      const THREE = window.THREE;
      const gk = new THREE.Group();

      const jerseyMat = new THREE.MeshLambertMaterial({ color: 0xf97316 }); // Bright orange GK kit
      const shortsMat = new THREE.MeshLambertMaterial({ color: 0x0f172a });
      const skinMat   = new THREE.MeshLambertMaterial({ color: 0xfdba74 });
      const gloveMat  = new THREE.MeshLambertMaterial({ color: 0x22c55e });
      const bootMat   = new THREE.MeshLambertMaterial({ color: 0xf8fafc });

      // Body pivot (for diving rotation around center of mass)
      const bodyPivot = new THREE.Group();
      bodyPivot.position.set(0, 1.05, 0);
      gk.add(bodyPivot);

      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.68, 0.30), jerseyMat);
      torso.position.y = 0.14;
      bodyPivot.add(torso);

      const shorts = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.28, 0.29), shortsMat);
      shorts.position.y = -0.28;
      bodyPivot.add(shorts);

      const head = new THREE.Mesh(new THREE.DodecahedronGeometry(0.21, 0), skinMat);
      head.position.y = 0.68;
      bodyPivot.add(head);

      // Articulated arms with gloves
      const makeArm = (sign) => {
        const shoulder = new THREE.Group();
        shoulder.position.set(sign * 0.36, 0.42, 0);
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.58, 0.16), jerseyMat);
        arm.position.y = -0.26;
        const glove = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.21, 0.21), gloveMat);
        glove.position.y = -0.60;
        shoulder.add(arm, glove);
        bodyPivot.add(shoulder);
        return shoulder;
      };

      const makeLeg = (sign) => {
        const hip = new THREE.Group();
        hip.position.set(sign * 0.17, -0.36, 0);
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.62, 0.18), shortsMat);
        leg.position.y = -0.30;
        const boot = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.13, 0.28), bootMat);
        boot.position.set(0, -0.64, 0.06);
        hip.add(leg, boot);
        bodyPivot.add(hip);
        return hip;
      };

      this.gkParts = {
        bodyPivot,
        armL: makeArm(-1),
        armR: makeArm(1),
        legL: makeLeg(-1),
        legR: makeLeg(1),
      };

      gk.position.set(0, 0, 0.45);
      this.scene.add(gk);
      this.gkGroup = gk;
    }

    _buildBallAndTrail() {
      const THREE = window.THREE;
      // Procedural black-and-white soccer ball CanvasTexture
      const c = document.createElement("canvas");
      c.width = 256;
      c.height = 128;
      const g = c.getContext("2d");
      g.fillStyle = "#f8fafc";
      g.fillRect(0, 0, 256, 128);
      g.fillStyle = "#0f172a";
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 6; col++) {
          const cx = col * 44 + (row % 2) * 22;
          const cy = row * 34 + 14;
          g.beginPath();
          for (let k = 0; k < 5; k++) {
            const a = (k / 5) * Math.PI * 2 - Math.PI / 2;
            const px = cx + Math.cos(a) * 11;
            const py = cy + Math.sin(a) * 11;
            if (k === 0) g.moveTo(px, py);
            else g.lineTo(px, py);
          }
          g.closePath();
          g.fill();
        }
      }
      const ballTex = new THREE.CanvasTexture(c);
      this.ballMesh = new THREE.Mesh(
        new THREE.IcosahedronGeometry(BALL_R, 2),
        new THREE.MeshPhongMaterial({ map: ballTex, shininess: 40 })
      );
      this.scene.add(this.ballMesh);

      // Fire/energy trail pool (16 glowing low-poly spheres)
      this.trailMeshes = [];
      for (let i = 0; i < 16; i++) {
        const frac = 1 - i / 16;
        const m = new THREE.Mesh(
          new THREE.IcosahedronGeometry(BALL_R * (0.35 + 0.55 * frac), 0),
          new THREE.MeshBasicMaterial({
            color: i < 6 ? 0xfef08a : 0xf97316,
            transparent: true,
            opacity: 0,
            depthWrite: false,
          })
        );
        m.visible = false;
        this.scene.add(m);
        this.trailMeshes.push(m);
      }

      this.ballPos = new THREE.Vector3(0, BALL_R, PENALTY_Z);
      this.ballVel = new THREE.Vector3();
      this.ballSpin = new THREE.Vector3();
    }

    // ==================== MATCH & SHOT LIFECYCLE ====================
    resetMatch() {
      this.shotIndex = 0;
      this.goals = 0;
      this.maxKmh = 0;
      this.history = [];
      document.getElementById("pen-summary").classList.add("hidden");
      document.getElementById("pen-last-kmh").textContent = "--";
      this._updateScoreUI();
      this._setupNextShot();
    }

    _setupNextShot() {
      this.phase = "READY";
      this.ballOutcome = null;
      this.ballActive = false;
      this.slowMoTimer = 0;
      this.hitstopTimer = 0;
      this.runupCharge = 0;
      this.comboMult = 1.0;
      this.spaceCharging = false;
      this.spacePower = 0;

      if (this.ballPos) {
        this.ballPos.set(0, BALL_R, PENALTY_Z);
        this.ballVel.set(0, 0, 0);
        this.ballMesh.position.copy(this.ballPos);
      }
      this.trailPoints = [];
      this.trailMeshes.forEach((m) => (m.visible = false));

      // Reset GK
      this.gkDiving = false;
      this.gkDiveProg = 0;
      if (this.gkGroup) {
        this.gkGroup.position.set(0, 0, 0.45);
        this.gkParts.bodyPivot.rotation.set(0, 0, 0);
        this.gkParts.bodyPivot.position.set(0, 1.05, 0);
      }

      // Reset camera
      if (this.camera) {
        this.camera.position.set(0, 2.55, PENALTY_Z + 4.9);
        this.camera.lookAt(0, 1.35, 0);
      }

      // Show target zones & reticle
      this.targetMeshes.forEach((t) => (t.mesh.visible = true));
      if (this.reticleMesh) this.reticleMesh.visible = true;

      this._hideBanner();
      this._updateGaugeUI();
      this._updateAimUI();
      this._updateScoreUI();
    }

    // ==================== INPUT HANDLERS (REAL IMU & MOCK) ====================
    onImuData(pkt) {
      if (!this.active || !this.initialized) return;

      // Phase 1: Stomping / marching in place builds run-up Power Gauge & combo
      if (this.phase === "READY") {
        const steps = Number(pkt.steps) || 0;
        if (steps > this.lastStepCount) {
          this.addRunupStomp();
        }
        this.lastStepCount = steps;

        // Subtle live reticle preview from ankle twist / SPM
        if (!window.ImuAppState || !window.ImuAppState.mockMode) {
          const spm = Number(pkt.spm) || 0;
          if (spm > 40) {
            this.runupCharge = Math.min(82, Math.max(this.runupCharge, spm * 0.65));
          }
        }
      }

      // Phase 3: Instant kick event from ESP32 (no stance wait!)
      if (Number(pkt.kick) === 1 && this.phase === "READY") {
        const rawPow = Number(pkt.kpow) || 6.0;
        let dir = Number(pkt.kdir) || 0.0;
        if (this.legSide === "left") dir = -dir;
        if (this.invertDir) dir = -dir;

        // Normalize kpow (typical 3.0 .. 12.5) to powerNorm 0.25 .. 1.15
        const powerNorm = Math.max(0.22, Math.min(1.18, (rawPow - 2.2) / 8.5));
        this.launchShot(powerNorm, dir, null);
      }
    }

    addRunupStomp() {
      if (this.phase !== "READY") return;
      this.runupCharge = Math.min(85, this.runupCharge + 14);
      this.comboMult = Math.min(1.35, 1.0 + (this.runupCharge / 100) * 0.35);
      if (window.SoundFX) window.SoundFX.playStep(true);
      this._updateGaugeUI();
    }

    handleKeyDown(e) {
      if (!this.active || this.phase !== "READY") return;
      if (e.code === "ArrowLeft") {
        e.preventDefault();
        this.aimX = Math.max(-1, this.aimX - 0.5);
        this._updateAimUI();
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        this.aimX = Math.min(1, this.aimX + 0.5);
        this._updateAimUI();
      } else if (e.code === "ArrowUp") {
        e.preventDefault();
        this.aimHigh = !this.aimHigh;
        this._updateAimUI();
      } else if (e.code === "KeyM") {
        e.preventDefault();
        this.addRunupStomp();
      } else if (e.code === "Space" && !this.spaceCharging) {
        e.preventDefault();
        this.spaceCharging = true;
        this.spacePower = Math.max(15, this.runupCharge * 0.45);
        this.spaceDir = 1;
      }
    }

    handleKeyUp(e) {
      if (!this.active) return;
      if (e.code === "Space" && this.spaceCharging && this.phase === "READY") {
        e.preventDefault();
        this.spaceCharging = false;
        const pNorm = Math.max(0.22, Math.min(1.15, this.spacePower / 88));
        this.launchShot(pNorm, this.aimX, this.aimHigh);
      }
    }

    // ==================== LAUNCH 3D PARABOLIC SHOT ====================
    launchShot(powerNorm, dirNorm, forcedHigh) {
      if (this.phase !== "READY") return;
      this.phase = "FLYING";
      this.ballActive = true;
      this.ballOutcome = null;

      // Combine run-up combo bonus
      const effPower = powerNorm * (0.94 + (this.comboMult - 1.0) * 0.35);
      const kmh = Math.round(42 + Math.min(1.2, effPower) * 78);
      if (kmh > this.maxKmh) this.maxKmh = kmh;
      document.getElementById("pen-last-kmh").textContent = String(kmh);

      // Update gauge bar to reflect shot strength
      document.getElementById("pen-power-fill").style.width = `${Math.min(100, Math.round(powerNorm * 88))}%`;

      // Hide target rings during flight
      this.targetMeshes.forEach((t) => (t.mesh.visible = false));
      if (this.reticleMesh) this.reticleMesh.visible = false;

      // Determine target (x, y) at goal plane (z = 0)
      const clampedDir = Math.max(-1, Math.min(1, dirNorm));
      const targetX = clampedDir * 3.15 + (Math.random() - 0.5) * (0.45 / this.comboMult);

      let targetY;
      if (powerNorm < 0.36) {
        // Weak shot -> rolling ground shot
        targetY = 0.28 + Math.random() * 0.25;
      } else if (powerNorm > 0.96) {
        // Overpowered -> risk sailing over crossbar or hitting crossbar!
        targetY = 2.45 + (powerNorm - 0.96) * 4.5 + (Math.random() - 0.25) * 0.45;
      } else {
        // Controlled shot -> crisp low or top corner
        const goHigh = forcedHigh !== null ? forcedHigh : (powerNorm > 0.65);
        targetY = goHigh ? (1.72 + Math.random() * 0.55) : (0.52 + Math.random() * 0.48);
      }

      // Compute 3D parabolic initial velocity to reach (targetX, targetY, 0) in flightTime
      const flightTime = Math.max(0.42, 0.96 - Math.min(1.1, effPower) * 0.48);
      const gravity = 9.81;
      const vx = (targetX - this.ballPos.x) / flightTime;
      const vz = (0 - this.ballPos.z) / flightTime;
      const vy = (targetY - this.ballPos.y + 0.5 * gravity * flightTime * flightTime) / flightTime;

      this.ballVel.set(vx, vy, vz);
      // Magnus curve spin
      this.ballSpin.set(-vz * 0.9, clampedDir * 9.5, -vx * 0.5);

      if (window.SoundFX) window.SoundFX.playKick(Math.min(1, powerNorm));

      // Goalkeeper AI reaction & dive choice
      this._triggerGoalkeeperAI(targetX, targetY, powerNorm);
    }

    _triggerGoalkeeperAI(targetX, targetY, powerNorm) {
      const readChance = this.difficulty === "easy" ? 0.32 : (this.difficulty === "medium" ? 0.58 : 0.80);
      const gkReach = this.difficulty === "easy" ? 1.55 : (this.difficulty === "medium" ? 2.25 : 2.85);
      this.gkReactDelay = this.difficulty === "easy" ? 0.22 : (this.difficulty === "medium" ? 0.13 : 0.06);

      // Weak ground shots are very easy for GK to read
      const effectiveRead = powerNorm < 0.38 ? Math.min(0.95, readChance + 0.35) : readChance;
      let guessDir;
      if (Math.random() < effectiveRead) {
        guessDir = Math.abs(targetX) < 0.85 ? 0 : Math.sign(targetX);
      } else {
        const opts = [-1, 0, 1];
        guessDir = opts[Math.floor(Math.random() * opts.length)];
      }

      this.gkDiveDir = guessDir;
      this.gkTargetX = guessDir * gkReach;
      this.gkTargetY = Math.min(1.85, Math.max(0.55, targetY * 0.78));
      this.gkDiving = true;
      this.gkDiveProg = 0;
    }

    // ==================== PHYSICS, NET DEFORMATION & ANIMATION ====================
    _loop(now) {
      requestAnimationFrame((t) => this._loop(t));
      const rawDt = Math.min(0.05, (now - this.lastFrameTime) / 1000);
      this.lastFrameTime = now;
      if (!this.active || !this.renderer) return;

      // Hitstop freeze frame (~80ms on post/save)
      if (this.hitstopTimer > 0) {
        this.hitstopTimer -= rawDt;
        this.renderer.render(this.scene, this.camera);
        return;
      }

      // Slow-motion on GOAL (0.8s)
      let timeScale = 1.0;
      if (this.slowMoTimer > 0) {
        this.slowMoTimer -= rawDt;
        timeScale = 0.28;
      }
      const dt = rawDt * timeScale;
      this.clockTime += dt;

      // Mock Spacebar Power Oscillation
      if (this.phase === "READY" && this.spaceCharging) {
        this.spacePower += this.spaceDir * rawDt * 115;
        if (this.spacePower >= 100) { this.spacePower = 100; this.spaceDir = -1; }
        if (this.spacePower <= 10)  { this.spacePower = 10;  this.spaceDir = 1; }
        document.getElementById("pen-power-fill").style.width = `${Math.round(this.spacePower)}%`;
      } else if (this.phase === "READY" && this.runupCharge > 0) {
        this.runupCharge = Math.max(0, this.runupCharge - rawDt * 8);
        this.comboMult = 1.0 + (this.runupCharge / 100) * 0.35;
        this._updateGaugeUI();
      }

      this._updateFlashes(rawDt);
      this._updateGoalkeeper(dt);
      this._updateBall(dt);
      this._updateNetSpring(dt);
      this._updateConfetti(rawDt);
      this._updateCamera(rawDt);

      // Pulse aiming reticle
      if (this.reticleMesh && this.reticleMesh.visible) {
        const s = 1 + Math.sin(this.clockTime * 7) * 0.08;
        this.reticleMesh.scale.set(s, s, 1);
      }

      if (this.phase === "RESULT") {
        this.resultTimer -= rawDt;
        if (this.resultTimer <= 0) {
          this.shotIndex++;
          if (this.shotIndex >= this.totalShots) {
            this._finishMatch();
          } else {
            this._setupNextShot();
          }
        }
      }

      this.renderer.render(this.scene, this.camera);
    }

    _updateFlashes(dt) {
      for (let i = 0; i < this.flashes.length; i++) {
        const f = this.flashes[i];
        f.timer -= dt;
        if (f.timer <= 0) {
          f.mesh.material.opacity = 0.95;
          f.timer = 1.2 + Math.random() * 4.5;
        } else if (f.mesh.material.opacity > 0) {
          f.mesh.material.opacity = Math.max(0, f.mesh.material.opacity - dt * 7);
        }
      }
    }

    _updateGoalkeeper(dt) {
      if (!this.gkGroup) return;
      const p = this.gkParts;

      if (!this.gkDiving) {
        // Ready crouch bounce
        const b = Math.sin(this.clockTime * 6.5);
        p.bodyPivot.position.y = 1.02 + b * 0.05;
        p.bodyPivot.rotation.z = Math.sin(this.clockTime * 3.2) * 0.04;
        p.armL.rotation.z = -0.55 - b * 0.1;
        p.armR.rotation.z = 0.55 + b * 0.1;
        p.legL.rotation.x = 0.12;
        p.legR.rotation.x = 0.12;
      } else {
        if (this.gkReactDelay > 0) {
          this.gkReactDelay -= dt;
          return;
        }
        this.gkDiveProg = Math.min(1, this.gkDiveProg + dt * 2.5);
        const ease = 1 - Math.pow(1 - this.gkDiveProg, 3);

        this.gkGroup.position.x = this.gkTargetX * ease;
        const arcY = Math.sin(this.gkDiveProg * Math.PI) * (this.gkDiveDir === 0 ? 0.35 : 0.65);
        p.bodyPivot.position.y = 0.95 + arcY * (this.gkTargetY / 1.4);

        // Full horizontal dive tilt
        const targetTilt = -this.gkDiveDir * 1.32;
        p.bodyPivot.rotation.z = targetTilt * ease;
        // Outstretched diving arms
        p.armL.rotation.z = (-0.55 - ease * 1.9);
        p.armR.rotation.z = (0.55 + ease * 1.9);
        p.legL.rotation.z = this.gkDiveDir * 0.3 * ease;
        p.legR.rotation.z = -this.gkDiveDir * 0.2 * ease;
      }
    }

    _updateBall(dt) {
      if (!this.ballActive || !this.ballMesh) return;

      // Gravity + subtle lateral Magnus curve
      this.ballVel.y -= 9.81 * dt;
      this.ballVel.x += this.ballSpin.y * 0.16 * dt;

      const prevZ = this.ballPos.z;
      this.ballPos.addScaledVector(this.ballVel, dt);

      // Ground bounce
      if (this.ballPos.y < BALL_R) {
        this.ballPos.y = BALL_R;
        this.ballVel.y = -this.ballVel.y * 0.48;
        this.ballVel.x *= 0.86;
        this.ballVel.z *= 0.86;
      }

      // Spin ball visually
      this.ballMesh.position.copy(this.ballPos);
      this.ballMesh.rotation.x += this.ballSpin.x * dt;
      this.ballMesh.rotation.y += this.ballSpin.y * dt;
      this.ballMesh.rotation.z += this.ballSpin.z * dt;

      // Update glowing fire trail on fast shots
      const speed = this.ballVel.length();
      if (speed > 13.5 && !this.ballOutcome) {
        this.trailPoints.unshift(this.ballPos.clone());
        if (this.trailPoints.length > this.trailMeshes.length) this.trailPoints.pop();
        for (let i = 0; i < this.trailMeshes.length; i++) {
          const tm = this.trailMeshes[i];
          if (i < this.trailPoints.length) {
            tm.visible = true;
            tm.position.copy(this.trailPoints[i]);
            tm.material.opacity = (1 - i / this.trailMeshes.length) * 0.65;
          } else {
            tm.visible = false;
          }
        }
      } else {
        this.trailMeshes.forEach((m) => {
          if (m.visible) {
            m.material.opacity = Math.max(0, m.material.opacity - dt * 3);
            if (m.material.opacity <= 0.02) m.visible = false;
          }
        });
      }

      // 1) Goalkeeper Save Collision Check near z = 0.45
      if (!this.ballOutcome && prevZ >= 0.35 && this.ballPos.z <= 0.75) {
        const gkX = this.gkGroup.position.x + this.gkDiveDir * 0.48 * this.gkDiveProg;
        const gkY = this.gkParts.bodyPivot.position.y + 0.15;
        const reachX = this.difficulty === "hard" ? 0.92 : (this.difficulty === "medium" ? 0.78 : 0.66);
        const reachY = 0.82;
        if (Math.abs(this.ballPos.x - gkX) < reachX && Math.abs(this.ballPos.y - gkY) < reachY) {
          this.ballVel.z = Math.abs(this.ballVel.z) * 0.45 + 3.2;
          this.ballVel.x += (this.ballPos.x - gkX) * 5.0;
          this.ballVel.y = Math.max(2.2, Math.abs(this.ballVel.y) * 0.6);
          this._resolveShot("SAVE", "CẢN PHÁ!", false);
          if (window.SoundFX) window.SoundFX.playSave();
          this.hitstopTimer = 0.08;
          this.shakeTimer = 0.2;
          this.shakeAmp = 0.14;
          return;
        }
      }

      // 2) Goal Line / Post / Crossbar Check (crossing z = 0)
      if (!this.ballOutcome && prevZ > 0 && this.ballPos.z <= 0) {
        const bx = this.ballPos.x;
        const by = this.ballPos.y;
        const halfW = GOAL_W / 2;

        // Hit crossbar or left/right post?
        const hitLeftPost = Math.abs(bx + halfW) < 0.25 && by <= GOAL_H + 0.2;
        const hitRightPost = Math.abs(bx - halfW) < 0.25 && by <= GOAL_H + 0.2;
        const hitCrossbar = Math.abs(by - GOAL_H) < 0.25 && Math.abs(bx) <= halfW + 0.22;

        if (hitLeftPost || hitRightPost || hitCrossbar) {
          this.ballVel.z = Math.abs(this.ballVel.z) * 0.55 + 2.5;
          this.ballVel.y = hitCrossbar ? Math.abs(this.ballVel.y) * 0.7 + 3.0 : this.ballVel.y + 1.5;
          this.ballVel.x = hitLeftPost ? 3.5 : (hitRightPost ? -3.5 : this.ballVel.x);
          this._resolveShot("POST", hitCrossbar ? "DỘI XÀ NGANG!" : "DỘI CỘT DỌC!", false);
          if (window.SoundFX) window.SoundFX.playPost();
          this.hitstopTimer = 0.085;
          this.shakeTimer = 0.26;
          this.shakeAmp = 0.18;
          return;
        }

        // Inside goal frame => GOAL!
        if (Math.abs(bx) < halfW - 0.15 && by < GOAL_H - 0.12) {
          this._resolveShot("GOAL", "GOAL!!!", true);
          if (window.SoundFX) window.SoundFX.playGoal();
          this.slowMoTimer = 0.8;
          this.shakeTimer = 0.35;
          this.shakeAmp = 0.16;
          this._spawnConfetti();
        } else {
          this._resolveShot("MISS", by >= GOAL_H ? "VỌT XÀ NGANG!" : "RA NGOÀI!", false);
        }
      }

      // 3) Back Net Physical Impact & Ripple
      if (this.ballOutcome === "GOAL" && this.ballPos.z <= -GOAL_D + BALL_R) {
        this.ballPos.z = -GOAL_D + BALL_R;
        const impForce = Math.min(1.6, Math.abs(this.ballVel.z) * 0.12);
        this._impulseNet(this.ballPos.x, this.ballPos.y, impForce);
        this.ballVel.z = -this.ballVel.z * 0.16;
        this.ballVel.x *= 0.3;
        this.ballVel.y *= 0.3;
      }
      // Side net containment on GOAL
      if (this.ballOutcome === "GOAL") {
        if (Math.abs(this.ballPos.x) > GOAL_W / 2 - BALL_R) {
          this.ballPos.x = Math.sign(this.ballPos.x) * (GOAL_W / 2 - BALL_R);
          this.ballVel.x *= -0.25;
        }
        if (this.ballPos.y > GOAL_H - BALL_R) {
          this.ballPos.y = GOAL_H - BALL_R;
          this.ballVel.y *= -0.25;
        }
      }
    }

    _impulseNet(worldX, worldY, strength) {
      if (!this.netBack) return;
      const posAttr = this.netBack.geometry.attributes.position;
      const localY = worldY - GOAL_H / 2;
      for (let i = 0; i < posAttr.count; i++) {
        const vx = this.netBasePos[i * 3];
        const vy = this.netBasePos[i * 3 + 1];
        // Keep perimeter vertices pinned to goal posts/ground
        const onEdge = Math.abs(vx) >= GOAL_W / 2 - 0.05 || Math.abs(vy) >= GOAL_H / 2 - 0.05;
        if (onEdge) continue;
        const dist = Math.hypot(vx - worldX, vy - localY);
        if (dist < 2.2) {
          const factor = Math.cos((dist / 2.2) * (Math.PI / 2));
          this.netVel[i] -= strength * factor * 16.0;
        }
      }
    }

    _updateNetSpring(dt) {
      if (!this.netBack) return;
      const posAttr = this.netBack.geometry.attributes.position;
      let changed = false;
      const kSpring = 42.0;
      const damping = 4.2;
      for (let i = 0; i < posAttr.count; i++) {
        const zBase = this.netBasePos[i * 3 + 2];
        const zCur = posAttr.getZ(i);
        const disp = zCur - zBase;
        if (Math.abs(disp) > 0.001 || Math.abs(this.netVel[i]) > 0.001) {
          const acc = -kSpring * disp - damping * this.netVel[i];
          this.netVel[i] += acc * dt;
          posAttr.setZ(i, zCur + this.netVel[i] * dt);
          changed = true;
        }
      }
      if (changed) posAttr.needsUpdate = true;
    }

    _spawnConfetti() {
      const THREE = window.THREE;
      const colors = [0x34d399, 0x38bdf8, 0xfbbf24, 0xf472b6, 0xffffff];
      const geo = new THREE.PlaneGeometry(0.16, 0.10);
      [-GOAL_W / 2 - 0.6, GOAL_W / 2 + 0.6].forEach((cx) => {
        for (let i = 0; i < 36; i++) {
          const mat = new THREE.MeshBasicMaterial({
            color: colors[i % colors.length],
            side: THREE.DoubleSide,
          });
          const p = new THREE.Mesh(geo, mat);
          p.position.set(cx, 0.3, 0.2);
          this.scene.add(p);
          this.confetti.push({
            mesh: p,
            vx: (Math.random() - 0.5) * 6 + (cx < 0 ? 1.8 : -1.8),
            vy: 5.5 + Math.random() * 6.5,
            vz: (Math.random() - 0.3) * 4,
            rx: Math.random() * 9,
            ry: Math.random() * 9,
            life: 2.2,
          });
        }
      });
    }

    _updateConfetti(dt) {
      for (let i = this.confetti.length - 1; i >= 0; i--) {
        const c = this.confetti[i];
        c.life -= dt;
        if (c.life <= 0) {
          this.scene.remove(c.mesh);
          c.mesh.material.dispose();
          this.confetti.splice(i, 1);
          continue;
        }
        c.vy -= 9.5 * dt;
        c.mesh.position.x += c.vx * dt;
        c.mesh.position.y = Math.max(0.05, c.mesh.position.y + c.vy * dt);
        c.mesh.position.z += c.vz * dt;
        c.mesh.rotation.x += c.rx * dt;
        c.mesh.rotation.y += c.ry * dt;
      }
    }

    _updateCamera(dt) {
      if (!this.camera) return;
      let targetCamX = 0;
      let targetCamY = 2.55;
      let targetCamZ = PENALTY_Z + 4.9;
      let lookX = 0;
      let lookY = 1.35;

      if (this.phase === "FLYING" || this.phase === "RESULT") {
        targetCamX = this.ballPos.x * 0.25;
        targetCamZ = PENALTY_Z + 2.4;
        lookX = this.ballPos.x * 0.4;
        lookY = Math.max(1.0, this.ballPos.y * 0.65);
      }

      this.camera.position.x += (targetCamX - this.camera.position.x) * Math.min(1, dt * 4);
      this.camera.position.y += (targetCamY - this.camera.position.y) * Math.min(1, dt * 4);
      this.camera.position.z += (targetCamZ - this.camera.position.z) * Math.min(1, dt * 4);

      if (this.shakeTimer > 0) {
        this.shakeTimer -= dt;
        this.camera.position.x += (Math.random() - 0.5) * this.shakeAmp;
        this.camera.position.y += (Math.random() - 0.5) * this.shakeAmp;
      }
      this.camera.lookAt(lookX, lookY, 0);
    }

    _resolveShot(outcome, bannerText, isGoal) {
      this.ballOutcome = outcome;
      this.phase = "RESULT";
      this.resultTimer = isGoal ? 2.2 : 1.7;
      if (isGoal) this.goals++;
      this.history.push({ outcome, isGoal });
      this._showBanner(bannerText, isGoal ? "goal" : "miss");
      this._updateScoreUI();
    }

    _finishMatch() {
      this.phase = "FINISHED";
      this._hideBanner();
      const modal = document.getElementById("pen-summary");
      const title = document.getElementById("pen-sum-title");
      title.textContent = this.goals >= 4 ? "CHÂN SÚT VÀNG!" : (this.goals >= 2 ? "TRẬN ĐẤU TỐT!" : "CẦN LUYỆN TẬP THÊM!");
      document.getElementById("pen-sum-score").textContent = `${this.goals} / ${this.totalShots}`;
      document.getElementById("pen-sum-maxkmh").textContent = String(this.maxKmh);

      const histEl = document.getElementById("pen-sum-history");
      histEl.innerHTML = "";
      this.history.forEach((h, i) => {
        const chip = document.createElement("span");
        chip.className = `hist-chip ${h.isGoal ? "goal" : "miss"}`;
        chip.textContent = `Lượt ${i + 1}: ${h.isGoal ? "⚽ VÀO" : (h.outcome === "SAVE" ? "🧤 CẢN" : "❌ TRƯỢT")}`;
        histEl.appendChild(chip);
      });
      modal.classList.remove("hidden");
    }

    // ==================== HUD HELPERS ====================
    _showBanner(text, cls) {
      const b = document.getElementById("pen-banner");
      b.textContent = text;
      b.className = `arcade-banner ${cls}`;
    }

    _hideBanner() {
      document.getElementById("pen-banner").classList.add("hidden");
    }

    _updateGaugeUI() {
      if (!this.spaceCharging) {
        document.getElementById("pen-power-fill").style.width = `${Math.round(this.runupCharge)}%`;
      }
      document.getElementById("pen-combo-text").textContent = `Combo x${this.comboMult.toFixed(2)}`;
      const hint = document.getElementById("pen-phase-hint");
      if (this.runupCharge > 40) {
        hint.textContent = "Đã nạp đà tốt! Vung chân sút ngay!";
      } else {
        hint.textContent = "Giậm bước nạp lực (hoặc vung chân sút ngay!)";
      }
    }

    _updateAimUI() {
      // Position reticle at closest zone or smooth aim coordinate
      let rx = this.aimX * 2.45;
      let ry = Math.abs(this.aimX) < 0.25 ? 1.32 : (this.aimHigh ? 1.92 : 0.62);
      if (this.reticleMesh) {
        this.reticleMesh.position.set(rx, ry, 0.08);
      }
      let label = "GIỮA";
      if (this.aimX <= -0.3) label = this.aimHigh ? "TRÊN TRÁI" : "DƯỚI TRÁI";
      else if (this.aimX >= 0.3) label = this.aimHigh ? "TRÊN PHẢI" : "DƯỚI PHẢI";
      document.getElementById("pen-aim-label").textContent = `Hướng: ${label}`;
    }

    _updateScoreUI() {
      document.getElementById("pen-goals").textContent = String(this.goals);
      document.getElementById("pen-total").textContent = String(this.totalShots);
      const dots = document.querySelectorAll("#pen-dots .pen-dot");
      dots.forEach((dot, idx) => {
        dot.className = "pen-dot";
        if (idx < this.history.length) {
          dot.classList.add(this.history[idx].isGoal ? "goal" : "miss");
          dot.textContent = this.history[idx].isGoal ? "✓" : "✕";
        } else {
          dot.textContent = String(idx + 1);
          if (idx === this.shotIndex && this.phase !== "FINISHED") {
            dot.classList.add("current");
          }
        }
      });
    }
  }

  window.PenaltyGame = new PenaltyShowdownGame();
})();
