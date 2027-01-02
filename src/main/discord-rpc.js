'use strict';

const { DEFAULT_DISCORD_CLIENT_ID } = require('./config');

const CLIENT_ID_RE = /^\d{17,20}$/;
const RECONNECT_MS = 15000;
const RPC_DEBOUNCE_MS = 350;

function formatDiscordText(str, fallback = 'ethernetangel') {
  const s = String(str ?? '').trim();
  const val = s || fallback;
  if (val.length === 1) return `${val} `;
  if (val.length > 128) return `${val.slice(0, 125)}...`;
  return val;
}

function isPublicHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function buildActivity(playback, rpcConfig = {}) {
  if (!playback || !playback.title) return null;

  const titleText = String(playback.title || '').trim();
  const artistText = String(playback.artist || '').trim();
  const hasRealArtist = Boolean(artistText && artistText.toLowerCase() !== 'ethernetangel');

  const activity = {
    type: 2,
    statusDisplayType: 2,
    details: formatDiscordText(titleText, 'Untitled'),
    instance: false,
  };

  if (hasRealArtist) {
    activity.state = formatDiscordText(artistText, '');
  }

  if (isPublicHttpsUrl(playback.coverUrl)) {
    activity.largeImageKey = playback.coverUrl;
  }

  const duration = Number(playback.duration) || 0;
  const currentTime = Math.max(0, Number(playback.currentTime) || 0);
  const rate = Number(playback.playbackRate) > 0 ? Number(playback.playbackRate) : 1;

  if (playback.playing && rpcConfig.showTimestamps !== false && duration > 0) {
    const now = Date.now();
    const elapsedMs = (currentTime / rate) * 1000;
    const remainingMs = (Math.max(0, duration - currentTime) / rate) * 1000;
    activity.startTimestamp = Math.floor(now - elapsedMs);
    activity.endTimestamp = Math.floor(now + remainingMs);
  }

  return activity;
}

class DiscordRpcService {
  constructor(getConfig) {
    this.getConfig = getConfig;
    this.client = null;
    this.connected = false;
    this.connecting = false;
    this.activeClientId = '';
    this.lastError = null;
    this.lastUser = null;
    this.reconnectTimer = null;
    this.lastPlayback = null;
    this.lastPlaybackAt = 0;
    this.lastSentKey = '';
    this.lastSentAt = 0;
    this.lastSentPos = 0;
    this.lastSentRate = 1;
    this.pendingTimer = null;
    this._DiscordClient = null;
  }

  _loadSdk() {
    if (!this._DiscordClient) {
      const sdk = require('@xhayper/discord-rpc');
      this._DiscordClient = sdk.Client || sdk.default?.Client;
    }
    return this._DiscordClient;
  }

  _cfg() {
    return this.getConfig()?.discordRpc || {};
  }

  getStatus() {
    const cfg = this._cfg();
    if (!cfg.enabled) {
      return { state: 'disabled', user: null, error: null };
    }
    const clientId = String(cfg.clientId || '').trim() || DEFAULT_DISCORD_CLIENT_ID;
    if (!CLIENT_ID_RE.test(clientId)) {
      return { state: 'no_client_id', user: null, error: null };
    }
    if (this.connected) {
      return { state: 'connected', user: this.lastUser, error: null };
    }
    if (this.connecting) {
      return { state: 'connecting', user: null, error: null };
    }
    return { state: 'error', user: null, error: this.lastError || 'Discord not detected' };
  }

