'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  BrowserWindow,
  app,
  globalShortcut,
  ipcMain,
  nativeTheme,
  screen,
  shell,
} = require('electron');

const { ConfigStore, sanitizeServerUrl } = require('./config');
const { applyAutostart } = require('./autostart');
const { DiscordRpcService } = require('./discord-rpc');
const { LyricsService } = require('./lyrics');
const { LastFmService } = require('./lastfm');
const { TrayController } = require('./tray');
const { GitHubAutoUpdater } = require('./updater');

const OVERLAY_CSS_PATH = path.resolve(__dirname, '../renderer/overlay.css');
const OFFLINE_HTML_PATH = path.resolve(__dirname, '../renderer/offline.html');
const ICON_PATH = path.resolve(
  __dirname,
  process.platform === 'win32' ? '../../assets/icon.ico' : '../../assets/icon.png'
);

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
nativeTheme.themeSource = 'dark';
if (process.platform === 'win32') {
  app.setAppUserModelId('com.ethernetangel.desktop');
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
  process.exit(0);
}

let configStore = null;
let mainWindow = null;
let tray = null;
let rpc = null;
let lyrics = null;
let lastfm = null;
let isQuitting = false;
let overlayCssCache = '';
let boundsSaveTimer = null;

function readOverlayCss() {
  if (!overlayCssCache) {
    try {
      overlayCssCache = fs.readFileSync(OVERLAY_CSS_PATH, 'utf8');
    } catch (err) {
      console.error('[main] failed to read overlay.css:', err);
      overlayCssCache = '';
    }
  }
  return overlayCssCache;
}

function getSafeExternalUrl(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
    return null;
  } catch {
    return null;
  }
}

function getServerOrigin(serverUrl) {
  try {
    return new URL(serverUrl).origin;
  } catch {
    return 'https://ethernetangel.com';
  }
}

function validateWindowBounds(saved) {
  const defaults = { width: 1280, height: 840 };
  if (!saved || typeof saved !== 'object') return defaults;
  const width = Math.max(520, Number(saved.width) || defaults.width);
  const height = Math.max(480, Number(saved.height) || defaults.height);
  if (!Number.isFinite(saved.x) || !Number.isFinite(saved.y)) {
    return { width, height };
  }
  const displays = screen.getAllDisplays();
  const visible = displays.some((d) => {
    const b = d.workArea;
    return (
      saved.x < b.x + b.width - 80 &&
      saved.x + width > b.x + 80 &&
      saved.y < b.y + b.height - 80 &&
      saved.y + height > b.y + 80
    );
  });
  if (!visible) return { width, height };
  return { x: saved.x, y: saved.y, width, height };
}

function saveWindowBoundsSoon() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const isMaximized = mainWindow.isMaximized();
    const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    configStore.update({
      windowBounds: {
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        isMaximized,
      },
    });
  }, 400);
}

function sendCommand(command) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (command === 'openLyrics' || command === 'openEq' || command === 'openSettings') {
    showMainWindow();
  }
  mainWindow.webContents.send('ea:command', command);
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  tray?.setWindowVisible(true);
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
    tray?.setWindowVisible(false);
  } else {
    showMainWindow();
  }
}

function registerGlobalHotkeys() {
  globalShortcut.unregisterAll();
  const cfg = configStore.get();
  if (!cfg.hotkeys?.enabled) return;

  const map = [
    ['playPause', 'togglePlay'],
    ['next', 'next'],
    ['prev', 'prev'],
    ['lyrics', 'openLyrics'],
  ];

  for (const [key, command] of map) {
    const accel = String(cfg.hotkeys[key] || '').trim();
    if (!accel) continue;
    try {
      const ok = globalShortcut.register(accel, () => sendCommand(command));
      if (!ok) {
        console.warn(`[hotkeys] could not register "${accel}" for ${command}`);
      }
    } catch (err) {
      console.warn(`[hotkeys] invalid shortcut "${accel}":`, err?.message || err);
    }
  }
}

function loadServerPage(win, targetUrl) {
  const url = sanitizeServerUrl(targetUrl || configStore.get().serverUrl);
  win.loadURL(url).catch((err) => {
    console.warn('[main] loadURL rejected:', err?.message || err);
  });
}

