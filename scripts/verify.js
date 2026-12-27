'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { parseLrc, cleanTrackQuery } = require('../src/main/lyrics');
const { signParams, getScrobbleThresholdMs } = require('../src/main/lastfm');
const { buildActivity, formatDiscordText } = require('../src/main/discord-rpc');
const { DEFAULT_DISCORD_CLIENT_ID, sanitizeConfig, sanitizeServerUrl } = require('../src/main/config');

function collectJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function checkSyntax() {
  const files = collectJsFiles(path.join(ROOT, 'src'));
  const playerJs = path.resolve(ROOT, '..', 'v0.2.0', 'public', 'js', 'player.js');
  if (fs.existsSync(playerJs)) files.push(playerJs);

  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  }
  console.log(`[ok] syntax checked ${files.length} JS files`);
}

function testIcons() {
  const icoPath = path.join(ROOT, 'assets', 'icon.ico');
  const pngPath = path.join(ROOT, 'assets', 'icon.png');
  const trayPath = path.join(ROOT, 'assets', 'tray.png');

  assert.ok(fs.existsSync(icoPath), 'assets/icon.ico missing');
  assert.ok(fs.existsSync(pngPath), 'assets/icon.png missing');
  assert.ok(fs.existsSync(trayPath), 'assets/tray.png missing');

  const ico = fs.readFileSync(icoPath);
  assert.ok(ico.length > 22, 'icon.ico too small');
  assert.equal(ico.readUInt16LE(0), 0, 'ICO reserved bytes must be 0');
  assert.equal(ico.readUInt16LE(2), 1, 'ICO type must be 1');
  assert.equal(ico.readUInt16LE(4), 1, 'ICO image count must be 1');

  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(ico.subarray(22, 30).equals(pngSig), 'ICO payload must be valid PNG');
  assert.ok(fs.readFileSync(pngPath).subarray(0, 8).equals(pngSig), 'icon.png invalid PNG');
  assert.ok(fs.readFileSync(trayPath).subarray(0, 8).equals(pngSig), 'tray.png invalid PNG');
  console.log('[ok] icon assets valid');
}

function testLyrics() {
  const lrc = [
    '[00:10.50] First line',
    '[00:15.250][01:02.00] Chorus line',
    '[00:05.00] Intro',
    '[ti:Ignored metadata]',
  ].join('\n');

  const parsed = parseLrc(lrc);
  assert.equal(parsed.length, 4);
  assert.deepEqual(parsed[0], { time: 5, text: 'Intro' });
  assert.deepEqual(parsed[1], { time: 10.5, text: 'First line' });
  assert.deepEqual(parsed[2], { time: 15.25, text: 'Chorus line' });
  assert.deepEqual(parsed[3], { time: 62, text: 'Chorus line' });

  const q1 = cleanTrackQuery('Burial - Archangel (Official Video)', '');
  assert.equal(q1.artist, 'Burial');
  assert.equal(q1.title, 'Archangel');

  const q2 = cleanTrackQuery('Nightcall (Slowed + Reverb) [HD]', 'Kavinsky - Topic');
  assert.equal(q2.artist, 'Kavinsky');
  assert.equal(q2.title, 'Nightcall');
  console.log('[ok] lyrics helpers');
}

function testLastFm() {
  // Known MD5 signature test: sorted keys excluding format & callback
  const sig = signParams(
    {
      method: 'auth.getSession',
      api_key: 'abc',
      token: '123',
      format: 'json',
    },
    'mysecret'
  );
  const crypto = require('node:crypto');
  const expected = crypto.createHash('md5').update('api_keyabcmethodauth.getSessiontoken123mysecret').digest('hex');
  assert.equal(sig, expected);

  assert.equal(getScrobbleThresholdMs(20), Infinity);
  assert.equal(getScrobbleThresholdMs(180), 90000);
  assert.equal(getScrobbleThresholdMs(600), 240000);
  console.log('[ok] lastfm helpers');
}

function testDiscordRpc() {
  assert.equal(formatDiscordText('A'), 'A ');
  assert.equal(formatDiscordText(''), 'ethernetangel');
  assert.equal(formatDiscordText('x'.repeat(200)).length, 128);

  const act = buildActivity(
    {
      id: 'trk-1',
      slug: 'my-track',
      title: 'X',
      artist: 'Test Artist',
      album: 'Test Mix',
      source: 'sc',
      coverUrl: 'blob:https://ethernetangel.com/abc',
      playing: true,
      currentTime: 30,
      duration: 180,
      playbackRate: 1.5,
    },
    { showTimestamps: true, showButton: true },
    'https://ethernetangel.com'
  );

  assert.equal(act.type, 2);
  assert.equal(act.details, 'X ');
  assert.equal(act.state, 'Test Artist');
  assert.equal(act.largeImageText, 'Test Mix [SC]');
  assert.equal(act.largeImageKey, undefined, 'blob: cover must be ignored');
  assert.ok(act.startTimestamp < act.endTimestamp, 'timestamps must be ordered');
  const totalMs = act.endTimestamp - act.startTimestamp;
  assert.ok(Math.abs(totalMs - 120000) < 2000, `expected ~120s scaled duration, got ${totalMs}`);
  assert.deepEqual(act.buttons, [
    { label: 'Listen on ethernetangel', url: 'https://ethernetangel.com/track/my-track' },
  ]);

  const actHttps = buildActivity(
    {
      title: 'Valid Cover',
      artist: 'Artist',
      coverUrl: 'https://ethernetangel.com/media/ext-covers/1',
      playing: false,
    },
    { showTimestamps: true, showButton: true },
    'http://127.0.0.1:3000'
  );
  assert.equal(actHttps.largeImageKey, 'https://ethernetangel.com/media/ext-covers/1');
  assert.equal(actHttps.startTimestamp, undefined);
  assert.equal(actHttps.buttons, undefined, 'localhost URL must not add Discord button');
  console.log('[ok] discord rpc helpers');
}

function testConfig() {
  assert.equal(sanitizeServerUrl('javascript:alert(1)'), 'https://ethernetangel.com');
  assert.equal(sanitizeServerUrl('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000');

  const cfg = sanitizeConfig({
    serverUrl: 'https://example.org/',
    equalizer: {
      enabled: true,
      preamp: 99,
      bands: [20, -20, 3.33, 0],
    },
    visualizer: { mode: 'invalid' },
  });
  assert.equal(cfg.serverUrl, 'https://example.org');
  assert.equal(cfg.equalizer.preamp, 12);
  assert.equal(cfg.equalizer.bands.length, 10);
  assert.equal(cfg.equalizer.bands[0], 12);
  assert.equal(cfg.equalizer.bands[1], -12);
  assert.equal(cfg.equalizer.bands[2], 3.3);
  assert.equal(cfg.visualizer.mode, 'off');
  assert.equal(DEFAULT_DISCORD_CLIENT_ID, '1586761178103947397');
  assert.equal(cfg.discordRpc.clientId, '1586761178103947397');
  console.log('[ok] config sanitization');
}

checkSyntax();
testIcons();
testLyrics();
testLastFm();
testDiscordRpc();
testConfig();
console.log('ALL VERIFICATION CHECKS PASSED');