  _scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.syncConfig();
    }, RECONNECT_MS);
    if (typeof this.reconnectTimer.unref === 'function') {
      this.reconnectTimer.unref();
    }
  }

  _clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  async destroyClient() {
    this._clearReconnect();
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    const old = this.client;
    this.client = null;
    this.connected = false;
    this.connecting = false;
    this.activeClientId = '';
    this.lastUser = null;
    this.lastSentKey = '';
    if (old) {
      try { old.removeAllListeners(); } catch {}
      try { await old.destroy(); } catch {}
    }
  }

  async syncConfig() {
    const cfg = this._cfg();
    const clientId = String(cfg.clientId || '').trim() || DEFAULT_DISCORD_CLIENT_ID;

    if (!cfg.enabled || !CLIENT_ID_RE.test(clientId)) {
      await this.destroyClient();
      this.lastError = null;
      return;
    }

    if (this.client && this.activeClientId === clientId && (this.connected || this.connecting)) {
      this.updatePlayback(this.lastPlayback, true);
      return;
    }

    await this.destroyClient();
    this.activeClientId = clientId;
    this.connecting = true;
    this.lastError = null;

    try {
      const Client = this._loadSdk();
      if (!Client) throw new Error('@xhayper/discord-rpc Client export not found');

      const client = new Client({ clientId });
      this.client = client;

      client.on('ready', () => {
        if (this.client !== client) return;
        this.connected = true;
        this.connecting = false;
        this.lastError = null;
        this.lastUser = client.user?.globalName || client.user?.username || 'Connected';
        this.lastSentKey = '';
        this.updatePlayback(this.lastPlayback, true);
      });

      client.on('disconnected', () => {
        if (this.client !== client) return;
        this.connected = false;
        this.connecting = false;
        this.lastUser = null;
        this.lastSentKey = '';
        this._scheduleReconnect();
      });

      client.on('error', (err) => {
        if (this.client !== client) return;
        this.lastError = err?.message || 'RPC IPC error';
      });

      await client.login();
    } catch (err) {
      this.connected = false;
      this.connecting = false;
      this.lastError = err?.message || 'Failed to connect to Discord';
      this.client = null;
      this._scheduleReconnect();
    }
  }

  _makeKey(playback, rpcCfg) {
    const rate = Number(playback.playbackRate) > 0 ? Number(playback.playbackRate) : 1;
    const dur = Math.round(Number(playback.duration) || 0);
    return [
      playback.id || '',
      playback.title || '',
      playback.artist || '',
      playback.source || '',
      playback.playing ? '1' : '0',
      rate.toFixed(2),
      String(dur),
      rpcCfg.showTimestamps !== false ? 't' : 'n',
    ].join('|');
  }

  _flushPending(force = false) {
    this.pendingTimer = null;
    if (!this.connected || !this.client?.user) return;

    const fullCfg = this.getConfig() || {};
    const rpcCfg = fullCfg.discordRpc || {};
    if (!rpcCfg.enabled) return;

    const rawPlayback = this.lastPlayback;
    if (!rawPlayback || !rawPlayback.title || (!rawPlayback.playing && rpcCfg.clearOnPause)) {
      if (force || this.lastSentKey !== '__cleared__') {
        this.lastSentKey = '__cleared__';
        this.client.user.clearActivity?.().catch(() => {});
      }
      return;
    }

    const now = Date.now();
    const rate = Number(rawPlayback.playbackRate) > 0 ? Number(rawPlayback.playbackRate) : 1;
    const lagSec = rawPlayback.playing && this.lastPlaybackAt > 0
      ? Math.max(0, (now - this.lastPlaybackAt) / 1000)
      : 0;
    const dur = Number(rawPlayback.duration) || 0;
    const rawPos = Number(rawPlayback.currentTime) || 0;
    const pos = dur > 0 ? Math.min(dur, rawPos + lagSec * rate) : (rawPos + lagSec * rate);
    const playback = { ...rawPlayback, currentTime: pos, playbackRate: rate };

    const key = this._makeKey(playback, rpcCfg);
    const expectedPos = this.lastSentPos + ((now - this.lastSentAt) / 1000) * this.lastSentRate;
    const drifted = playback.playing && Math.abs(pos - expectedPos) > 1.2;

    if (!force && key === this.lastSentKey && !drifted) return;

    const activity = buildActivity(playback, rpcCfg);
    if (!activity) return;

    this.lastSentKey = key;
    this.lastSentAt = now;
    this.lastSentPos = pos;
    this.lastSentRate = rate;

    Promise.resolve(this.client.user.setActivity(activity)).catch((err) => {
      this.lastError = err?.message || 'setActivity failed';
    });
  }

  updatePlayback(playback, force = false) {
    this.lastPlayback = playback || null;
    this.lastPlaybackAt = Date.now();
    if (!this.connected || !this.client?.user) return;

    const fullCfg = this.getConfig() || {};
    const rpcCfg = fullCfg.discordRpc || {};
    if (!rpcCfg.enabled) return;

    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }

    if (force) {
      this._flushPending(true);
      return;
    }

    const isClear = !playback || !playback.title || (!playback.playing && rpcCfg.clearOnPause);
    if (isClear && this.lastSentKey === '__cleared__') return;

    if (!isClear) {
      const key = this._makeKey(playback, rpcCfg);
      const now = Date.now();
      const pos = Number(playback.currentTime) || 0;
      const expectedPos = this.lastSentPos + ((now - this.lastSentAt) / 1000) * this.lastSentRate;
      const drifted = playback.playing && Math.abs(pos - expectedPos) > 1.2;
      if (key === this.lastSentKey && !drifted) return;
    }

    this.pendingTimer = setTimeout(() => {
      this._flushPending(false);
    }, RPC_DEBOUNCE_MS);
    if (typeof this.pendingTimer.unref === 'function') {
      this.pendingTimer.unref();
    }
  }

  async shutdown() {
    await this.destroyClient();
  }
}

module.exports = {
  DiscordRpcService,
  buildActivity,
  formatDiscordText,
  isPublicHttpsUrl,
};
