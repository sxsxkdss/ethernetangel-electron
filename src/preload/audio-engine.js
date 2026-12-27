'use strict';

const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_LABELS = ['32', '64', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];

const EQ_PRESETS = {
  flat:       [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  bass:       [6, 5, 4, 2, 0, 0, 0, 1, 1, 2],
  treble:     [-1, -1, 0, 0, 1, 2, 4, 5, 6, 6],
  vocal:      [-2, -2, -1, 1, 4, 4, 3, 1, 0, -1],
  club:       [5, 4, 2, 0, 1, 2, 3, 2, 3, 4],
  electronic: [5, 4, 1, 0, -2, 1, 0, 2, 4, 5],
  rock:       [4, 3, 1, -1, -2, 0, 2, 3, 4, 4],
  lofi:       [3, 2, 1, 1, 0, -1, -3, -4, -6, -7],
};

function dbToLinear(db) {
  return Math.pow(10, (Number(db) || 0) / 20);
}

class DesktopAudioEngine {
  constructor() {
    this.ctx = null;
    this.preampNode = null;
    this.filters = [];
    this.analyser = null;
    this.connectedElements = new WeakSet();
    this.observedElements = new WeakSet();
    this.observer = null;
    this.dockObserver = null;

    this.eqConfig = {
      enabled: false,
      preset: 'flat',
      preamp: 0,
      bands: EQ_PRESETS.flat.slice(),
    };
    this.visMode = 'off';

    this.canvas = null;
    this.canvasCtx = null;
    this.rafId = null;
    this.freqData = null;
    this.timeData = null;
  }

  init(eqConfig, visMode) {
    if (eqConfig) this.eqConfig = { ...this.eqConfig, ...eqConfig };
    if (visMode) this.visMode = visMode;

    this._ensureCanvas();
    this._scanAudioElements();
    this._observeDom();

    if (this._shouldAttachGraph()) {
      this._ensureGraph();
      this._connectAllAudio();
      this.applyEqConfig(this.eqConfig);
    }

    this._syncVisualizerLoop();
  }

  _shouldAttachGraph() {
    return Boolean(this.eqConfig?.enabled) || this.visMode !== 'off';
  }

  _ensureGraph() {
    if (this.ctx) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;

    const ctx = new AC();
    const preamp = ctx.createGain();
    preamp.gain.value = 1;

    const filters = EQ_FREQS.map((freq, idx) => {
      const f = ctx.createBiquadFilter();
      if (idx === 0) f.type = 'lowshelf';
      else if (idx === EQ_FREQS.length - 1) f.type = 'highshelf';
      else f.type = 'peaking';
      f.frequency.value = freq;
      f.Q.value = 1.4;
      f.gain.value = 0;
      return f;
    });

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;

    let node = preamp;
    for (const f of filters) {
      node.connect(f);
      node = f;
    }
    node.connect(analyser);
    analyser.connect(ctx.destination);

    this.ctx = ctx;
    this.preampNode = preamp;
    this.filters = filters;
    this.analyser = analyser;
    this.freqData = new Uint8Array(analyser.frequencyBinCount);
    this.timeData = new Uint8Array(analyser.fftSize);
    return true;
  }

  _connectAudioElement(el) {
    if (!el || this.connectedElements.has(el) || !this.ctx || !this.preampNode) return;
    try {
      const src = this.ctx.createMediaElementSource(el);
      src.connect(this.preampNode);
      this.connectedElements.add(el);
    } catch (err) {
      // Already connected or cross-origin restricted
      console.warn('[ea-desktop] createMediaElementSource failed:', err?.message || err);
    }
  }

  _connectAllAudio() {
    if (!this.ctx) return;
    document.querySelectorAll('audio').forEach((el) => this._connectAudioElement(el));
  }

  _watchAudioElement(el) {
    if (!el || this.observedElements.has(el)) return;
    this.observedElements.add(el);
    el.addEventListener('play', () => {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this._shouldAttachGraph()) {
        this._ensureGraph();
        this._connectAudioElement(el);
        this.applyEqConfig(this.eqConfig);
      }
      this._syncVisualizerLoop();
    });
    el.addEventListener('pause', () => this._syncVisualizerLoop());
    el.addEventListener('ended', () => this._syncVisualizerLoop());

    if (this._shouldAttachGraph() && this.ctx) {
      this._connectAudioElement(el);
    }
  }

  _scanAudioElements() {
    document.querySelectorAll('audio').forEach((el) => this._watchAudioElement(el));
  }

  _observeDom() {
    if (this.observer) return;
    this.observer = new MutationObserver(() => {
      this._scanAudioElements();
      this._positionCanvas();
    });
    if (document.body) {
      this.observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  applyEqConfig(eqConfig) {
    this.eqConfig = {
      enabled: Boolean(eqConfig?.enabled),
      preset: eqConfig?.preset || 'flat',
      preamp: Number(eqConfig?.preamp) || 0,
      bands: Array.isArray(eqConfig?.bands) ? eqConfig.bands.slice(0, 10) : EQ_PRESETS.flat.slice(),
    };

    if (this.eqConfig.enabled) {
      if (this._ensureGraph()) {
        this._connectAllAudio();
        if (this.ctx.state === 'suspended' && this._anyPlaying()) {
          this.ctx.resume().catch(() => {});
        }
      }
    }

    if (!this.ctx || !this.preampNode || this.filters.length === 0) return;

    const now = this.ctx.currentTime;
    const targetPreamp = this.eqConfig.enabled ? dbToLinear(this.eqConfig.preamp) : 1;
    this.preampNode.gain.setTargetAtTime(targetPreamp, now, 0.02);

    this.filters.forEach((filter, idx) => {
      const gain = this.eqConfig.enabled ? (Number(this.eqConfig.bands[idx]) || 0) : 0;
      filter.gain.setTargetAtTime(gain, now, 0.02);
    });
  }

  setVisualizerMode(mode) {
    if (mode !== 'off' && mode !== 'bars' && mode !== 'wave' && mode !== 'mirror') {
      mode = 'off';
    }
    this.visMode = mode;
    if (mode !== 'off') {
      if (this._ensureGraph()) {
        this._connectAllAudio();
        if (this.ctx.state === 'suspended' && this._anyPlaying()) {
          this.ctx.resume().catch(() => {});
        }
      }
    }
    this._positionCanvas();
    this._syncVisualizerLoop();
  }

  _ensureCanvas() {
    if (this.canvas && this.canvas.isConnected) return this.canvas;
    const existing = document.getElementById('ea-desktop-visualizer');
    if (existing) {
      this.canvas = existing;
      this.canvasCtx = existing.getContext('2d');
      return existing;
    }
    const canvas = document.createElement('canvas');
    canvas.id = 'ea-desktop-visualizer';
    canvas.hidden = true;
    canvas.setAttribute('aria-hidden', 'true');
    document.body?.appendChild(canvas);
    this.canvas = canvas;
    this.canvasCtx = canvas.getContext('2d');

    window.addEventListener('resize', () => this._positionCanvas());
    this._positionCanvas();
    return canvas;
  }

  _positionCanvas() {
    if (!this.canvas) return;
    const dock = document.querySelector('.dock-shell') || document.getElementById('dock-bar');
    if (!dock) {
      this.canvas.hidden = true;
      return;
    }
    if (!this.dockObserver && typeof ResizeObserver !== 'undefined') {
      this.dockObserver = new ResizeObserver(() => this._positionCanvas());
      this.dockObserver.observe(dock);
    }
    const rect = dock.getBoundingClientRect();
    const bottom = Math.max(0, Math.round(window.innerHeight - rect.top));
    this.canvas.style.bottom = `${bottom}px`;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(100, window.innerWidth);
    const h = 44;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
  }

  _anyPlaying() {
    const audios = document.querySelectorAll('audio');
    for (const a of audios) {
      if (!a.paused && !a.ended && a.readyState > 1) return true;
    }
    return false;
  }

  _syncVisualizerLoop() {
    if (!this.canvas) return;
    const dock = document.querySelector('.dock-shell') || document.getElementById('dock-bar');
    const shouldShow = this.visMode !== 'off' && Boolean(dock) && !document.hidden;
    this.canvas.hidden = !shouldShow;

    if (!shouldShow || !this.analyser) {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.canvasCtx && this.canvas && !shouldShow) {
        this.canvasCtx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
      return;
    }

    this._positionCanvas();

    if (!this._anyPlaying()) {
      // Draw a flat resting hairline then pause the loop
      this._drawFrame(true);
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      return;
    }

    if (this.rafId !== null) return;
    const tick = () => {
      if (this.visMode === 'off' || document.hidden || !this.analyser) {
        this.rafId = null;
        return;
      }
      if (!this._anyPlaying()) {
        this._drawFrame(true);
        this.rafId = null;
        return;
      }
      this._drawFrame(false);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _drawFrame(idle) {
    const ctx = this.canvasCtx;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (idle) {
      ctx.fillStyle = 'rgba(92, 92, 92, 0.35)';
      ctx.fillRect(0, h - 1, w, 1);
      return;
    }

    if (this.visMode === 'bars') {
      this.analyser.getByteFrequencyData(this.freqData);
      const bins = Math.min(72, this.freqData.length);
      const gap = Math.max(2, Math.floor(w / (bins * 6)));
      const barW = Math.max(2, (w - gap * (bins - 1)) / bins);
      for (let i = 0; i < bins; i++) {
        const val = this.freqData[i] / 255;
        const barH = Math.max(1, Math.round(val * (h - 4)));
        const alpha = 0.25 + val * 0.72;
        ctx.fillStyle = val > 0.65
          ? `rgba(222, 222, 222, ${alpha.toFixed(2)})`
          : `rgba(120, 120, 120, ${alpha.toFixed(2)})`;
        const x = i * (barW + gap);
        ctx.fillRect(Math.round(x), h - barH, Math.round(barW), barH);
      }
    } else if (this.visMode === 'mirror') {
      this.analyser.getByteFrequencyData(this.freqData);
      const halfBins = 44;
      const midX = w / 2;
      const gap = Math.max(2, Math.floor(w / (halfBins * 10)));
      const barW = Math.max(2, (midX - gap * halfBins) / halfBins);
      for (let i = 0; i < halfBins; i++) {
        const val = this.freqData[i] / 255;
        const barH = Math.max(1, Math.round(val * (h - 6)));
        ctx.fillStyle = val > 0.6
          ? `rgba(222, 222, 222, ${(0.3 + val * 0.65).toFixed(2)})`
          : `rgba(92, 92, 92, ${(0.3 + val * 0.6).toFixed(2)})`;
        const offset = i * (barW + gap);
        ctx.fillRect(Math.round(midX + offset), h - barH, Math.round(barW), barH);
        ctx.fillRect(Math.round(midX - offset - barW), h - barH, Math.round(barW), barH);
      }
    } else if (this.visMode === 'wave') {
      this.analyser.getByteTimeDomainData(this.timeData);
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(222, 222, 222, 0.85)';
      ctx.lineWidth = Math.max(1, Math.round(w / 800));
      const slice = w / this.timeData.length;
      for (let i = 0; i < this.timeData.length; i++) {
        const v = (this.timeData[i] - 128) / 128;
        const x = i * slice;
        const y = h / 2 + v * (h * 0.44);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
}

module.exports = {
  DesktopAudioEngine,
  EQ_FREQS,
  EQ_LABELS,
  EQ_PRESETS,
};
