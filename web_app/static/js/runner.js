/**
 * Tab 3: GAIT RUNNER — NHỊP BƯỚC Y SINH (2.5D Cyber-Sports Arcade Canvas)
 * Multi-layer parallax, smooth 3-stage sky transition, golden cadence aura, CSV report.
 */
(function () {
  const STAGES = [
    {
      name: "CHẶNG 1: KHỞI ĐỘNG",
      minSpm: 80,
      maxSpm: 100,
      skyTop: [18, 42, 92],
      skyMid: [45, 110, 175],
      skyBot: [120, 195, 225],
      mountain: "#1b3358",
      city: "#10203a",
      neon: "#38bdf8",
    },
    {
      name: "CHẶNG 2: ĐI BỘ NHANH",
      minSpm: 105,
      maxSpm: 125,
      skyTop: [34, 18, 62],
      skyMid: [158, 52, 92],
      skyBot: [245, 136, 68],
      mountain: "#2c173d",
      city: "#1c112b",
      neon: "#f59e0b",
    },
    {
      name: "CHẶNG 3: VỀ ĐÍCH",
      minSpm: 90,
      maxSpm: 110,
      skyTop: [5, 8, 22],
      skyMid: [14, 24, 58],
      skyBot: [28, 18, 72],
      mountain: "#0d1633",
      city: "#080e22",
      neon: "#10b981",
    },
  ];

  function lerp(a, b, t) { return a + (b - a) * t; }
  function lerpRgb(c1, c2, t) {
    return `rgb(${Math.round(lerp(c1[0], c2[0], t))},${Math.round(lerp(c1[1], c2[1], t))},${Math.round(lerp(c1[2], c2[2], t))})`;
  }

  class GaitRunnerGame {
    constructor() {
      this.active = false;
      this.running = false;
      this.canvas = null;
      this.ctx = null;
      this.W = 960;
      this.H = 540;

      // Config
      this.autoStages = true;
      this.customMinSpm = 95;
      this.customMaxSpm = 115;

      // Live Telemetry
      this.curSpm = 0;
      this.curV = 0;
      this.curMode = "WALK";

      // Game State
      this.elapsed = 0;
      this.stageIdx = 0;
      this.skyBlend = 0; // 0..2 continuous stage color coordinate
      this.score = 0;
      this.bestScore = Number(localStorage.getItem("imu_gait_runner_best") || 0);
      this.multiplier = 1;
      this.hearts = 3;
      this.energy = 100;
      this.invulnTimer = 0;
      this.hitFlash = 0;
      this.shakeTimer = 0;

      // Cadence Zone tracking
      this.inZoneStreak = 0; // seconds continuously in golden zone
      this.auraActive = false;
      this.totalSamples = 0;
      this.inZoneSamples = 0;
      this.sumV = 0;
      this.sumSpm = 0;
      this.sessionLog = []; // For direct CSV export from Runner

      // Runner Physics & Animation
      this.scrollDist = 0;
      this.runPhase = 0;
      this.lastStepHalf = 0;
      this.playerY = 0;   // height above ground (px)
      this.playerVy = 0;
      this.isGrounded = true;

      // Entities
      this.obstacles = [];
      this.orbs = [];
      this.particles = [];
      this.spawnObsTimer = 2.4;
      this.spawnOrbTimer = 1.2;
      this.bannerTimer = 0;
      this.lastFrameTime = 0;

      // City silhouette procedural data
      this.buildings = [];
      for (let i = 0; i < 32; i++) {
        this.buildings.push({
          x: i * 68,
          w: 36 + (i * 19) % 34,
          h: 55 + (i * 37) % 115,
          litSeed: i * 13,
        });
      }
    }

    init() {
      this.canvas = document.getElementById("runner-canvas");
      this.ctx = this.canvas.getContext("2d");
      this._bindUI();
      this._resize();
      this._updateZoneBarVisual();
      this.lastFrameTime = performance.now();
      requestAnimationFrame((t) => this._loop(t));
    }

    setActive(isActive) {
      this.active = isActive;
      if (isActive) this._resize();
    }

    _bindUI() {
      const minIn = document.getElementById("run-min-spm");
      const maxIn = document.getElementById("run-max-spm");
      const autoCb = document.getElementById("run-auto-stages");

      const syncCfg = () => {
        this.customMinSpm = Math.max(50, Math.min(170, Number(minIn.value) || 95));
        this.customMaxSpm = Math.max(this.customMinSpm + 10, Math.min(200, Number(maxIn.value) || 115));
        this.autoStages = autoCb.checked;
        this._updateZoneBarVisual();
      };
      minIn.addEventListener("change", syncCfg);
      maxIn.addEventListener("change", syncCfg);
      autoCb.addEventListener("change", syncCfg);

      document.getElementById("run-start-btn").addEventListener("click", () => this.startGame());
      document.getElementById("run-overlay-start").addEventListener("click", () => this.startGame());
      document.getElementById("run-stop-btn").addEventListener("click", () => this.finishGame("ĐÃ DỪNG PHIÊN TẬP"));
      document.getElementById("run-play-again").addEventListener("click", () => this.startGame());
      document.getElementById("run-export-csv").addEventListener("click", () => this.exportSessionCsv());

      window.addEventListener("resize", () => {
        if (this.active) this._resize();
      });
    }

    _resize() {
      const wrap = document.getElementById("runner-stage-wrap");
      if (!wrap || !this.canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(320, wrap.clientWidth);
      const h = Math.max(260, wrap.clientHeight);
      this.W = w;
      this.H = h;
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    getCurrentTargetRange() {
      if (this.autoStages) {
        const st = STAGES[Math.min(this.stageIdx, STAGES.length - 1)];
        return { min: st.minSpm, max: st.maxSpm, name: st.name };
      }
      return {
        min: this.customMinSpm,
        max: this.customMaxSpm,
        name: `CHẾ ĐỘ TÙY CHỈNH (CHẶNG ${this.stageIdx + 1})`,
      };
    }

    startGame() {
      this.running = true;
      this.elapsed = 0;
      this.stageIdx = 0;
      this.skyBlend = 0;
      this.score = 0;
      this.multiplier = 1;
      this.hearts = 3;
      this.energy = 100;
      this.invulnTimer = 0;
      this.hitFlash = 0;
      this.shakeTimer = 0;
      this.inZoneStreak = 0;
      this.auraActive = false;
      this.totalSamples = 0;
      this.inZoneSamples = 0;
      this.sumV = 0;
      this.sumSpm = 0;
      this.sessionLog = [];

      this.playerY = 0;
      this.playerVy = 0;
      this.isGrounded = true;
      this.obstacles = [];
      this.orbs = [];
      this.particles = [];
      this.spawnObsTimer = 2.6;
      this.spawnOrbTimer = 1.0;

      document.getElementById("run-start-overlay").classList.add("hidden");
      document.getElementById("run-summary").classList.add("hidden");
      document.getElementById("run-start-btn").disabled = true;
      document.getElementById("run-stop-btn").disabled = false;

      this._updateZoneBarVisual();
      this._showBanner(this.getCurrentTargetRange().name);
    }

    finishGame(titleText = "HOÀN THÀNH PHIÊN TẬP!") {
      if (!this.running) return;
      this.running = false;
      document.getElementById("run-start-btn").disabled = false;
      document.getElementById("run-stop-btn").disabled = true;

      const finalScore = Math.floor(this.score);
      if (finalScore > this.bestScore) {
        this.bestScore = finalScore;
        localStorage.setItem("imu_gait_runner_best", String(finalScore));
      }

      const avgV = this.totalSamples > 0 ? this.sumV / this.totalSamples : 0;
      const avgSpm = this.totalSamples > 0 ? this.sumSpm / this.totalSamples : 0;
      const zonePct = this.totalSamples > 0 ? Math.round((this.inZoneSamples / this.totalSamples) * 100) : 0;

      document.getElementById("run-sum-title").textContent = titleText;
      document.getElementById("run-sum-score").textContent = String(finalScore);
      document.getElementById("run-sum-best").textContent = String(this.bestScore);
      document.getElementById("run-sum-v").textContent = avgV.toFixed(2);
      document.getElementById("run-sum-spm").textContent = avgSpm.toFixed(1);
      document.getElementById("run-sum-zone").textContent = String(zonePct);
      document.getElementById("run-summary").classList.remove("hidden");
    }

    exportSessionCsv() {
      const header = "timestamp,ax,ay,az,gmag,stance,v,spm,hz,stride,steps\n";
      const rows = this.sessionLog.map((r) =>
        `${r.t},${r.ax},${r.ay},${r.az},${r.gmag},${r.stance},${r.v},${r.spm},${r.hz},${r.stride},${r.steps}`
      );
      const blob = new Blob([header + rows.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `gait_runner_report_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "_")}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    }

    triggerJump() {
      if (!this.running || !this.isGrounded) return;
      this.isGrounded = false;
      this.playerVy = 610; // Crisp arcade jump arc
      if (window.SoundFX) window.SoundFX.playJump();
      // Jump dust burst
      for (let i = 0; i < 10; i++) {
        this.particles.push({
          x: this.W * 0.22 + (Math.random() - 0.5) * 20,
          y: 0,
          vx: -80 - Math.random() * 120,
          vy: 30 + Math.random() * 90,
          r: 3 + Math.random() * 4,
          life: 0.45,
          color: "#38bdf8",
        });
      }
    }

    onImuData(pkt, calibK, gaitMode) {
      this.curMode = gaitMode;
      const spm = Number(pkt.spm) || 0;
      const rawV = (Number(pkt.v) || 0) * calibK;
      // In INPLACE mode, map speed smoothly from SPM so demo at podium feels super responsive
      const mappedV = gaitMode === "INPLACE" ? (spm / 85.0) * 1.15 * calibK : rawV;
      this.curSpm = spm;
      this.curV = Math.max(0, mappedV);

      if (this.active && this.running) {
        this.totalSamples++;
        this.sumV += this.curV;
        this.sumSpm += this.curSpm;
        const target = this.getCurrentTargetRange();
        if (this.curSpm >= target.min && this.curSpm <= target.max) {
          this.inZoneSamples++;
        }

        if (this.sessionLog.length < 20000) {
          this.sessionLog.push({
            t: this.elapsed.toFixed(3),
            ax: (Number(pkt.ax) || 0).toFixed(3),
            ay: (Number(pkt.ay) || 0).toFixed(3),
            az: (Number(pkt.az) || 1).toFixed(3),
            gmag: (Number(pkt.gmag) || 0).toFixed(1),
            stance: Number(pkt.stance) === 1 ? 1 : 0,
            v: this.curV.toFixed(3),
            spm: this.curSpm.toFixed(1),
            hz: (this.curSpm / 60).toFixed(2),
            stride: ((Number(pkt.stride) || 0) * calibK).toFixed(2),
            steps: Math.floor(Number(pkt.steps) || 0),
          });
        }

        // Jump event from high knee lift / impulse
        if (Number(pkt.jump) === 1) {
          this.triggerJump();
        }
      }
    }

    handleKeyDown(e) {
      if (!this.active || !this.running) return;
      if (e.code === "Space" || e.code === "ArrowUp") {
        e.preventDefault();
        this.triggerJump();
      }
    }

    // ==================== MAIN UPDATE & RENDER LOOP ====================
    _loop(now) {
      requestAnimationFrame((t) => this._loop(t));
      const dt = Math.min(0.05, (now - this.lastFrameTime) / 1000);
      this.lastFrameTime = now;
      if (!this.active || !this.ctx) return;

      if (this.running) {
        this._updateGame(dt);
      } else {
        // Gentle idle background scroll
        this.scrollDist += 45 * dt;
      }
      this._render();
    }

    _updateGame(dt) {
      this.elapsed += dt;

      // Stage transitions every 30 seconds (0-30s Stage 1, 30-60s Stage 2, 60-90s Stage 3)
      const newStage = Math.min(2, Math.floor(this.elapsed / 30));
      if (newStage !== this.stageIdx) {
        this.stageIdx = newStage;
        this._updateZoneBarVisual();
        this._showBanner(this.getCurrentTargetRange().name);
        if (window.SoundFX) window.SoundFX.playAura();
      }
      // Smooth sky color interpolation toward stageIdx
      this.skyBlend += (this.stageIdx - this.skyBlend) * Math.min(1, dt * 1.4);

      if (this.elapsed >= 90) {
        this.finishGame("XUẤT SẮC! HOÀN THÀNH 3 CHẶNG!");
        return;
      }

      if (this.bannerTimer > 0) {
        this.bannerTimer -= dt;
        if (this.bannerTimer <= 0) {
          document.getElementById("run-banner").classList.add("hidden");
        }
      }
      if (this.invulnTimer > 0) this.invulnTimer -= dt;
      if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt * 2.8);
      if (this.shakeTimer > 0) this.shakeTimer -= dt;

      // World scroll speed (px/s) from real speed / cadence
      const baseSpeedPx = Math.max(60, Math.min(540, this.curV * 240));
      const effectiveSpeed = this.curSpm < 15 ? 35 : baseSpeedPx;
      this.scrollDist += effectiveSpeed * dt;

      // Runner leg/arm cycle synced to real cadence (Hz = SPM / 60)
      const stepHz = Math.max(0.2, this.curSpm / 60);
      if (this.curSpm >= 15) {
        this.runPhase += stepHz * Math.PI * dt;
        const halfCycle = Math.floor(this.runPhase / Math.PI);
        if (halfCycle !== this.lastStepHalf) {
          this.lastStepHalf = halfCycle;
          if (this.isGrounded) {
            if (window.SoundFX) window.SoundFX.playStep(this.auraActive);
            // Foot dust particles
            for (let i = 0; i < 4; i++) {
              this.particles.push({
                x: this.W * 0.22 - 8,
                y: 2,
                vx: -effectiveSpeed * 0.5 - Math.random() * 50,
                vy: 20 + Math.random() * 45,
                r: 2 + Math.random() * 3,
                life: 0.35,
                color: this.auraActive ? "#34d399" : "#94a3b8",
              });
            }
          }
        }
      }

      // Vertical jump physics
      if (!this.isGrounded) {
        this.playerVy -= 1580 * dt;
        this.playerY += this.playerVy * dt;
        if (this.playerY <= 0) {
          this.playerY = 0;
          this.playerVy = 0;
          this.isGrounded = true;
        }
      }

      // Golden Cadence Zone logic
      const target = this.getCurrentTargetRange();
      const inZone = this.curSpm >= target.min && this.curSpm <= target.max;
      if (inZone) {
        this.inZoneStreak += dt;
        this.energy = Math.min(100, this.energy + dt * 7.5);
        if (this.inZoneStreak >= 3.0 && !this.auraActive) {
          this.auraActive = true;
          if (window.SoundFX) window.SoundFX.playAura();
        }
        this.multiplier = this.inZoneStreak >= 8.0 ? 3 : (this.inZoneStreak >= 3.0 ? 2 : 1);
      } else {
        this.inZoneStreak = Math.max(0, this.inZoneStreak - dt * 1.8);
        if (this.inZoneStreak < 0.8) {
          this.auraActive = false;
          this.multiplier = 1;
        }
        // Moving too slow gently reduces energy (rehab-friendly, no instant death)
        if (this.curSpm < target.min * 0.75) {
          this.energy = Math.max(10, this.energy - dt * 3.5);
        }
      }

      // Score accumulation
      this.score += (effectiveSpeed * 0.055) * this.multiplier * dt;

      // Spawn obstacles (energy hurdles)
      this.spawnObsTimer -= dt * (effectiveSpeed / 220);
      if (this.spawnObsTimer <= 0) {
        this.obstacles.push({
          x: this.W + 70,
          w: 28,
          h: 48,
          passed: false,
        });
        this.spawnObsTimer = 2.2 + Math.random() * 1.5;
      }

      // Spawn glowing Energy Orbs (ground or jump arc)
      this.spawnOrbTimer -= dt * (effectiveSpeed / 220);
      if (this.spawnOrbTimer <= 0) {
        const high = Math.random() < 0.45;
        this.orbs.push({
          x: this.W + 60,
          y: high ? 95 : 28,
          r: 13,
          collected: false,
          bob: Math.random() * Math.PI * 2,
        });
        this.spawnOrbTimer = 1.0 + Math.random() * 0.9;
      }

      // Update obstacles & collisions
      const px = this.W * 0.22;
      for (let i = this.obstacles.length - 1; i >= 0; i--) {
        const o = this.obstacles[i];
        o.x -= effectiveSpeed * dt;
        if (o.x < -80) {
          this.obstacles.splice(i, 1);
          continue;
        }
        // AABB collision with runner
        if (this.invulnTimer <= 0 && Math.abs(o.x - px) < 26 && this.playerY < o.h - 6) {
          this.hearts--;
          this.invulnTimer = 1.5;
          this.hitFlash = 0.75;
          this.shakeTimer = 0.3;
          this.inZoneStreak = 0;
          this.auraActive = false;
          this.multiplier = 1;
          if (window.SoundFX) window.SoundFX.playHit();
          if (this.hearts <= 0) {
            this.finishGame("HẾT GIÁP — PHIÊN TẬP KẾT THÚC!");
            return;
          }
        }
      }

      // Update orbs & collection
      for (let i = this.orbs.length - 1; i >= 0; i--) {
        const orb = this.orbs[i];
        orb.x -= effectiveSpeed * dt;
        orb.bob += dt * 5;
        if (orb.x < -50 || orb.collected) {
          this.orbs.splice(i, 1);
          continue;
        }
        const oy = orb.y + Math.sin(orb.bob) * 6;
        const dist = Math.hypot(orb.x - px, oy - (this.playerY + 42));
        if (dist < 42) {
          orb.collected = true;
          this.score += 50 * this.multiplier;
          this.energy = Math.min(100, this.energy + 6);
          if (window.SoundFX) window.SoundFX.playOrb();
          for (let k = 0; k < 8; k++) {
            this.particles.push({
              x: orb.x,
              y: oy,
              vx: (Math.random() - 0.5) * 160,
              vy: (Math.random() - 0.5) * 160,
              r: 3 + Math.random() * 3,
              life: 0.4,
              color: "#fbbf24",
            });
          }
        }
      }

      // Update particles
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life -= dt;
        if (p.life <= 0) {
          this.particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy -= 180 * dt;
      }

      this._updateHud();
    }

    // ==================== 2.5D PARALLAX RENDERER ====================
    _render() {
      const ctx = this.ctx;
      const W = this.W;
      const H = this.H;
      const groundY = H * 0.72;

      ctx.save();
      if (this.shakeTimer > 0) {
        ctx.translate((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10);
      }

      // 1) Dynamic 3-stage Sky Gradient
      const s0 = Math.min(1, Math.floor(this.skyBlend));
      const s1 = Math.min(2, s0 + 1);
      const frac = Math.max(0, Math.min(1, this.skyBlend - s0));
      const stA = STAGES[s0];
      const stB = STAGES[s1];

      const skyGrad = ctx.createLinearGradient(0, 0, 0, groundY);
      skyGrad.addColorStop(0, lerpRgb(stA.skyTop, stB.skyTop, frac));
      skyGrad.addColorStop(0.55, lerpRgb(stA.skyMid, stB.skyMid, frac));
      skyGrad.addColorStop(1, lerpRgb(stA.skyBot, stB.skyBot, frac));
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, W, groundY);

      // Stars fade in during Stage 3 (Night)
      if (this.skyBlend > 1.05) {
        const starAlpha = Math.min(0.9, (this.skyBlend - 1.05) * 1.1);
        ctx.fillStyle = `rgba(255,255,255,${starAlpha})`;
        for (let i = 0; i < 42; i++) {
          const sx = ((i * 97.3) % W);
          const sy = ((i * 41.7) % (groundY * 0.6));
          ctx.fillRect(sx, sy, 2, 2);
        }
      }

      // Sun / Cyber Moon orb
      const sunX = W * 0.78;
      const sunY = lerp(groundY * 0.34, groundY * 0.28, frac);
      ctx.beginPath();
      ctx.arc(sunX, sunY, 36, 0, Math.PI * 2);
      ctx.fillStyle = this.skyBlend > 1.4 ? "rgba(56, 189, 248, 0.85)" : "rgba(253, 224, 71, 0.88)";
      ctx.fill();

      // 2) Far Mountain Silhouette (Parallax 0.12x)
      const mOffset = (this.scrollDist * 0.12) % 320;
      ctx.fillStyle = this.skyBlend > 1.5 ? "#0b1430" : (this.skyBlend > 0.5 ? "#28173b" : "#1c365c");
      ctx.beginPath();
      ctx.moveTo(0, groundY);
      for (let x = -320; x <= W + 320; x += 160) {
        const px = x - mOffset;
        ctx.lineTo(px + 80, groundY - 125);
        ctx.lineTo(px + 160, groundY - 30);
      }
      ctx.lineTo(W, groundY);
      ctx.closePath();
      ctx.fill();

      // 3) Mid-ground Cyber City Skyline (Parallax 0.32x)
      const citySpan = 32 * 68;
      const cOffset = (this.scrollDist * 0.32) % citySpan;
      const activeNeon = STAGES[Math.min(2, Math.round(this.skyBlend))].neon;
      ctx.fillStyle = "#0b1224";
      for (let repeat = 0; repeat < 2; repeat++) {
        for (let i = 0; i < this.buildings.length; i++) {
          const b = this.buildings[i];
          const bx = b.x - cOffset + repeat * citySpan;
          if (bx + b.w < -10 || bx > W + 10) continue;
          ctx.fillStyle = "#0b1326";
          ctx.fillRect(bx, groundY - b.h, b.w, b.h);
          // Neon rooftop rim & lit windows
          ctx.fillStyle = activeNeon;
          ctx.fillRect(bx, groundY - b.h, b.w, 2);
          ctx.fillStyle = "rgba(251, 191, 36, 0.35)";
          for (let wy = groundY - b.h + 10; wy < groundY - 12; wy += 14) {
            for (let wx = bx + 6; wx < bx + b.w - 8; wx += 10) {
              if (((wx + wy + b.litSeed) % 3) !== 0) {
                ctx.fillRect(wx, wy, 4, 6);
              }
            }
          }
        }
      }

      // 4) Perspective 2.5D Neon Running Track
      const trackGrad = ctx.createLinearGradient(0, groundY, 0, H);
      trackGrad.addColorStop(0, "#111c33");
      trackGrad.addColorStop(1, "#060b16");
      ctx.fillStyle = trackGrad;
      ctx.fillRect(0, groundY, W, H - groundY);

      // Glowing horizon rail
      ctx.strokeStyle = activeNeon;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, groundY);
      ctx.lineTo(W, groundY);
      ctx.stroke();

      // Scrolling perspective ground slats & neon lane dashes
      const dashSpacing = 90;
      const dOffset = this.scrollDist % dashSpacing;
      ctx.strokeStyle = "rgba(56, 189, 248, 0.22)";
      ctx.lineWidth = 2;
      for (let x = -dashSpacing; x < W + dashSpacing; x += dashSpacing) {
        const topX = x - dOffset;
        const botX = topX - (W * 0.45 - topX) * 0.55;
        ctx.beginPath();
        ctx.moveTo(topX, groundY);
        ctx.lineTo(botX, H);
        ctx.stroke();
      }

      // Center bright dashed speed stripe
      ctx.fillStyle = this.auraActive ? "#34d399" : activeNeon;
      const stripeY = groundY + (H - groundY) * 0.38;
      for (let x = -dashSpacing; x < W + dashSpacing; x += dashSpacing) {
        ctx.fillRect(x - dOffset, stripeY, 42, 4);
      }

      // 5) Draw Energy Orbs
      for (const orb of this.orbs) {
        const oy = groundY - orb.y - Math.sin(orb.bob) * 6;
        ctx.save();
        ctx.beginPath();
        ctx.arc(orb.x, oy, orb.r + 6, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(251, 191, 36, 0.24)";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(orb.x, oy, orb.r, 0, Math.PI * 2);
        ctx.fillStyle = "#fbbf24";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(orb.x - 3, oy - 3, orb.r * 0.35, 0, Math.PI * 2);
        ctx.fillStyle = "#fef9c3";
        ctx.fill();
        ctx.restore();
      }

      // 6) Draw Energy Hurdles / Obstacles
      for (const o of this.obstacles) {
        const ox = o.x - o.w / 2;
        const oy = groundY - o.h;
        // Base pylon
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(ox - 4, groundY - 8, o.w + 8, 10);
        // Glowing red-orange energy barrier
        ctx.fillStyle = "rgba(239, 68, 68, 0.85)";
        ctx.fillRect(ox, oy, o.w, o.h - 6);
        ctx.strokeStyle = "#fca5a5";
        ctx.lineWidth = 2;
        ctx.strokeRect(ox, oy, o.w, o.h - 6);
        // Hazard stripes
        ctx.fillStyle = "#fef08a";
        ctx.fillRect(ox + 4, oy + 6, o.w - 8, 6);
        ctx.fillRect(ox + 4, oy + 20, o.w - 8, 6);
      }

      // 7) Draw Articulated 2D Stylized Athlete + Emerald Aura
      this._drawRunner(ctx, W * 0.22, groundY - this.playerY);

      // 8) Particles
      for (const p of this.particles) {
        ctx.globalAlpha = Math.max(0, p.life * 2.2);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, groundY - p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Red damage screen flash
      if (this.hitFlash > 0) {
        ctx.fillStyle = `rgba(239, 68, 68, ${this.hitFlash * 0.45})`;
        ctx.fillRect(0, 0, W, H);
      }

      ctx.restore();
    }

    _drawRunner(ctx, x, footY) {
      // Invulnerability blink after hit
      if (this.invulnTimer > 0 && Math.floor(this.invulnTimer * 14) % 2 === 0) {
        return;
      }

      // Shadow on track
      const groundY = this.H * 0.72;
      const shadowScale = Math.max(0.35, 1 - this.playerY / 200);
      ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
      ctx.beginPath();
      ctx.ellipse(x, groundY + 4, 24 * shadowScale, 6 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(x, footY);

      // Emerald Energy Aura when Golden Cadence Zone is active!
      if (this.auraActive) {
        const pulse = 1 + Math.sin(this.elapsed * 10) * 0.1;
        const grad = ctx.createRadialGradient(0, -45, 8, 0, -45, 56 * pulse);
        grad.addColorStop(0, "rgba(16, 185, 129, 0.45)");
        grad.addColorStop(0.65, "rgba(52, 211, 153, 0.18)");
        grad.addColorStop(1, "rgba(16, 185, 129, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, -45, 56 * pulse, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = "rgba(52, 211, 153, 0.75)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, -44, 30 * pulse, 46 * pulse, 0.15, 0, Math.PI * 2);
        ctx.stroke();
      }

      const swing = this.isGrounded ? Math.sin(this.runPhase) : 0.9;
      const bob = this.isGrounded ? Math.abs(Math.cos(this.runPhase)) * 5 : 0;
      const hipY = -36 - bob;
      const shoulderY = -66 - bob;

      // Helper for articulated limb
      const drawLimb = (x0, y0, ang1, len1, ang2, len2, color, width) => {
        const x1 = x0 + Math.sin(ang1) * len1;
        const y1 = y0 + Math.cos(ang1) * len1;
        const x2 = x1 + Math.sin(ang2) * len2;
        const y2 = y1 + Math.cos(ang2) * len2;
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };

      const legA = this.isGrounded ? swing * 0.75 : 1.05;
      const legB = this.isGrounded ? -swing * 0.75 : -0.65;
      const kneeA = this.isGrounded ? legA - (swing > 0 ? 0.2 : 0.9) : -0.45;
      const kneeB = this.isGrounded ? legB - (swing < 0 ? 0.2 : 0.9) : -1.35;

      // Back arm & back leg
      drawLimb(4, shoulderY, -legA * 0.85, 17, -legA * 0.85 + 0.9, 16, "#0284c7", 7);
      drawLimb(0, hipY, legB, 20, kneeB, 20, "#334155", 8);

      // Torso (lean forward slightly)
      ctx.strokeStyle = this.auraActive ? "#10b981" : "#06b6d4";
      ctx.lineWidth = 14;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(0, hipY);
      ctx.lineTo(7, shoulderY);
      ctx.stroke();

      // Head + cyber visor
      ctx.fillStyle = "#f8fafc";
      ctx.beginPath();
      ctx.arc(10, shoulderY - 14, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = this.auraActive ? "#34d399" : "#22d3ee";
      ctx.fillRect(13, shoulderY - 17, 9, 5);

      // Front leg (with glowing ankle IMU sensor badge!)
      drawLimb(0, hipY, legA, 20, kneeA, 20, "#e2e8f0", 8);
      const ankleX = Math.sin(legA) * 20 + Math.sin(kneeA) * 16;
      const ankleY = hipY + Math.cos(legA) * 20 + Math.cos(kneeA) * 16;
      ctx.fillStyle = "#f59e0b";
      ctx.beginPath();
      ctx.arc(ankleX, ankleY, 4.5, 0, Math.PI * 2);
      ctx.fill();

      // Front arm
      drawLimb(6, shoulderY, legA * 0.85, 17, legA * 0.85 + 0.95, 16, "#38bdf8", 7);

      ctx.restore();
    }

    // ==================== HUD UPDATERS ====================
    _showBanner(text) {
      const b = document.getElementById("run-banner");
      b.textContent = text;
      b.className = "arcade-banner stage";
      this.bannerTimer = 2.1;
    }

    _updateZoneBarVisual() {
      const target = this.getCurrentTargetRange();
      const minScale = 40;
      const maxScale = 160;
      const leftPct = Math.max(0, Math.min(100, ((target.min - minScale) / (maxScale - minScale)) * 100));
      const rightPct = Math.max(leftPct + 5, Math.min(100, ((target.max - minScale) / (maxScale - minScale)) * 100));
      const zoneEl = document.getElementById("run-zone-green");
      if (zoneEl) {
        zoneEl.style.left = `${leftPct}%`;
        zoneEl.style.width = `${rightPct - leftPct}%`;
      }
      document.getElementById("run-stage-name").textContent = target.name;
      document.getElementById("run-target-text").textContent = `${target.min} – ${target.max} SPM`;
    }

    _updateHud() {
      document.getElementById("run-score").textContent = String(Math.floor(this.score));
      document.getElementById("run-mult").textContent = `x${this.multiplier}`;
      const mm = String(Math.floor(this.elapsed / 60)).padStart(2, "0");
      const ss = String(Math.floor(this.elapsed % 60)).padStart(2, "0");
      document.getElementById("run-timer").textContent = `${mm}:${ss} / 01:30`;

      document.getElementById("run-hearts").textContent = "❤️".repeat(Math.max(0, this.hearts)) + "🖤".repeat(Math.max(0, 3 - this.hearts));
      document.getElementById("run-energy-fill").style.width = `${Math.round(this.energy)}%`;

      document.getElementById("run-cur-spm").textContent = this.curSpm.toFixed(0);
      document.getElementById("run-cur-v").textContent = this.curV.toFixed(2);

      // Needle position on 40..160 SPM bar
      const pct = Math.max(0, Math.min(100, ((this.curSpm - 40) / 120) * 100));
      document.getElementById("run-needle").style.left = `${pct}%`;

      const auraEl = document.getElementById("run-aura-status");
      if (this.auraActive) {
        auraEl.textContent = `✨ HÀO QUANG XANH (x${this.multiplier})`;
        auraEl.className = "aura-badge active";
      } else if (this.inZoneStreak > 0.2) {
        auraEl.textContent = `Đang giữ nhịp: ${this.inZoneStreak.toFixed(1)}s / 3.0s`;
        auraEl.className = "aura-badge";
      } else {
        auraEl.textContent = "Vào vùng xanh 3s để bật hào quang";
        auraEl.className = "aura-badge";
      }
    }
  }

  window.RunnerGame = new GaitRunnerGame();
})();
