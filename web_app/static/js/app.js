/**
 * Main Application Orchestrator:
 * - WebSocket client (/ws) with auto-reconnect
 * - Global Controls (Source Real/Mock, Mode WALK/INPLACE, Sound, Calib K, CSV Recorder)
 * - 50Hz High-Fidelity Keyboard Mock IMU Simulator for testing Dashboard + 2 Games without hardware
 */
(function () {
  const AppState = {
    ws: null,
    wsConnected: false,
    espConnected: false,
    mpuOk: false,
    mockMode: false,
    gaitMode: "WALK",
    calibK: 1.0,
    recording: false,
    recordedCount: 0,
    soundEnabled: true,
    activeTab: "dashboard",
    mockAutoWalk: false,
  };
  window.ImuAppState = AppState;

  // ==================== MOCK SIMULATOR STATE (50 HZ) ====================
  const MockSim = {
    steps: 0,
    spm: 0,
    v: 0,
    stride: 1.28,
    phase: 0,
    lastTapMs: 0,
    tapIntervals: [],
    pendingJump: 0,
    jumpImpulseTimer: 0,
    autowalkTick: 0,
  };

  function mockRegisterStep() {
    const now = performance.now();
    MockSim.steps += 1;
    if (MockSim.lastTapMs > 0) {
      const dtSec = (now - MockSim.lastTapMs) / 1000;
      if (dtSec >= 0.22 && dtSec <= 2.2) {
        const instSpm = Math.min(195, 60 / dtSec);
        MockSim.spm = MockSim.spm < 5 ? instSpm : MockSim.spm * 0.55 + instSpm * 0.45;
        MockSim.stride = 0.85 + 0.0042 * MockSim.spm;
        MockSim.v = (MockSim.stride * (MockSim.spm / 60)) * 0.5;
      }
    } else {
      MockSim.spm = 100;
      MockSim.v = 1.12;
    }
    MockSim.lastTapMs = now;
  }

  function stepMockSimulator() {
    if (!AppState.mockMode) return;
    const now = performance.now();

    if (AppState.mockAutoWalk) {
      MockSim.autowalkTick += 0.02;
      // Smoothly oscillate around ~106 SPM
      MockSim.spm = 104 + Math.sin(MockSim.autowalkTick * 0.6) * 8;
      MockSim.stride = 1.32;
      MockSim.v = (MockSim.stride * (MockSim.spm / 60)) * 0.5;
      MockSim.lastTapMs = now;
      if (Math.floor(MockSim.autowalkTick * 1.75) > MockSim.steps) {
        MockSim.steps++;
      }
    } else if (MockSim.lastTapMs > 0 && now - MockSim.lastTapMs > 1300) {
      MockSim.spm *= 0.92;
      MockSim.v *= 0.92;
      if (MockSim.spm < 2) { MockSim.spm = 0; MockSim.v = 0; }
    }

    const hz = MockSim.spm / 60;
    MockSim.phase += hz * Math.PI * 0.02 * 2;
    const walking = MockSim.spm > 12;
    const sinP = Math.sin(MockSim.phase);
    const stance = (!walking || sinP < -0.15) ? 1 : 0;

    let ax = walking ? (stance ? 0.03 : 0.85 * Math.sin(MockSim.phase * 2)) : 0.01;
    let ay = walking ? (stance ? -0.02 : 0.45 * Math.cos(MockSim.phase)) : -0.01;
    let az = walking ? (stance ? 1.0 : 1.0 + 0.72 * Math.abs(sinP)) : 1.0;
    let gmag = walking ? (stance ? 10 : 140 + 180 * Math.abs(sinP)) : 2.5;

    if (MockSim.jumpImpulseTimer > 0) {
      MockSim.jumpImpulseTimer -= 0.02;
      az += 1.65;
      gmag += 240;
    }

    const amag = Math.hypot(ax, ay, az);
    const pkt = {
      t: Math.floor(now),
      mpu: 1,
      mode: AppState.gaitMode,
      ax: Number(ax.toFixed(3)),
      ay: Number(ay.toFixed(3)),
      az: Number(az.toFixed(3)),
      amag: Number(amag.toFixed(3)),
      gmag: Number(gmag.toFixed(1)),
      stance,
      v: Number(MockSim.v.toFixed(2)),
      spm: Number(MockSim.spm.toFixed(1)),
      hz: Number(hz.toFixed(2)),
      stride: Number((walking ? MockSim.stride : 0).toFixed(2)),
      steps: MockSim.steps,
      kick: 0,
      kpow: 0,
      kdir: 0,
      jump: MockSim.pendingJump,
      cal: 0,
    };
    MockSim.pendingJump = 0;

    dispatchImuPacket(pkt);

    // Forward mock packet to backend when CSV recording is active
    if (AppState.recording && AppState.ws && AppState.ws.readyState === WebSocket.OPEN) {
      AppState.ws.send(JSON.stringify({ type: "mock_sample", data: pkt }));
      AppState.recordedCount++;
      document.getElementById("rec-count").textContent = String(AppState.recordedCount);
    }
  }

  // ==================== TELEMETRY DISPATCH ====================
  function dispatchImuPacket(pkt) {
    // Show calibration banner if ESP32 is calibrating
    const banner = document.getElementById("global-banner");
    if (!AppState.mockMode && Number(pkt.cal) === 1) {
      banner.textContent = "⏳ Đang hiệu chuẩn tĩnh Gyro Bias trên ESP32 (2 giây)... Vui lòng giữ yên cổ chân!";
      banner.classList.remove("hidden");
    } else if (!AppState.mockMode) {
      banner.classList.add("hidden");
    }

    if (window.DashboardModule) {
      window.DashboardModule.onImuData(pkt, AppState.calibK);
    }
    if (window.PenaltyGame) {
      window.PenaltyGame.onImuData(pkt);
    }
    if (window.RunnerGame) {
      window.RunnerGame.onImuData(pkt, AppState.calibK, AppState.gaitMode);
    }
  }

  // ==================== WEBSOCKET CLIENT ====================
  function connectWebSocket() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    AppState.ws = ws;

    ws.onopen = () => {
      AppState.wsConnected = true;
      wsSend({ type: "config", mock_mode: AppState.mockMode, calib_k: AppState.calibK });
    };

    ws.onmessage = (evt) => {
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch (_) {
        return;
      }

      if (msg.type === "status") {
        AppState.espConnected = !!msg.esp_connected;
        AppState.mpuOk = !!msg.mpu_ok;
        AppState.recordedCount = Number(msg.recorded_count || 0);
        updateConnectionPills();
        document.getElementById("rec-count").textContent = String(AppState.recordedCount);
        document.getElementById("btn-export-csv").disabled = AppState.recordedCount === 0;
      } else if (msg.type === "imu") {
        AppState.espConnected = true;
        AppState.mpuOk = !!msg.mpu_ok;
        AppState.recordedCount = Number(msg.recorded_count || 0);
        updateConnectionPills();
        if (AppState.recording) {
          document.getElementById("rec-count").textContent = String(AppState.recordedCount);
        }
        if (!AppState.mockMode && msg.data) {
          dispatchImuPacket(msg.data);
        }
      }
    };

    ws.onclose = () => {
      AppState.wsConnected = false;
      AppState.espConnected = false;
      updateConnectionPills();
      setTimeout(connectWebSocket, 1500);
    };
  }

  function wsSend(obj) {
    if (AppState.ws && AppState.ws.readyState === WebSocket.OPEN) {
      AppState.ws.send(JSON.stringify(obj));
    }
  }

  function sendEspCommand(cmd) {
    wsSend({ type: "cmd", cmd });
    fetch("/api/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cmd }),
    }).catch(() => {});
  }

  // ==================== UI SYNC ====================
  function updateConnectionPills() {
    const pillEsp = document.getElementById("pill-esp");
    const pillMpu = document.getElementById("pill-mpu");

    if (AppState.mockMode) {
      pillEsp.className = "status-pill mock";
      pillEsp.innerHTML = '<span class="dot"></span> ESP32: MOCK';
      pillMpu.className = "status-pill mock";
      pillMpu.innerHTML = '<span class="dot"></span> MPU6050: Giả lập';
      return;
    }

    if (AppState.espConnected) {
      pillEsp.className = "status-pill online";
      pillEsp.innerHTML = '<span class="dot"></span> ESP32: Kết nối';
      if (AppState.mpuOk) {
        pillMpu.className = "status-pill online";
        pillMpu.innerHTML = '<span class="dot"></span> MPU6050: OK';
      } else {
        pillMpu.className = "status-pill error";
        pillMpu.innerHTML = '<span class="dot"></span> MPU6050: Lỗi I2C';
      }
    } else {
      pillEsp.className = "status-pill offline";
      pillEsp.innerHTML = '<span class="dot"></span> ESP32: Chờ UDP';
      pillMpu.className = "status-pill offline";
      pillMpu.innerHTML = '<span class="dot"></span> MPU6050: --';
    }
  }

  function setMockMode(on) {
    AppState.mockMode = !!on;
    document.getElementById("btn-source-real").classList.toggle("active", !AppState.mockMode);
    document.getElementById("btn-source-mock").classList.toggle("active", AppState.mockMode);

    document.getElementById("btn-mock-autowalk").classList.toggle("hidden", !AppState.mockMode);
    document.getElementById("dash-mock-hint").classList.toggle("hidden", !AppState.mockMode);
    document.getElementById("pen-mock-help").classList.toggle("hidden", !AppState.mockMode);
    document.getElementById("run-mock-help").classList.toggle("hidden", !AppState.mockMode);

    const banner = document.getElementById("global-banner");
    if (AppState.mockMode) {
      banner.textContent = "🎮 CHẾ ĐỘ GIẢ LẬP BÀN PHÍM (MOCK MODE) ĐANG BẬT — Bạn có thể test Dashboard & 2 Game không cần ESP32.";
      banner.classList.remove("hidden");
    } else {
      AppState.mockAutoWalk = false;
      banner.classList.add("hidden");
    }

    wsSend({ type: "config", mock_mode: AppState.mockMode });
    updateConnectionPills();
  }

  function setGaitMode(mode) {
    AppState.gaitMode = mode === "INPLACE" ? "INPLACE" : "WALK";
    document.getElementById("btn-mode-walk").classList.toggle("active", AppState.gaitMode === "WALK");
    document.getElementById("btn-mode-inplace").classList.toggle("active", AppState.gaitMode === "INPLACE");
    sendEspCommand(`MODE:${AppState.gaitMode}`);
  }

  function switchTab(tabName) {
    AppState.activeTab = tabName;
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      p.classList.toggle("active", p.id === `tab-${tabName}`);
    });
    if (window.PenaltyGame) window.PenaltyGame.setActive(tabName === "penalty");
    if (window.RunnerGame) window.RunnerGame.setActive(tabName === "runner");
  }

  // ==================== BOOTSTRAP ====================
  window.addEventListener("DOMContentLoaded", () => {
    // Initialize modules
    if (window.DashboardModule) window.DashboardModule.init();
    if (window.PenaltyGame) window.PenaltyGame.init();
    if (window.RunnerGame) window.RunnerGame.init();

    // Tab navigation
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Source toggle
    document.getElementById("btn-source-real").addEventListener("click", () => setMockMode(false));
    document.getElementById("btn-source-mock").addEventListener("click", () => setMockMode(true));

    // Gait mode toggle
    document.getElementById("btn-mode-walk").addEventListener("click", () => setGaitMode("WALK"));
    document.getElementById("btn-mode-inplace").addEventListener("click", () => setGaitMode("INPLACE"));

    // Sound toggle
    const soundBtn = document.getElementById("btn-sound");
    soundBtn.addEventListener("click", () => {
      AppState.soundEnabled = !AppState.soundEnabled;
      soundBtn.textContent = AppState.soundEnabled ? "🔊" : "🔇";
      soundBtn.classList.toggle("active", AppState.soundEnabled);
      if (window.SoundFX) window.SoundFX.setEnabled(AppState.soundEnabled);
    });

    // Dashboard Quick Controls
    document.getElementById("btn-calib").addEventListener("click", () => {
      sendEspCommand("CALIB");
      const banner = document.getElementById("global-banner");
      banner.textContent = "🎯 Đã gửi lệnh Hiệu chuẩn Gyro Bias (CALIB) tới ESP32 (192.168.4.1:4210)!";
      banner.classList.remove("hidden");
      setTimeout(() => { if (!AppState.mockMode) banner.classList.add("hidden"); }, 2400);
    });

    document.getElementById("btn-reset").addEventListener("click", () => {
      sendEspCommand("RESET");
      MockSim.steps = 0;
      MockSim.spm = 0;
      MockSim.v = 0;
      if (window.DashboardModule) window.DashboardModule.resetVisuals();
    });

    const autoBtn = document.getElementById("btn-mock-autowalk");
    autoBtn.addEventListener("click", () => {
      AppState.mockAutoWalk = !AppState.mockAutoWalk;
      autoBtn.textContent = AppState.mockAutoWalk ? "⏸ Dừng bước mẫu" : "▶ Chạy bước mẫu (Mock)";
    });

    // Calibration Factor K slider + number sync
    const kRange = document.getElementById("input-k-range");
    const kNum = document.getElementById("input-k-num");
    const applyK = (val) => {
      const k = Math.max(0.1, Math.min(5.0, Number(val) || 1.0));
      AppState.calibK = k;
      kRange.value = String(Math.min(2.0, Math.max(0.5, k)));
      kNum.value = k.toFixed(2);
      document.getElementById("kpi-k-badge").textContent = k.toFixed(2);
      wsSend({ type: "config", calib_k: k });
    };
    kRange.addEventListener("input", () => applyK(kRange.value));
    kNum.addEventListener("change", () => applyK(kNum.value));

    // CSV Session Recorder
    const recBtn = document.getElementById("btn-record");
    const expBtn = document.getElementById("btn-export-csv");
    recBtn.addEventListener("click", async () => {
      if (!AppState.recording) {
        AppState.recording = true;
        AppState.recordedCount = 0;
        document.getElementById("rec-count").textContent = "0";
        recBtn.textContent = "⏹ Dừng ghi & Lưu";
        recBtn.className = "btn btn-danger";
        expBtn.disabled = true;
        wsSend({ type: "record", action: "start" });
        await fetch("/api/record/start", { method: "POST" }).catch(() => {});
      } else {
        AppState.recording = false;
        recBtn.textContent = "⏺ Bắt đầu ghi CSV";
        recBtn.className = "btn btn-emerald";
        wsSend({ type: "record", action: "stop" });
        const res = await fetch("/api/record/stop", { method: "POST" }).then((r) => r.json()).catch(() => null);
        if (res && typeof res.count === "number") {
          AppState.recordedCount = res.count;
          document.getElementById("rec-count").textContent = String(res.count);
        }
        expBtn.disabled = AppState.recordedCount === 0;
        if (AppState.recordedCount > 0) {
          window.location.href = "/api/record/csv";
        }
      }
    });

    expBtn.addEventListener("click", () => {
      window.location.href = "/api/record/csv";
    });

    // Global Keyboard Dispatcher (for Mock Mode + Games)
    window.addEventListener("keydown", (e) => {
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT")) return;

      if (AppState.activeTab === "penalty" && window.PenaltyGame) {
        window.PenaltyGame.handleKeyDown(e);
        return;
      }

      if (AppState.activeTab === "runner") {
        if (AppState.mockMode && (e.code === "KeyD" || e.code === "KeyW") && !e.repeat) {
          e.preventDefault();
          mockRegisterStep();
        }
        if (window.RunnerGame) window.RunnerGame.handleKeyDown(e);
        return;
      }

      // Dashboard Mock shortcuts
      if (AppState.mockMode && AppState.activeTab === "dashboard") {
        if ((e.code === "KeyD" || e.code === "KeyW") && !e.repeat) {
          e.preventDefault();
          mockRegisterStep();
        } else if (e.code === "Space" && !e.repeat) {
          e.preventDefault();
          MockSim.pendingJump = 1;
          MockSim.jumpImpulseTimer = 0.16;
        }
      }
    });

    window.addEventListener("keyup", (e) => {
      if (AppState.activeTab === "penalty" && window.PenaltyGame) {
        window.PenaltyGame.handleKeyUp(e);
      }
    });

    // Connect WebSocket & start 50Hz Mock loop
    connectWebSocket();
    setInterval(stepMockSimulator, 20);
  });
})();
