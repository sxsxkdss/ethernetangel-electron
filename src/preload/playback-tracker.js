'use strict';

function toHttpsAbsolute(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return '';
  try {
    const abs = new URL(trimmed, window.location.origin).href;
    if (abs.startsWith('https://') || abs.startsWith('http://')) return abs;
    return '';
  } catch {
    return '';
  }
}

function readResumeData() {
  try {
    const raw = localStorage.getItem('ea_player_resume_v1');
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseSourceFromBadge() {
  const el = document.getElementById('np-source');
  if (!el || el.hidden) return '';
  const txt = (el.textContent || '').toUpperCase();
  if (txt.includes('SC')) return 'sc';
  if (txt.includes('YT')) return 'yt';
  if (txt.includes('LOC')) return 'local';
  return '';
}

class PlaybackTracker {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.localListeners = new Set();
    this.observedAudio = new WeakSet();
    this.observer = null;
    this.lastEmitAt = 0;
    this.lastSignature = '';
    this.bridgeState = null;
    this.bridgeUpdatedAt = 0;
    this.currentState = null;
    this.pollTimer = null;
  }

  init() {
    this._scanAudio();
    if (!this.observer && document.body) {
      this.observer = new MutationObserver(() => this._scanAudio());
      this.observer.observe(document.body, { childList: true, subtree: true });
    }
    this.pollTimer = setInterval(() => {
      if (this._getActiveAudio() || this.bridgeState?.playing) {
        this._emit(false);
      }
    }, 1000);
    setTimeout(() => this._emit(true), 400);
  }

  subscribe(fn) {
    this.localListeners.add(fn);
    if (this.currentState) {
      try { fn(this.currentState); } catch {}
    }
    return () => this.localListeners.delete(fn);
  }

  reportFromBridge(data) {
    if (!data || typeof data !== 'object') {
      this.bridgeState = null;
      this.bridgeUpdatedAt = Date.now();
      this._emit(true);
      return;
    }
    this.bridgeState = {
      id: data.id || '',
      slug: data.slug || '',
      title: String(data.title || '').trim(),
      artist: String(data.artist || '').trim(),
      album: String(data.album || '').trim(),
      source: data.source || 'local',
      coverUrl: toHttpsAbsolute(data.coverUrl),
      playing: Boolean(data.playing),
      currentTime: Number(data.currentTime) || 0,
      duration: Number(data.duration) || 0,
      playbackRate: Number(data.playbackRate) > 0 ? Number(data.playbackRate) : 1,
    };
    this.bridgeUpdatedAt = Date.now();
    this._emit(true);
  }

  _scanAudio() {
    document.querySelectorAll('audio').forEach((audio) => {
      if (this.observedAudio.has(audio)) return;
      this.observedAudio.add(audio);
      for (const ev of ['play', 'pause', 'loadedmetadata', 'ratechange', 'seeked', 'ended']) {
        audio.addEventListener(ev, () => this._emit(true));
      }
      audio.addEventListener('timeupdate', () => this._emit(false));
    });
  }

  _getActiveAudio() {
    const audios = Array.from(document.querySelectorAll('audio'));
    if (audios.length === 0) return null;
    const playing = audios.find((a) => !a.paused && !a.ended && a.currentSrc);
    if (playing) return playing;
    const withSrc = audios.find((a) => Boolean(a.getAttribute('src') || a.currentSrc));
    return withSrc || audios[0];
  }

  _buildSnapshot() {
    const audio = this._getActiveAudio();
    const useBridge = Boolean(this.bridgeState && this.bridgeState.title)
      && (!audio || (Date.now() - this.bridgeUpdatedAt) < 4000);

    if (useBridge) {
      const s = { ...this.bridgeState };
      if (audio && audio.currentSrc) {
        s.playing = !audio.paused && !audio.ended;
        s.currentTime = Number(audio.currentTime) || s.currentTime;
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          s.duration = audio.duration;
        }
        if (Number(audio.playbackRate) > 0) {
          s.playbackRate = Number(audio.playbackRate);
        }
      } else if (s.playing && this.bridgeUpdatedAt > 0) {
        const dt = Math.max(0, (Date.now() - this.bridgeUpdatedAt) / 1000);
        const extrapolated = s.currentTime + dt * s.playbackRate;
        s.currentTime = s.duration > 0 ? Math.min(s.duration, extrapolated) : extrapolated;
      }
      return s;
    }

    const meta = navigator.mediaSession?.metadata;
    const resume = readResumeData();
    const resumeTrack = resume?.track || {};
    const resumeCtx = resume?.context || {};

    const npTitle = document.getElementById('np-title')?.textContent?.trim() || '';
    const npArtist = document.getElementById('np-artist')?.textContent?.trim() || '';

    const title = meta?.title || npTitle || resumeTrack.title || '';
    if (!title) return null;

    const artist = meta?.artist || npArtist || resumeTrack.artist || '';
    const album = meta?.album || resumeTrack.playlistTitle || resumeCtx.title || '';
    const source = parseSourceFromBadge() || resumeTrack.source || 'local';

    let coverUrl = '';
    if (Array.isArray(meta?.artwork) && meta.artwork.length > 0) {
      coverUrl = toHttpsAbsolute(meta.artwork[0]?.src);
    }
    if (!coverUrl) {
      coverUrl = toHttpsAbsolute(resumeTrack.coverUrl)
        || toHttpsAbsolute(resumeTrack.playlistCoverUrl)
        || toHttpsAbsolute(resumeCtx.coverUrl);
    }

    const playing = Boolean(audio && !audio.paused && !audio.ended && audio.currentSrc);
    const currentTime = audio ? (Number(audio.currentTime) || 0) : 0;
    const duration = (audio && Number.isFinite(audio.duration) && audio.duration > 0)
      ? audio.duration
      : (Number(resumeTrack.duration) || 0);
    const playbackRate = (audio && Number(audio.playbackRate) > 0) ? Number(audio.playbackRate) : 1;

    const matchesResume = !resumeTrack.title || resumeTrack.title === title;
    return {
      id: matchesResume ? (resumeTrack.id || '') : '',
      slug: matchesResume ? (resumeTrack.slug || '') : '',
      title,
      artist,
      album,
      source,
      coverUrl,
      playing,
      currentTime,
      duration,
      playbackRate,
    };
  }

  _emit(force) {
    const snap = this._buildSnapshot();
    const now = Date.now();
    this.currentState = snap;

    for (const fn of this.localListeners) {
      try { fn(snap); } catch {}
    }

    const sig = snap
      ? `${snap.id}|${snap.title}|${snap.artist}|${snap.source}|${snap.playing ? 1 : 0}|${snap.playbackRate.toFixed(2)}`
      : '__empty__';

    const changed = sig !== this.lastSignature;
    if (!force && !changed && (now - this.lastEmitAt) < 950) return;

    this.lastSignature = sig;
    this.lastEmitAt = now;
    this.onUpdate?.(snap);
  }

  seekTo(seconds) {
    const audio = this._getActiveAudio();
    if (!audio || !Number.isFinite(seconds)) return;
    const dur = Number.isFinite(audio.duration) ? audio.duration : seconds + 1;
    audio.currentTime = Math.max(0, Math.min(dur, seconds));
    this._emit(true);
  }

  togglePlay() {
    const btn = document.getElementById('btn-play');
    if (btn) {
      btn.click();
      return;
    }
    const audio = this._getActiveAudio();
    if (!audio) return;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }

  next() {
    document.getElementById('btn-next')?.click();
  }

  prev() {
    document.getElementById('btn-prev')?.click();
  }
}

module.exports = { PlaybackTracker };
