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
    this.lastDrawAt = 0;
    this.prevLevels = [];
    this.glyphSprites = null;
    this.glyphDpr = 0;
    this.glyphCellW = 0;
    this.glyphCellH = 0;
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
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.72;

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
    if (mode === 'wave') mode = 'bars';
    if (mode !== 'off' && mode !== 'bars' && mode !== 'mirror') {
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
    const box = this.canvas.getBoundingClientRect();
    const cssW = Math.max(200, Math.round(box.width || Math.min(1058, window.innerWidth - 64)));
    const cssH = 64;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.canvas.style.height = `${cssH}px`;
    }
    this._ensureGlyphSprites(dpr);
  }

  _ensureGlyphSprites(dpr) {
    if (this.glyphSprites && this.glyphDpr === dpr) return;
    this.glyphDpr = dpr;
    const fontSize = Math.round(12 * dpr);
    const cellW = Math.round(14 * dpr);
    const cellH = Math.round(10 * dpr);
    this.glyphCellW = cellW;
    this.glyphCellH = cellH;

    const specs = [
      ['hash', '#', '#a8a8a8'],
      ['eq', '=', '#c8c8c8'],
      ['colon', ':', '#dfdfdf'],
      ['peak', '^', '#f2f2f2'],
      ['dot', '.', '#f2f2f2'],
      ['idle', '.', 'rgba(130, 130, 130, 0.35)'],
    ];
    this.glyphSprites = {};
    for (const [key, ch, color] of specs) {
      const tile = document.createElement('canvas');
      tile.width = cellW;
      tile.height = cellH;
      const tctx = tile.getContext('2d');
      tctx.font = `700 ${fontSize}px ui-monospace, "Cascadia Mono", "Consolas", monospace`;
      tctx.textAlign = 'center';
      tctx.textBaseline = 'middle';
      tctx.fillStyle = color;
      tctx.fillText(ch, cellW / 2, cellH / 2 + 0.5 * dpr);
      this.glyphSprites[key] = tile;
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
    const tick = (now) => {
      if (this.visMode === 'off' || document.hidden || !this.analyser) {
        this.rafId = null;
        return;
      }
      if (!this._anyPlaying()) {
        this._drawFrame(true);
        this.rafId = null;
        return;
      }
      if (now - this.lastDrawAt >= 33) {
        this.lastDrawAt = now;
        this._drawFrame(false);
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _drawFrame(idle) {
    const ctx = this.canvasCtx;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this._ensureGlyphSprites(dpr);

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const rows = 6;
    const cellW = this.glyphCellW || Math.round(14 * dpr);
    const cellH = this.glyphCellH || Math.round(10 * dpr);
    const totalCols = Math.max(16, Math.min(72, Math.floor(w / cellW)));
    const strideX = w / totalCols;
    const padX = (strideX - cellW) / 2;
    const baseBottom = h - 2 * dpr;

    if (this.prevLevels.length !== totalCols) {
      this.prevLevels = new Array(totalCols).fill(0);
    }

    const sprites = this.glyphSprites;
    const drawAsciiCol = (colIdx, levelFloat) => {
      const x = Math.round(colIdx * strideX + padX);
      const lit = Math.max(0, Math.min(rows, Math.round(levelFloat * rows)));
      if (lit === 0) {
        const y = Math.round(baseBottom - cellH);
        ctx.drawImage(sprites.idle, x, y);
        return;
      }
      for (let r = 0; r < lit; r++) {
        const y = Math.round(baseBottom - (r + 1) * cellH);
        let tile = sprites.hash;
        if (r === lit - 1) {
          tile = lit === rows ? sprites.peak : sprites.dot;
        } else if (r >= rows - 2) {
          tile = sprites.colon;
        } else if (r >= 2) {
          tile = sprites.eq;
        }
        ctx.drawImage(tile, x, y);
      }
    };

    if (idle) {
      for (let c = 0; c < totalCols; c++) {
        this.prevLevels[c] = 0;
        drawAsciiCol(c, 0);
      }
      return;
    }

    this.analyser.getByteFrequencyData(this.freqData);
    const maxBin = Math.max(24, Math.floor(this.freqData.length * 0.78));

    const sampleBand = (idx, count) => {
      const t0 = idx / Math.max(1, count);
      const t1 = (idx + 1) / Math.max(1, count);
      const b0 = Math.max(1, Math.min(maxBin - 1, Math.floor(Math.pow(t0, 1.75) * maxBin)));
      const b1 = Math.max(b0 + 1, Math.min(maxBin, Math.floor(Math.pow(t1, 1.75) * maxBin)));
      let sum = 0;
      let peak = 0;
      for (let b = b0; b < b1; b++) {
        const v = this.freqData[b] / 255;
        sum += v;
        if (v > peak) peak = v;
      }
      const avg = sum / Math.max(1, b1 - b0);
      const blended = avg * 0.55 + peak * 0.45;
      const tilt = 1 + 0.85 * t0;
      return Math.max(0, Math.min(1, Math.pow(blended * tilt, 0.85)));
    };

    if (this.visMode === 'bars') {
      for (let c = 0; c < totalCols; c++) {
        const target = sampleBand(c, totalCols);
        const cur = Math.max(target, this.prevLevels[c] * 0.8);
        this.prevLevels[c] = cur;
        drawAsciiCol(c, cur);
      }
    } else if (this.visMode === 'mirror') {
      const half = Math.floor(totalCols / 2);
      for (let i = 0; i < half; i++) {
        const target = sampleBand(i, half);
        const cur = Math.max(target, this.prevLevels[i] * 0.8);
        this.prevLevels[i] = cur;
        drawAsciiCol(half + i, cur);
        drawAsciiCol(half - 1 - i, cur);
      }
    }
  }
}

module.exports = {
  DesktopAudioEngine,
  EQ_FREQS,
  EQ_LABELS,
  EQ_PRESETS,
};
