/**
 * Tab 1: Biomedical Gait Dashboard (Chart.js v4 Offline, 5-second rolling window)
 */
(function () {
  const MAX_POINTS = 250; // 5 seconds at 50 Hz

  class BiomedicalDashboard {
    constructor() {
      this.labels = new Array(MAX_POINTS).fill("");
      this.axData = new Array(MAX_POINTS).fill(0);
      this.ayData = new Array(MAX_POINTS).fill(0);
      this.azData = new Array(MAX_POINTS).fill(1);
      this.amagData = new Array(MAX_POINTS).fill(1);
      this.stanceFlags = new Array(MAX_POINTS).fill(1);

      this.vData = new Array(MAX_POINTS).fill(0);
      this.spmData = new Array(MAX_POINTS).fill(0);

      // Build X-axis time labels (-5.0s -> 0.0s)
      for (let i = 0; i < MAX_POINTS; i++) {
        const sec = -((MAX_POINTS - 1 - i) / 50);
        this.labels[i] = (i % 50 === 0 || i === MAX_POINTS - 1) ? `${sec.toFixed(0)}s` : "";
      }

      this.dirty = false;
      this.lastDrawTs = 0;
      this.chartAccel = null;
      this.chartGait = null;
      this.els = {};
    }

    init() {
      this.els = {
        vMs: document.getElementById("kpi-v-ms"),
        vKmh: document.getElementById("kpi-v-kmh"),
        kBadge: document.getElementById("kpi-k-badge"),
        spm: document.getElementById("kpi-spm"),
        hz: document.getElementById("kpi-hz"),
        steps: document.getElementById("kpi-steps"),
        stride: document.getElementById("kpi-stride"),
        phaseBadge: document.getElementById("phase-badge"),
        amag: document.getElementById("kpi-amag"),
        gmag: document.getElementById("kpi-gmag"),
      };

      this._initCharts();
      this._startRenderLoop();
    }

    _initCharts() {
      if (typeof window.Chart === "undefined") return;
      const self = this;

      // Custom plugin: shade ZUPT STANCE regions in translucent emerald behind accel curves
      const zuptShadePlugin = {
        id: "zuptShade",
        beforeDatasetsDraw(chart) {
          const { ctx, chartArea, scales } = chart;
          if (!chartArea || !scales.x) return;
          const flags = self.stanceFlags;
          const xScale = scales.x;
          ctx.save();
          ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
          let inBlock = false;
          let startX = 0;
          for (let i = 0; i < flags.length; i++) {
            const x = xScale.getPixelForValue(i);
            if (flags[i] === 1 && !inBlock) {
              inBlock = true;
              startX = x;
            } else if (flags[i] === 0 && inBlock) {
              inBlock = false;
              ctx.fillRect(startX, chartArea.top, Math.max(1, x - startX), chartArea.bottom - chartArea.top);
            }
          }
          if (inBlock) {
            const endX = xScale.getPixelForValue(flags.length - 1);
            ctx.fillRect(startX, chartArea.top, Math.max(1, endX - startX), chartArea.bottom - chartArea.top);
          }
          ctx.restore();
        },
      };

      const accelCtx = document.getElementById("chart-accel").getContext("2d");
      this.chartAccel = new window.Chart(accelCtx, {
        type: "line",
        data: {
          labels: this.labels,
          datasets: [
            { label: "ax", data: this.axData, borderColor: "#f87171", borderWidth: 1.3, pointRadius: 0, tension: 0.1 },
            { label: "ay", data: this.ayData, borderColor: "#34d399", borderWidth: 1.3, pointRadius: 0, tension: 0.1 },
            { label: "az", data: this.azData, borderColor: "#60a5fa", borderWidth: 1.3, pointRadius: 0, tension: 0.1 },
            { label: "||a||", data: this.amagData, borderColor: "#fbbf24", borderWidth: 2.2, pointRadius: 0, tension: 0.15 },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          normalized: true,
          plugins: { legend: { display: false }, tooltip: { enabled: false } },
          scales: {
            x: {
              grid: { color: "rgba(148,163,184,0.08)" },
              ticks: { color: "#94a3b8", maxRotation: 0, autoSkip: false },
            },
            y: {
              min: -3.5,
              max: 4.5,
              grid: { color: "rgba(148,163,184,0.12)" },
              ticks: { color: "#94a3b8" },
              title: { display: true, text: "Gia tốc (g)", color: "#94a3b8", font: { size: 11 } },
            },
          },
        },
        plugins: [zuptShadePlugin],
      });

      const gaitCtx = document.getElementById("chart-gait").getContext("2d");
      this.chartGait = new window.Chart(gaitCtx, {
        type: "line",
        data: {
          labels: this.labels,
          datasets: [
            {
              label: "Vận tốc (m/s)",
              data: this.vData,
              yAxisID: "yV",
              borderColor: "#22d3ee",
              backgroundColor: "rgba(34, 211, 238, 0.12)",
              fill: true,
              borderWidth: 2.4,
              pointRadius: 0,
              tension: 0.2,
            },
            {
              label: "Tần số (SPM)",
              data: this.spmData,
              yAxisID: "ySpm",
              borderColor: "#c084fc",
              borderWidth: 2.2,
              pointRadius: 0,
              tension: 0.2,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          normalized: true,
          plugins: { legend: { display: false }, tooltip: { enabled: false } },
          scales: {
            x: {
              grid: { color: "rgba(148,163,184,0.08)" },
              ticks: { color: "#94a3b8", maxRotation: 0, autoSkip: false },
            },
            yV: {
              type: "linear",
              position: "left",
              min: 0,
              max: 3.5,
              grid: { color: "rgba(148,163,184,0.12)" },
              ticks: { color: "#22d3ee" },
              title: { display: true, text: "m/s", color: "#22d3ee", font: { size: 11 } },
            },
            ySpm: {
              type: "linear",
              position: "right",
              min: 0,
              max: 180,
              grid: { drawOnChartArea: false },
              ticks: { color: "#c084fc" },
              title: { display: true, text: "SPM", color: "#c084fc", font: { size: 11 } },
            },
          },
        },
      });
    }

    onImuData(pkt, calibK) {
      const vScaled = (Number(pkt.v) || 0) * calibK;
      const spm = Number(pkt.spm) || 0;
      const hz = Number(pkt.hz) || spm / 60;
      const stride = (Number(pkt.stride) || 0) * calibK;
      const steps = Math.floor(Number(pkt.steps) || 0);
      const ax = Number(pkt.ax) || 0;
      const ay = Number(pkt.ay) || 0;
      const az = Number(pkt.az) || 1;
      const amag = Number(pkt.amag) || Math.hypot(ax, ay, az);
      const gmag = Number(pkt.gmag) || 0;
      const stance = Number(pkt.stance) === 1 ? 1 : 0;

      // Update KPI cards
      if (this.els.vMs) {
        this.els.vMs.textContent = vScaled.toFixed(2);
        this.els.vKmh.textContent = (vScaled * 3.6).toFixed(1);
        this.els.kBadge.textContent = calibK.toFixed(2);
        this.els.spm.textContent = spm.toFixed(1);
        this.els.hz.textContent = hz.toFixed(2);
        this.els.steps.textContent = String(steps);
        this.els.stride.textContent = stride.toFixed(2);
        this.els.amag.textContent = amag.toFixed(2);
        this.els.gmag.textContent = gmag.toFixed(0);

        if (stance === 1) {
          this.els.phaseBadge.textContent = "STANCE — CHẠM ĐẤT";
          this.els.phaseBadge.className = "phase-badge stance";
        } else {
          this.els.phaseBadge.textContent = "SWING — ĐANG VUNG";
          this.els.phaseBadge.className = "phase-badge swing";
        }
      }

      // Shift rolling buffers
      this.axData.shift(); this.axData.push(ax);
      this.ayData.shift(); this.ayData.push(ay);
      this.azData.shift(); this.azData.push(az);
      this.amagData.shift(); this.amagData.push(amag);
      this.stanceFlags.shift(); this.stanceFlags.push(stance);

      this.vData.shift(); this.vData.push(vScaled);
      this.spmData.shift(); this.spmData.push(spm);
      this.dirty = true;
    }

    resetVisuals() {
      this.vData.fill(0);
      this.spmData.fill(0);
      if (this.els.steps) this.els.steps.textContent = "0";
      if (this.els.stride) this.els.stride.textContent = "0.00";
      if (this.els.vMs) this.els.vMs.textContent = "0.00";
      if (this.els.vKmh) this.els.vKmh.textContent = "0.0";
      if (this.els.spm) this.els.spm.textContent = "0.0";
      if (this.els.hz) this.els.hz.textContent = "0.00";
      this.dirty = true;
    }

    _startRenderLoop() {
      const tick = (now) => {
        // Throttle chart redraw to ~25 FPS for low CPU usage on integrated GPUs
        if (this.dirty && now - this.lastDrawTs >= 40) {
          const panel = document.getElementById("tab-dashboard");
          if (panel && panel.classList.contains("active")) {
            if (this.chartAccel) this.chartAccel.update("none");
            if (this.chartGait) this.chartGait.update("none");
            this.dirty = false;
            this.lastDrawTs = now;
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }

  window.DashboardModule = new BiomedicalDashboard();
})();