function createMainWindow({ forceShow = false } = {}) {
  const cfg = configStore.get();
  const bounds = validateWindowBounds(cfg.windowBounds);
  const startMinimized = !forceShow && (cfg.startMinimized || process.argv.includes('--minimized'));

  const useGlass = cfg.glassBackground !== false;
  const isWinCustomTb = process.platform === 'win32' && cfg.customTitlebar;
  const winOpts = {
    ...bounds,
    minWidth: 520,
    minHeight: 480,
    backgroundColor: useGlass ? '#00000000' : '#090909',
    // On Windows 11, frame:false breaks DWM backgroundMaterial ('acrylic').
    // Using frame:true + titleBarStyle:'hidden' keeps native DWM Acrylic, shadow, and snap layouts
    // while hiding the native titlebar so our custom 42px monochrome bar renders cleanly.
    frame: isWinCustomTb ? true : !cfg.customTitlebar,
    ...(isWinCustomTb ? { titleBarStyle: 'hidden' } : {}),
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  };

  if (useGlass) {
    if (process.platform === 'win32') {
      winOpts.backgroundMaterial = 'acrylic';
    } else if (process.platform === 'linux') {
      winOpts.transparent = true;
    }
  }

  const win = new BrowserWindow(winOpts);

  const ensureAcrylic = () => {
    if (useGlass && process.platform === 'win32' && !win.isDestroyed() && typeof win.setBackgroundMaterial === 'function') {
      try {
        win.setBackgroundMaterial('acrylic');
      } catch {}
    }
  };
  ensureAcrylic();

  mainWindow = win;
  win.setMenuBarVisibility(false);

  if (cfg.windowBounds?.isMaximized) {
    win.maximize();
  }

  win.once('ready-to-show', () => {
    if (!startMinimized) {
      win.show();
      tray?.setWindowVisible(true);
    } else {
      tray?.setWindowVisible(false);
    }
  });

  win.on('move', saveWindowBoundsSoon);
  win.on('resize', saveWindowBoundsSoon);
  win.on('maximize', () => {
    saveWindowBoundsSoon();
    win.webContents.send('ea:window-maximized', true);
  });
  win.on('unmaximize', () => {
    saveWindowBoundsSoon();
    win.webContents.send('ea:window-maximized', false);
  });
  win.on('show', () => {
    ensureAcrylic();
    tray?.setWindowVisible(true);
  });
  win.on('restore', ensureAcrylic);
  win.on('focus', ensureAcrylic);
  win.on('hide', () => tray?.setWindowVisible(false));

  win.on('close', (e) => {
    const current = configStore.get();
    if (!isQuitting && current.minimizeToTray) {
      e.preventDefault();
      win.hide();
      tray?.setWindowVisible(false);
    } else {
      saveWindowBoundsSoon();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const safe = getSafeExternalUrl(url);
    if (safe) shell.openExternal(safe).catch(() => {});
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, navUrl) => {
    if (navUrl.startsWith('file://')) return;
    const allowedOrigin = getServerOrigin(configStore.get().serverUrl);
    try {
      const targetOrigin = new URL(navUrl).origin;
      if (targetOrigin === allowedOrigin) return;
    } catch {}
    event.preventDefault();
    const safe = getSafeExternalUrl(navUrl);
    if (safe) shell.openExternal(safe).catch(() => {});
  });

  win.webContents.on('dom-ready', () => {
    const css = readOverlayCss();
    if (css) {
      win.webContents.insertCSS(css).catch(() => {});
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (errorCode === -3) return; // ERR_ABORTED
    if (validatedURL && validatedURL.startsWith('file://')) return;
    win.loadFile(OFFLINE_HTML_PATH, {
      query: {
        error: `${errorDescription || 'Load failed'} (${errorCode})`,
        url: validatedURL || configStore.get().serverUrl,
      },
    }).catch(() => {});
  });

  loadServerPage(win, cfg.serverUrl);
  return win;
}

function recreateMainWindow() {
  const prev = mainWindow;
  if (prev && !prev.isDestroyed()) {
    prev.removeAllListeners('close');
    prev.destroy();
  }
  mainWindow = null;
  createMainWindow({ forceShow: true });
}

function setupIpc() {
  ipcMain.handle('ea:get-config', () => configStore.get());

  ipcMain.handle('ea:update-config', async (_event, patch) => {
    const prev = configStore.get();
    const next = configStore.update(patch || {});

    if (
      prev.autoLaunch !== next.autoLaunch ||
      prev.startMinimized !== next.startMinimized
    ) {
      applyAutostart(app, next.autoLaunch, next.startMinimized);
    }

    if (JSON.stringify(prev.hotkeys) !== JSON.stringify(next.hotkeys)) {
      registerGlobalHotkeys();
    }

    if (JSON.stringify(prev.discordRpc) !== JSON.stringify(next.discordRpc)) {
      await rpc.syncConfig();
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ea:config-changed', next);
    }

    if (prev.serverUrl !== next.serverUrl && mainWindow && !mainWindow.isDestroyed()) {
      loadServerPage(mainWindow, next.serverUrl);
    }

    return next;
  });

  ipcMain.handle('ea:reload-server', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      loadServerPage(mainWindow, configStore.get().serverUrl);
    }
    return { ok: true };
  });

  ipcMain.handle('ea:recreate-window', () => {
    recreateMainWindow();
    return { ok: true };
  });

  ipcMain.handle('ea:window-minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('ea:window-maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });

  ipcMain.handle('ea:window-close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('ea:window-is-maximized', () => {
    return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized());
  });

  ipcMain.handle('ea:nav-back', () => {
    const wc = mainWindow?.webContents;
    if (wc?.canGoBack()) wc.goBack();
  });

  ipcMain.handle('ea:nav-forward', () => {
    const wc = mainWindow?.webContents;
    if (wc?.canGoForward()) wc.goForward();
  });

  ipcMain.handle('ea:nav-reload', () => {
    mainWindow?.webContents?.reload();
  });

  const updater = new GitHubAutoUpdater({
    currentVersion: app.getVersion(),
    onStatus: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ea:updater-status', status);
      }
    },
  });

  ipcMain.handle('ea:updater-check', () => updater.checkForUpdates());
  ipcMain.handle('ea:updater-download', () => updater.downloadUpdate());
  ipcMain.handle('ea:updater-install', async () => {
    if (!updater.downloadedPath) return { ok: false, error: 'No update downloaded' };
    const errStr = await shell.openPath(updater.downloadedPath);
    if (errStr) return { ok: false, error: errStr };
    setTimeout(() => {
      app.isQuitting = true;
      app.quit();
    }, 600);
    return { ok: true };
  });

  setTimeout(() => {
    updater.checkForUpdates().catch(() => {});
  }, 15000).unref();

  ipcMain.on('ea:playback-update', (_event, playback) => {
    tray?.updatePlayback(playback);
    rpc?.updatePlayback(playback);
    lastfm?.onPlaybackUpdate(playback);
  });

  ipcMain.handle('ea:rpc-status', () => rpc.getStatus());

  ipcMain.handle('ea:lyrics-fetch', (_event, payload) => {
    return lyrics.fetchLyrics(payload || {});
  });

  ipcMain.handle('ea:lastfm-start-auth', async (_event, { apiKey, apiSecret } = {}) => {
    const res = await lastfm.startAuth(apiKey, apiSecret);
    const safe = getSafeExternalUrl(res.authUrl);
    if (safe) await shell.openExternal(safe);
    return res;
  });

  ipcMain.handle('ea:lastfm-complete-auth', async (_event, { apiKey, apiSecret, token } = {}) => {
    const res = await lastfm.completeAuth(apiKey, apiSecret, token);
    const updated = configStore.update({
      lastfm: {
        apiKey: String(apiKey || '').trim(),
        apiSecret: String(apiSecret || '').trim(),
        sessionKey: res.sessionKey,
        username: res.username,
        enabled: true,
      },
    });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ea:config-changed', updated);
    }
    return { ...res, status: lastfm.getStatus() };
  });

  ipcMain.handle('ea:lastfm-disconnect', () => {
    const updated = configStore.update({
      lastfm: { sessionKey: '', username: '', enabled: false },
    });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ea:config-changed', updated);
    }
    return lastfm.getStatus();
  });

  ipcMain.handle('ea:lastfm-status', () => lastfm.getStatus());

  ipcMain.handle('ea:open-external', (_event, rawUrl) => {
    const safe = getSafeExternalUrl(rawUrl);
    if (safe) return shell.openExternal(safe);
    return false;
  });

  ipcMain.on('ea:theme-change', (_event, mode) => {
    nativeTheme.themeSource = mode === 'light' ? 'light' : 'dark';
  });
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
  }
  return 0;
}

