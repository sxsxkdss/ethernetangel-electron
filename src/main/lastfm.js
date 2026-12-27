'use strict';

const crypto = require('node:crypto');

const LASTFM_API_URL = 'https://ws.audioscrobbler.com/2.0/';
const REQUEST_TIMEOUT_MS = 10000;

function signParams(params, secret) {
  const keys = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback' && params[k] !== undefined && params[k] !== null)
    .sort();
  let sigBase = '';
  for (const k of keys) {
    sigBase += `${k}${String(params[k])}`;
  }
  sigBase += String(secret || '');
  return crypto.createHash('md5').update(sigBase, 'utf8').digest('hex');
}

function getScrobbleThresholdMs(durationSec) {
  const dur = Number(durationSec) || 0;
  if (dur < 30) return Infinity;
  return Math.min(240000, dur * 500);
}

class LastFmService {
  constructor(getConfig) {
    this.getConfig = getConfig;
    this.currentKey = '';
    this.currentTrack = null;
    this.startedAtUnix = 0;
    this.playedMs = 0;
    this.lastTickMs = 0;
    this.scrobbled = false;
    this.nowPlayingSent = false;
    this.lastScrobbled = null;
    this.lastError = null;
  }

  _cfg() {
    const c = this.getConfig();
    return c.lastfm || {};
  }

  getStatus() {
    const cfg = this._cfg();
    return {
      enabled: Boolean(cfg.enabled),
      connected: Boolean(cfg.sessionKey && cfg.username),
      username: cfg.username || null,
      lastScrobbled: this.lastScrobbled,
      lastError: this.lastError,
    };
  }

  async _call(params, secret, method = 'GET') {
    const signed = { ...params };
    if (secret) {
      signed.api_sig = signParams(signed, secret);
    }
    signed.format = 'json';

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      let res;
      if (method === 'POST') {
        const body = new URLSearchParams();
        for (const [k, v] of Object.entries(signed)) {
          if (v !== undefined && v !== null) body.append(k, String(v));
        }
        res = await fetch(LASTFM_API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: ctrl.signal,
        });
      } else {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(signed)) {
          if (v !== undefined && v !== null) qs.append(k, String(v));
        }
        res = await fetch(`${LASTFM_API_URL}?${qs.toString()}`, { signal: ctrl.signal });
      }
      const data = await res.json().catch(() => ({}));
      if (data?.error) {
        const err = new Error(data.message || `Last.fm error ${data.error}`);
        err.code = data.error;
        throw err;
      }
      if (!res.ok) {
        throw new Error(`Last.fm HTTP ${res.status}`);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async startAuth(apiKey, apiSecret) {
    const key = String(apiKey || '').trim();
    const secret = String(apiSecret || '').trim();
    if (!key || !secret) {
      throw new Error('API Key and API Secret are required');
    }
    const data = await this._call({ method: 'auth.getToken', api_key: key }, secret, 'GET');
    const token = data?.token;
    if (!token) throw new Error('Failed to obtain Last.fm auth token');
    const authUrl = `https://www.last.fm/api/auth/?api_key=${encodeURIComponent(key)}&token=${encodeURIComponent(token)}`;
    this.lastError = null;
    return { token, authUrl };
  }

  async completeAuth(apiKey, apiSecret, token) {
    const key = String(apiKey || '').trim();
    const secret = String(apiSecret || '').trim();
    const tok = String(token || '').trim();
    if (!key || !secret || !tok) {
      throw new Error('API Key, API Secret, and token are required');
    }
    const data = await this._call(
      { method: 'auth.getSession', api_key: key, token: tok },
      secret,
      'GET'
    );
    const session = data?.session;
    if (!session?.key || !session?.name) {
      throw new Error('Last.fm authorization not completed yet');
    }
    this.lastError = null;
    return { sessionKey: session.key, username: session.name };
  }

  onPlaybackUpdate(playback) {
    const cfg = this._cfg();
    const now = Date.now();

    if (!playback || !playback.title) {
      this.currentKey = '';
      this.currentTrack = null;
      this.playedMs = 0;
      this.lastTickMs = now;
      this.scrobbled = false;
      this.nowPlayingSent = false;
      return;
    }

    const artist = String(playback.artist || 'ethernetangel').trim();
    const title = String(playback.title || '').trim();
    const key = `${artist.toLowerCase()}::${title.toLowerCase()}`;

    if (key !== this.currentKey) {
      this.currentKey = key;
      this.currentTrack = {
        artist,
        title,
        album: String(playback.album || '').trim(),
        duration: Number(playback.duration) || 0,
      };
      this.startedAtUnix = Math.floor(now / 1000);
      this.playedMs = 0;
      this.lastTickMs = now;
      this.scrobbled = false;
      this.nowPlayingSent = false;
    } else if (playback.playing && this.lastTickMs > 0) {
      const delta = Math.min(5000, Math.max(0, now - this.lastTickMs));
      this.playedMs += delta;
    }
    this.lastTickMs = now;

    if (Number(playback.duration) > 0 && this.currentTrack) {
      this.currentTrack.duration = Number(playback.duration);
    }

    if (!cfg.enabled || !cfg.apiKey || !cfg.apiSecret || !cfg.sessionKey) return;
    if (!playback.playing) return;

    if (!this.nowPlayingSent) {
      this.nowPlayingSent = true;
      this._sendNowPlaying(cfg, this.currentTrack).catch((err) => {
        this.lastError = err?.message || String(err);
      });
    }

    const threshold = getScrobbleThresholdMs(this.currentTrack.duration);
    if (!this.scrobbled && this.playedMs >= threshold) {
      this.scrobbled = true;
      const trackCopy = { ...this.currentTrack };
      const ts = this.startedAtUnix || Math.floor(now / 1000);
      this._sendScrobble(cfg, trackCopy, ts)
        .then(() => {
          this.lastScrobbled = `${trackCopy.artist} — ${trackCopy.title}`;
          this.lastError = null;
        })
        .catch((err) => {
          this.lastError = err?.message || String(err);
        });
    }
  }

  async _sendNowPlaying(cfg, track) {
    const params = {
      method: 'track.updateNowPlaying',
      api_key: cfg.apiKey,
      sk: cfg.sessionKey,
      artist: track.artist,
      track: track.title,
    };
    if (track.album) params.album = track.album;
    if (track.duration >= 1) params.duration = Math.round(track.duration);
    await this._call(params, cfg.apiSecret, 'POST');
  }

  async _sendScrobble(cfg, track, timestampUnix) {
    const params = {
      method: 'track.scrobble',
      api_key: cfg.apiKey,
      sk: cfg.sessionKey,
      artist: track.artist,
      track: track.title,
      timestamp: timestampUnix,
    };
    if (track.album) params.album = track.album;
    if (track.duration >= 1) params.duration = Math.round(track.duration);
    await this._call(params, cfg.apiSecret, 'POST');
  }
}

module.exports = {
  LastFmService,
  signParams,
  getScrobbleThresholdMs,
};
