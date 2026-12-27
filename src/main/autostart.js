'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function getLinuxDesktopPath() {
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'autostart', 'ethernetangel.desktop');
}

function escapeDesktopExec(execPath) {
  if (/[\s"\\]/.test(execPath)) {
    return `"${execPath.replace(/(["\\])/g, '\\$1')}"`;
  }
  return execPath;
}

function applyAutostart(app, enabled, startMinimized = false) {
  const isEnabled = Boolean(enabled);
  const args = startMinimized ? ['--minimized'] : [];

  try {
    if (process.platform === 'win32') {
      if (app.isPackaged) {
        app.setLoginItemSettings({
          openAtLogin: isEnabled,
          args,
        });
      } else {
        app.setLoginItemSettings({
          openAtLogin: isEnabled,
          path: process.execPath,
          args: [path.resolve(__dirname, '../..'), ...args],
        });
      }
      return { ok: true };
    }

    if (process.platform === 'linux') {
      const desktopPath = getLinuxDesktopPath();
      if (!isEnabled) {
        if (fs.existsSync(desktopPath)) {
          fs.unlinkSync(desktopPath);
        }
        return { ok: true };
      }

      const execTarget = process.env.APPIMAGE || process.execPath;
      const execArgs = (!process.env.APPIMAGE && !app.isPackaged)
        ? [path.resolve(__dirname, '../..'), ...args]
        : args;
      const execLine = [escapeDesktopExec(execTarget), ...execArgs].join(' ');

      const content = [
        '[Desktop Entry]',
        'Type=Application',
        'Name=ethernetangel',
        'Comment=ethernetangel music archive desktop client',
        `Exec=${execLine}`,
        'Terminal=false',
        'StartupNotify=false',
        'X-GNOME-Autostart-enabled=true',
        '',
      ].join('\n');

      fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
      fs.writeFileSync(desktopPath, content, { encoding: 'utf8', mode: 0o644 });
      return { ok: true };
    }

    return { ok: true };
  } catch (err) {
    console.error('[autostart] failed:', err);
    return { ok: false, error: err?.message || String(err) };
  }
}

module.exports = {
  applyAutostart,
  getLinuxDesktopPath,
};
