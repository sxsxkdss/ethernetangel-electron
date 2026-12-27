'use strict';

const fs = require('node:fs');
const path = require('node:path');

const EQ_BAND_COUNT = 10;
const DEFAULT_DISCORD_CLIENT_ID = '1586761178103947397';

const DEFAULT_CONFIG = {
  serverUrl: 'https://ethernetangel.com',
  customTitlebar: true,
  glassBackground: true,
  glassOpacity: 60,
  minimizeToTray: true,
  startMinimized: false,
  autoLaunch: false,
  windowBounds: {
    width: 1280,
    height: 840,
    x: null,
    y: null,
    isMaximized: false,
  },
  discordRpc: {
    enabled: true,
    clientId: DEFAULT_DISCORD_CLIENT_ID,
    showTimestamps: true,
    showButton: true,
    clearOnPause: false,
  },
  lastfm: {
    enabled: false,
    apiKey: '',
    apiSecret: '',
    sessionKey: '',
    username: '',
  },
  lyrics: {
    enabled: true,
    offsetMs: 0,
  },
  equalizer: {
    enabled: false,
    preset: 'flat',
    preamp: 0,
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  visualizer: {
    mode: 'off', // 'off' | 'bars' | 'mirror'
  },
  hotkeys: {
    enabled: true,
    playPause: 'CommandOrControl+Alt+Space',
    next: 'CommandOrControl+Alt+Right',
    prev: 'CommandOrControl+Alt+Left',
    lyrics: 'CommandOrControl+Alt+L',
  },
};

function clamp(num, min, max, fallback = 0) {
  const n = Number(num);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeServerUrl(raw, fallback = DEFAULT_CONFIG.serverUrl) {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return parsed.origin + (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '');
  } catch {
    return fallback;
  }
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function sanitizeConfig(raw, base = DEFAULT_CONFIG) {
  const out = deepClone(base);
  if (!raw || typeof raw !== 'object') return out;

  if (typeof raw.serverUrl === 'string') {
    out.serverUrl = sanitizeServerUrl(raw.serverUrl, out.serverUrl);
  }
  if (typeof raw.customTitlebar === 'boolean') out.customTitlebar = raw.customTitlebar;
  if (typeof raw.glassBackground === 'boolean') out.glassBackground = raw.glassBackground;
  if (raw.glassOpacity !== undefined && Number.isFinite(Number(raw.glassOpacity))) {
    out.glassOpacity = Math.round(clamp(raw.glassOpacity, 15, 92, DEFAULT_CONFIG.glassOpacity));
  }
  if (typeof raw.minimizeToTray === 'boolean') out.minimizeToTray = raw.minimizeToTray;
  if (typeof raw.startMinimized === 'boolean') out.startMinimized = raw.startMinimized;
  if (typeof raw.autoLaunch === 'boolean') out.autoLaunch = raw.autoLaunch;

  if (raw.windowBounds && typeof raw.windowBounds === 'object') {
    const wb = raw.windowBounds;
    if (Number.isFinite(wb.width)) out.windowBounds.width = Math.max(520, Math.round(wb.width));
    if (Number.isFinite(wb.height)) out.windowBounds.height = Math.max(480, Math.round(wb.height));
    if (wb.x === null || Number.isFinite(wb.x)) out.windowBounds.x = wb.x === null ? null : Math.round(wb.x);
    if (wb.y === null || Number.isFinite(wb.y)) out.windowBounds.y = wb.y === null ? null : Math.round(wb.y);
    if (typeof wb.isMaximized === 'boolean') out.windowBounds.isMaximized = wb.isMaximized;
  }

  if (raw.discordRpc && typeof raw.discordRpc === 'object') {
    const d = raw.discordRpc;
    if (typeof d.enabled === 'boolean') out.discordRpc.enabled = d.enabled;
    if (typeof d.clientId === 'string') out.discordRpc.clientId = d.clientId.trim().slice(0, 32);
    if (typeof d.showTimestamps === 'boolean') out.discordRpc.showTimestamps = d.showTimestamps;
    if (typeof d.showButton === 'boolean') out.discordRpc.showButton = d.showButton;
    if (typeof d.clearOnPause === 'boolean') out.discordRpc.clearOnPause = d.clearOnPause;
  }

  if (raw.lastfm && typeof raw.lastfm === 'object') {
    const l = raw.lastfm;
    if (typeof l.enabled === 'boolean') out.lastfm.enabled = l.enabled;
    if (typeof l.apiKey === 'string') out.lastfm.apiKey = l.apiKey.trim().slice(0, 128);
    if (typeof l.apiSecret === 'string') out.lastfm.apiSecret = l.apiSecret.trim().slice(0, 128);
    if (typeof l.sessionKey === 'string') out.lastfm.sessionKey = l.sessionKey.trim().slice(0, 128);
    if (typeof l.username === 'string') out.lastfm.username = l.username.trim().slice(0, 64);
  }

  if (raw.lyrics && typeof raw.lyrics === 'object') {
    const ly = raw.lyrics;
    if (typeof ly.enabled === 'boolean') out.lyrics.enabled = ly.enabled;
    if (Number.isFinite(Number(ly.offsetMs))) {
      out.lyrics.offsetMs = Math.round(clamp(ly.offsetMs, -30000, 30000, 0));
    }
  }

  if (raw.equalizer && typeof raw.equalizer === 'object') {
    const eq = raw.equalizer;
    if (typeof eq.enabled === 'boolean') out.equalizer.enabled = eq.enabled;
    if (typeof eq.preset === 'string') out.equalizer.preset = eq.preset.slice(0, 32);
    if (eq.preamp !== undefined) {
      out.equalizer.preamp = Math.round(clamp(eq.preamp, -12, 12, 0) * 10) / 10;
    }
    if (Array.isArray(eq.bands)) {
      const bands = [];
      for (let i = 0; i < EQ_BAND_COUNT; i++) {
        bands.push(Math.round(clamp(eq.bands[i], -12, 12, 0) * 10) / 10);
      }
      out.equalizer.bands = bands;
    }
  }

  if (raw.visualizer && typeof raw.visualizer === 'object') {
    const mode = raw.visualizer.mode;
    if (mode === 'off' || mode === 'bars' || mode === 'mirror') {
      out.visualizer.mode = mode;
    } else if (mode === 'wave') {
      out.visualizer.mode = 'bars';
    }
  }

  if (raw.hotkeys && typeof raw.hotkeys === 'object') {
    const hk = raw.hotkeys;
    if (typeof hk.enabled === 'boolean') out.hotkeys.enabled = hk.enabled;
    for (const k of ['playPause', 'next', 'prev', 'lyrics']) {
      if (typeof hk[k] === 'string') out.hotkeys[k] = hk[k].trim().slice(0, 64);
    }
  }

  return out;
}

class ConfigStore {
  constructor(userDataPath) {
    this.filePath = path.join(userDataPath, 'config.json');
    this.config = deepClone(DEFAULT_CONFIG);
    this.load();
  }

  load() {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.config = deepClone(DEFAULT_CONFIG);
        return this.config;
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.config = sanitizeConfig(raw, DEFAULT_CONFIG);
    } catch {
      this.config = deepClone(DEFAULT_CONFIG);
    }
    return this.config;
  }

  get() {
    return deepClone(this.config);
  }

  update(patch) {
    this.config = sanitizeConfig(patch, this.config);
    this.save();
    return this.get();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.config, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('[config] save failed:', err);
    }
  }
}

module.exports = {
  DEFAULT_CONFIG,
  DEFAULT_DISCORD_CLIENT_ID,
  EQ_BAND_COUNT,
  ConfigStore,
  sanitizeConfig,
  sanitizeServerUrl,
};