async function checkForGithubUpdate() {
  try {
    const res = await fetch('https://api.github.com/repos/sxsxkdss/ethernetangel-electron/releases/latest', {
      headers: { 'User-Agent': `ethernetangel-desktop/${app.getVersion()}` },
    });
    if (!res.ok) return;
    const data = await res.json();
    const latest = String(data?.tag_name || '').replace(/^v/i, '');
    const url = getSafeExternalUrl(data?.html_url) || 'https://github.com/sxsxkdss/ethernetangel-electron/releases/latest';
    if (latest && compareSemver(app.getVersion(), latest) < 0 && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('ea:update-available', { version: latest, url });
    }
  } catch {}
}

app.on('second-instance', () => {
  showMainWindow();
});

app.whenReady().then(() => {
  configStore = new ConfigStore(app.getPath('userData'));
  rpc = new DiscordRpcService(() => configStore.get());
  lyrics = new LyricsService();
  lastfm = new LastFmService(() => configStore.get());

  tray = new TrayController({
    onCommand: (cmd) => sendCommand(cmd),
    onToggleWindow: () => toggleMainWindow(),
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });
  tray.create();

  setupIpc();
  createMainWindow();
  registerGlobalHotkeys();

  const cfg = configStore.get();
  if (cfg.autoLaunch) {
    applyAutostart(app, true, cfg.startMinimized);
  }
  rpc.syncConfig().catch(() => {});
  setTimeout(() => checkForGithubUpdate(), 4500);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow({ forceShow: true });
    } else {
      showMainWindow();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  rpc?.shutdown().catch(() => {});
  tray?.destroy();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) {
    app.quit();
  }
});
