'use strict';

const { Menu, Tray, nativeImage } = require('electron');
const path = require('node:path');

function truncate(str, max = 48) {
  const s = String(str || '').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

class TrayController {
  constructor({ onCommand, onToggleWindow, onQuit }) {
    this.onCommand = onCommand;
    this.onToggleWindow = onToggleWindow;
    this.onQuit = onQuit;
    this.tray = null;
    this.playback = null;
    this.isWindowVisible = true;
  }

  create() {
    if (this.tray) return this.tray;
    const iconPath = path.resolve(__dirname, '../../assets/tray.png');
    let img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) {
      const size = process.platform === 'win32' ? 16 : 22;
      img = img.resize({ width: size, height: size });
    }
    this.tray = new Tray(img);
    this.tray.setToolTip('ethernetangel');
    this.tray.on('click', () => {
      this.onToggleWindow?.();
    });
    this.updateMenu();
    return this.tray;
  }

  updatePlayback(playback) {
    this.playback = playback;
    if (!this.tray) return;
    if (playback?.title) {
      const artist = playback.artist ? ` · ${playback.artist}` : '';
      this.tray.setToolTip(truncate(`ethernetangel — ${playback.title}${artist}`, 120));
    } else {
      this.tray.setToolTip('ethernetangel');
    }
    this.updateMenu();
  }

  setWindowVisible(visible) {
    this.isWindowVisible = Boolean(visible);
    this.updateMenu();
  }

  updateMenu() {
    if (!this.tray) return;
    const p = this.playback;
    const hasTrack = Boolean(p && p.title);
    const header = hasTrack
      ? truncate(`${p.title}${p.artist ? ` — ${p.artist}` : ''}`, 48)
      : 'ethernetangel — Остановлено';

    const menu = Menu.buildFromTemplate([
      { label: header, enabled: false },
      { type: 'separator' },
      {
        label: p?.playing ? 'Пауза' : 'Воспроизвести',
        click: () => this.onCommand?.('togglePlay'),
      },
      {
        label: 'Следующий трек',
        click: () => this.onCommand?.('next'),
      },
      {
        label: 'Предыдущий трек',
        click: () => this.onCommand?.('prev'),
      },
      { type: 'separator' },
      {
        label: 'Открыть тексты',
        click: () => this.onCommand?.('openLyrics'),
      },
      {
        label: 'Эквалайзер',
        click: () => this.onCommand?.('openEq'),
      },
      {
        label: 'Настройки десктопа',
        click: () => this.onCommand?.('openSettings'),
      },
      { type: 'separator' },
      {
        label: 'Показать / Скрыть окно',
        click: () => this.onToggleWindow?.(),
      },
      {
        label: 'Выход',
        click: () => this.onQuit?.(),
      },
    ]);

    this.tray.setContextMenu(menu);
  }

  destroy() {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}

module.exports = { TrayController };
