'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');

const REPO = 'sxsxkdss/ethernetangel-electron';
const API_LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE_URL = `https://github.com/${REPO}/releases/latest`;

function parseSemver(v) {
  return String(v || '0.0.0')
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

function selectAssetForPlatform(assets, platform = process.platform) {
  if (!Array.isArray(assets)) return null;
  if (platform === 'win32') {
    return assets.find((a) => /setup.*\.exe$/i.test(a.name))
      || assets.find((a) => /\.exe$/i.test(a.name))
      || null;
  }
  if (platform === 'linux') {
    return assets.find((a) => /\.appimage$/i.test(a.name))
      || assets.find((a) => /\.deb$/i.test(a.name))
      || null;
  }
  return null;
}

class GitHubAutoUpdater {
  constructor({ currentVersion, onStatus }) {
    this.currentVersion = String(currentVersion || '1.1.0').replace(/^v/i, '');
    this.onStatus = typeof onStatus === 'function' ? onStatus : () => {};
    this.latestRelease = null;
    this.downloadedPath = null;
    this.state = 'idle';
  }

  emit(payload) {
    this.state = payload.state || this.state;
    this.onStatus({
      currentVersion: this.currentVersion,
      releasesUrl: RELEASES_PAGE_URL,
      ...payload,
    });
  }

  async checkForUpdates() {
    this.emit({ state: 'checking' });
    try {
      const res = await fetch(API_LATEST_URL, {
        headers: {
          'User-Agent': `ethernetangel-desktop/${this.currentVersion}`,
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) throw new Error(`GitHub API ${res.status}`);
      const release = await res.json();
      const latestVersion = String(release.tag_name || '').replace(/^v/i, '');
      if (!latestVersion) throw new Error('Invalid release tag');

      if (compareSemver(latestVersion, this.currentVersion) <= 0) {
        this.emit({ state: 'up-to-date', version: latestVersion });
        return { updateAvailable: false, version: latestVersion };
      }

      const asset = selectAssetForPlatform(release.assets);
      this.latestRelease = {
        version: latestVersion,
        assetName: asset?.name || null,
        downloadUrl: asset?.browser_download_url || release.html_url || RELEASES_PAGE_URL,
        size: Number(asset?.size || 0),
        notes: String(release.body || '').slice(0, 1500),
      };

      this.emit({
        state: 'available',
        version: latestVersion,
        assetName: this.latestRelease.assetName,
        downloadUrl: this.latestRelease.downloadUrl,
        size: this.latestRelease.size,
      });
      return { updateAvailable: true, ...this.latestRelease };
    } catch (err) {
      this.emit({ state: 'error', error: err.message || 'Update check failed' });
      return { updateAvailable: false, error: err.message };
    }
  }

  async downloadUpdate() {
    if (!this.latestRelease?.downloadUrl || !this.latestRelease?.assetName) {
      const checked = await this.checkForUpdates();
      if (!checked.updateAvailable || !this.latestRelease?.assetName) {
        return { ok: false, error: 'No downloadable installer asset found' };
      }
    }

    const { downloadUrl, assetName, version } = this.latestRelease;
    const destDir = path.join(os.tmpdir(), 'ethernetangel-updates');
    fs.mkdirSync(destDir, { recursive: true });
    const destPath = path.join(destDir, path.basename(assetName));

    this.emit({ state: 'downloading', version, progress: 0 });

    try {
      const res = await fetch(downloadUrl, {
        headers: { 'User-Agent': `ethernetangel-desktop/${this.currentVersion}` },
        redirect: 'follow',
        signal: AbortSignal.timeout(5 * 60 * 1000),
      });
      if (!res.ok || !res.body) throw new Error(`Download HTTP ${res.status}`);

      const total = Number(res.headers.get('content-length') || this.latestRelease.size || 0);
      let loaded = 0;
      let lastPct = -1;

      const nodeStream = Readable.fromWeb(res.body);
      nodeStream.on('data', (chunk) => {
        loaded += chunk.length;
        if (total > 0) {
          const pct = Math.min(100, Math.round((loaded / total) * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            this.emit({ state: 'downloading', version, progress: pct, loaded, total });
          }
        }
      });

      await pipeline(nodeStream, fs.createWriteStream(destPath));
      if (process.platform === 'linux' && destPath.endsWith('.AppImage')) {
        try { fs.chmodSync(destPath, 0o755); } catch {}
      }

      this.downloadedPath = destPath;
      this.emit({ state: 'downloaded', version, progress: 100, filePath: destPath });
      return { ok: true, filePath: destPath, version };
    } catch (err) {
      this.emit({ state: 'error', version, error: err.message || 'Download failed' });
      return { ok: false, error: err.message };
    }
  }
}

module.exports = {
  GitHubAutoUpdater,
  compareSemver,
  selectAssetForPlatform,
  RELEASES_PAGE_URL,
};
