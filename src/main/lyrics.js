'use strict';

const LRCLIB_BASE = 'https://lrclib.net/api';
const USER_AGENT = 'ethernetangel-desktop/1.0.0 (https://ethernetangel.com)';
const REQUEST_TIMEOUT_MS = 8000;
const CACHE_LIMIT = 100;

const NOISE_TAG_RE = /\s*[\[(](?:official\s*(?:music\s*)?(?:video|audio|visualizer|lyric(?:s)?\s*video|hd|hq)|lyrics?|audio|video|visualizer|explicit|clean|slowed(?:\s*(?:\+|&|and)\s*reverb)?|sped\s*up|speed\s*up|nightcore|hd|hq|4k|prod\.?[^)\]]*)[\])]/gi;
const FEAT_RE = /\s*[\[(]?(?:feat\.?|ft\.?)\s+[^)\]]+[\])]?/gi;
const GENERIC_ARTIST_RE = /^(?:ethernetangel|unknown|various artists|artist|soundcloud|youtube|yt music)$/i;

function cleanTrackQuery(rawTitle = '', rawArtist = '') {
  let title = String(rawTitle || '').trim();
  let artist = String(rawArtist || '').trim();

  if (GENERIC_ARTIST_RE.test(artist)) {
    artist = '';
  }

  // Handle "Artist - Title" format common on SoundCloud / YouTube
  const dashSplit = /^(.{2,60}?)\s+[-–—]\s+(.{1,120})$/.exec(title);
  if (dashSplit && !artist) {
    artist = dashSplit[1].trim();
    title = dashSplit[2].trim();
  }

  const cleanTitle = title
    .replace(NOISE_TAG_RE, '')
    .replace(FEAT_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim() || title;

  const cleanArtist = artist
    .replace(FEAT_RE, '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    title: cleanTitle,
    artist: cleanArtist,
    originalTitle: title,
    originalArtist: String(rawArtist || '').trim(),
  };
}

function parseLrc(lrcText) {
  if (!lrcText || typeof lrcText !== 'string') return [];
  const lines = lrcText.split(/\r?\n/);
  const result = [];
  const tsRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of lines) {
    tsRe.lastIndex = 0;
    const timestamps = [];
    let match;
    let lastIndex = 0;
    while ((match = tsRe.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fracRaw = match[3] || '';
      const frac = fracRaw
        ? Number(fracRaw) / Math.pow(10, fracRaw.length)
        : 0;
      timestamps.push(minutes * 60 + seconds + frac);
      lastIndex = tsRe.lastIndex;
    }
    if (timestamps.length === 0) continue;
    const text = rawLine.slice(lastIndex).trim();
    for (const time of timestamps) {
      result.push({ time: Math.round(time * 1000) / 1000, text });
    }
  }

  result.sort((a, b) => a.time - b.time);
  return result;
}

class LyricsService {
  constructor() {
    this.cache = new Map();
  }

  _cacheKey(artist, title) {
    return `${String(artist || '').toLowerCase().trim()}::${String(title || '').toLowerCase().trim()}`;
  }

  _getCached(key) {
    if (!this.cache.has(key)) return null;
    const val = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, val);
    return val;
  }

  _setCached(key, val) {
    if (this.cache.size >= CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, val);
  }

  async _fetchJson(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        signal: ctrl.signal,
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`LRCLIB HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  _formatResult(item) {
    if (!item || typeof item !== 'object') return null;
    const synced = item.syncedLyrics ? parseLrc(item.syncedLyrics) : null;
    const plain = typeof item.plainLyrics === 'string' && item.plainLyrics.trim()
      ? item.plainLyrics.trim()
      : null;
    const instrumental = Boolean(item.instrumental);
    if (!instrumental && (!synced || synced.length === 0) && !plain) {
      return null;
    }
    return {
      found: true,
      synced: synced && synced.length > 0 ? synced : null,
      plain,
      instrumental,
      source: 'lrclib',
      matchedTitle: item.trackName || '',
      matchedArtist: item.artistName || '',
    };
  }

  _pickBestSearchMatch(items, duration) {
    if (!Array.isArray(items) || items.length === 0) return null;
    const dur = Number(duration) || 0;
    const scored = items
      .filter((it) => it && (it.syncedLyrics || it.plainLyrics || it.instrumental))
      .map((it) => {
        let score = 0;
        if (it.syncedLyrics) score += 100;
        else if (it.plainLyrics) score += 40;
        if (dur > 0 && Number.isFinite(it.duration)) {
          const diff = Math.abs(it.duration - dur);
          if (diff <= 3) score += 50;
          else if (diff <= 10) score += 30;
          else if (diff <= 25) score += 10;
          else score -= Math.min(40, diff);
        }
        return { it, score };
      })
      .sort((a, b) => b.score - a.score);
    return scored.length > 0 ? scored[0].it : null;
  }

  async fetchLyrics({ title = '', artist = '', duration = 0, force = false } = {}) {
    const cleaned = cleanTrackQuery(title, artist);
    if (!cleaned.title) {
      return { found: false, synced: null, plain: null, instrumental: false, source: 'lrclib' };
    }

    const key = this._cacheKey(cleaned.artist, cleaned.title);
    if (!force) {
      const cached = this._getCached(key);
      if (cached) return cached;
    }

    try {
      // 1. Exact lookup via /api/get when artist and title are known
      if (cleaned.artist && cleaned.title) {
        const params = new URLSearchParams({
          track_name: cleaned.title,
          artist_name: cleaned.artist,
        });
        if (Number(duration) > 5) {
          params.set('duration', String(Math.round(Number(duration))));
        }
        const exact = await this._fetchJson(`${LRCLIB_BASE}/get?${params.toString()}`);
        const formatted = this._formatResult(exact);
        if (formatted) {
          this._setCached(key, formatted);
          return formatted;
        }
      }

      // 2. Fallback search with cleaned track_name + artist_name
      const searchParams = new URLSearchParams({
        track_name: cleaned.title,
      });
      if (cleaned.artist) {
        searchParams.set('artist_name', cleaned.artist);
      }
      const list1 = await this._fetchJson(`${LRCLIB_BASE}/search?${searchParams.toString()}`);
      const best1 = this._pickBestSearchMatch(list1, duration);
      const formatted1 = this._formatResult(best1);
      if (formatted1) {
        this._setCached(key, formatted1);
        return formatted1;
      }

      // 3. Broad query fallback (handles swapped artist/title or noisy metadata)
      if (cleaned.artist) {
        const qParams = new URLSearchParams({ q: `${cleaned.artist} ${cleaned.title}` });
        const list2 = await this._fetchJson(`${LRCLIB_BASE}/search?${qParams.toString()}`);
        const best2 = this._pickBestSearchMatch(list2, duration);
        const formatted2 = this._formatResult(best2);
        if (formatted2) {
          this._setCached(key, formatted2);
          return formatted2;
        }
      }

      const miss = { found: false, synced: null, plain: null, instrumental: false, source: 'lrclib' };
      this._setCached(key, miss);
      return miss;
    } catch (err) {
      return {
        found: false,
        synced: null,
        plain: null,
        instrumental: false,
        source: 'lrclib',
        error: err?.message || 'LRCLIB request failed',
      };
    }
  }
}

module.exports = {
  LyricsService,
  cleanTrackQuery,
  parseLrc,
};
