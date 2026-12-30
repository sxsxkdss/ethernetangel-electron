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
    this.connectedElements = new WeakSet();
    this.observedElements = new WeakSet();
    this.observer = null;

    this.eqConfig = {
      enabled: false,
      preset: 'flat',
      preamp: 0,
      bands: EQ_PRESETS.flat.slice(),
    };
  }

  init(eqConfig) {
    if (eqConfig) this.eqConfig = { ...this.eqConfig, ...eqConfig };
    this.pageHasDsp = false;

    window.addEventListener('ea:dsp-ready', () => {
      this.pageHasDsp = true;
      this._emitToPageDsp();
    });

    this._emitToPageDsp();
    setTimeout(() => this._emitToPageDsp(), 600);
  }

  _emitToPageDsp() {
    try {
      window.dispatchEvent(new CustomEvent('ea:desktop-eq', {
        detail: {
          enabled: Boolean(this.eqConfig?.enabled),
          preset: this.eqConfig?.preset || 'flat',
          preamp: Number(this.eqConfig?.preamp) || 0,
          bands: Array.isArray(this.eqConfig?.bands) ? this.eqConfig.bands.slice(0, 10) : EQ_PRESETS.flat.slice(),
        },
      }));
    } catch {}
  }

  _shouldAttachGraph() {
    return Boolean(this.eqConfig?.enabled);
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

    let node = preamp;
    for (const f of filters) {
      node.connect(f);
      node = f;
    }
    node.connect(ctx.destination);

    this.ctx = ctx;
    this.preampNode = preamp;
    this.filters = filters;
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
    });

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
    });
    if (document.body) {
      this.observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  _anyPlaying() {
    const audios = document.querySelectorAll('audio');
    for (const a of audios) {
      if (!a.paused && !a.ended && a.readyState > 1) return true;
    }
    return false;
  }

  applyEqConfig(eqConfig) {
    this.eqConfig = {
      enabled: Boolean(eqConfig?.enabled),
      preset: eqConfig?.preset || 'flat',
      preamp: Number(eqConfig?.preamp) || 0,
      bands: Array.isArray(eqConfig?.bands) ? eqConfig.bands.slice(0, 10) : EQ_PRESETS.flat.slice(),
    };

    // Always forward to v0.3.0's AudioDspEngine so EQ coexists with Reverb, Hi-Fi & CD Scratch
    this._emitToPageDsp();
    if (this.pageHasDsp) return;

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
}

module.exports = {
  DesktopAudioEngine,
  EQ_FREQS,
  EQ_LABELS,
  EQ_PRESETS,
};
