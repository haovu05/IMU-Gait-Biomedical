/**
 * Web Audio API Offline Synthesizer (Zero MP3/WAV dependencies)
 * Synthesizes sound effects for Penalty Showdown 3D & Gait Runner 2.5D.
 */
(function () {
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.enabled = true;
    }

    _ensure() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    setEnabled(on) {
      this.enabled = !!on;
    }

    // Punchy soccer ball kick thump
    playKick(powerNorm = 0.7) {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      const fStart = 150 + powerNorm * 90;
      osc.frequency.setValueAtTime(fStart, t);
      osc.frequency.exponentialRampToValueAtTime(38, t + 0.14);

      gain.gain.setValueAtTime(0.45 * (0.6 + 0.4 * powerNorm), t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.17);

      // Short impact snap noise
      this._noiseBurst(0.06, 900, 0.22 * powerNorm);
    }

    // Referee whistle + synthesized crowd cheer + arcade triad
    playGoal() {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;

      // Whistle trill
      const wOsc = ctx.createOscillator();
      const wGain = ctx.createGain();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      wOsc.type = "sine";
      wOsc.frequency.setValueAtTime(2850, t);
      lfo.frequency.setValueAtTime(32, t);
      lfoGain.gain.setValueAtTime(120, t);
      lfo.connect(lfoGain);
      lfoGain.connect(wOsc.frequency);

      wGain.gain.setValueAtTime(0.001, t);
      wGain.gain.linearRampToValueAtTime(0.14, t + 0.03);
      wGain.gain.setValueAtTime(0.14, t + 0.34);
      wGain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);

      wOsc.connect(wGain);
      wGain.connect(ctx.destination);
      wOsc.start(t);
      lfo.start(t);
      wOsc.stop(t + 0.46);
      lfo.stop(t + 0.46);

      // Crowd roar (bandpass filtered pink-ish noise swell)
      const dur = 1.35;
      const bufSize = Math.floor(ctx.sampleRate * dur);
      const buffer = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < bufSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.08) * 1.5;
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(850, t);
      bp.Q.setValueAtTime(0.9, t);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, t + 0.05);
      nGain.gain.linearRampToValueAtTime(0.26, t + 0.28);
      nGain.gain.exponentialRampToValueAtTime(0.001, t + dur);

      src.connect(bp);
      bp.connect(nGain);
      nGain.connect(ctx.destination);
      src.start(t + 0.05);

      // Victory arpeggio chord
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        const st = t + 0.08 + idx * 0.07;
        osc.frequency.setValueAtTime(freq, st);
        g.gain.setValueAtTime(0.13, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.42);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(st);
        osc.stop(st + 0.45);
      });
    }

    // Metallic crossbar / post "coong"
    playPost() {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      const freqs = [340, 527, 892, 1340];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = idx === 0 ? "triangle" : "sine";
        osc.frequency.setValueAtTime(f, t);
        g.gain.setValueAtTime(0.22 / (idx + 1), t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.55 - idx * 0.08);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.58);
      });
    }

    // Goalkeeper save thud
    playSave() {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(190, t);
      osc.frequency.exponentialRampToValueAtTime(60, t + 0.18);
      g.gain.setValueAtTime(0.35, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.22);
      this._noiseBurst(0.12, 500, 0.16);
    }

    // Rhythmic footstep tick for Gait Runner / Run-up
    playStep(inZone = false) {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(inZone ? 660 : 420, t);
      osc.frequency.exponentialRampToValueAtTime(inZone ? 330 : 210, t + 0.045);
      g.gain.setValueAtTime(0.08, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.055);
    }

    // Upward swoosh for jump
    playJump() {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(240, t);
      osc.frequency.exponentialRampToValueAtTime(680, t + 0.16);
      g.gain.setValueAtTime(0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.19);
    }

    // Bright chime for collecting energy orb
    playOrb() {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      [880, 1318.5].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "sine";
        const st = t + idx * 0.045;
        osc.frequency.setValueAtTime(f, st);
        g.gain.setValueAtTime(0.14, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.16);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(st);
        osc.stop(st + 0.17);
      });
    }

    // Aura activation chord
    playAura() {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      [440, 554.37, 659.25, 880].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        const st = t + idx * 0.05;
        osc.frequency.setValueAtTime(f, st);
        g.gain.setValueAtTime(0.12, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.4);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(st);
        osc.stop(st + 0.42);
      });
    }

    // Obstacle hit crunch
    playHit() {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(140, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.24);
      g.gain.setValueAtTime(0.25, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.28);
      this._noiseBurst(0.15, 320, 0.2);
    }

    _noiseBurst(duration, cutoffHz, volume) {
      const ctx = this._ensure();
      if (!ctx) return;
      const t = ctx.currentTime;
      const len = Math.floor(ctx.sampleRate * duration);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(cutoffHz, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(volume, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + duration);
      src.connect(lp);
      lp.connect(g);
      g.connect(ctx.destination);
      src.start(t);
    }
  }

  window.SoundFX = new SoundEngine();
})();
