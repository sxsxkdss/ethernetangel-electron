'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const { DesktopAudioEngine } = require('./audio-engine');
const { PlaybackTracker } = require('./playback-tracker');
const { DesktopOverlayUI } = require('./ui-overlay');

const audioEngine = new DesktopAudioEngine();
const tracker = new PlaybackTracker((snapshot) => {
  ipcRenderer.send('ea:playback-update', snapshot);
});

let overlayUI = null;

contextBridge.exposeInMainWorld('eaDesktop', {
  isDesktop: true,
  version: '1.0.3',
  reportPlayback: (data) => tracker.reportFromBridge(data),
  openSettings: () => overlayUI?.openSettings(),
  openLyrics: () => overlayUI?.openLyrics(),
  openEq: () => overlayUI?.openEq(),
  retryServer: () => ipcRenderer.invoke('ea:reload-server'),
});

async function bootstrap() {
  let config;
  try {
    config = await ipcRenderer.invoke('ea:get-config');
  } catch {
    config = {};
  }

  audioEngine.init(config.equalizer, config.visualizer?.mode || 'off');
  tracker.init();

  overlayUI = new DesktopOverlayUI({
    ipcRenderer,
    audioEngine,
    tracker,
    initialConfig: config,
  });
  overlayUI.init();
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', () => bootstrap(), { once: true });
} else {
  bootstrap();
}
