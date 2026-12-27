'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC_PUBLIC = path.resolve(ROOT, '..', 'v0.2.0', 'public');
const ASSETS = path.join(ROOT, 'assets');

const SRC_ICON = path.join(SRC_PUBLIC, 'icon-512.png');
const SRC_TRAY = path.join(SRC_PUBLIC, 'favicon.png');

function buildPngIco(pngBuffer) {
  // Vista+ ICO container header wrapping a single PNG payload (width=0/height=0 denotes >=256px)
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: 1 = icon
  header.writeUInt16LE(1, 4); // image count

  // ICONDIRENTRY (16 bytes)
  header.writeUInt8(0, 6); // width (0 = 256+)
  header.writeUInt8(0, 7); // height (0 = 256+)
  header.writeUInt8(0, 8); // color palette
  header.writeUInt8(0, 9); // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(pngBuffer.length, 14); // image byte size
  header.writeUInt32LE(header.length, 18); // offset to image data

  return Buffer.concat([header, pngBuffer]);
}

function main() {
  if (!fs.existsSync(SRC_ICON)) {
    throw new Error(`Source icon not found: ${SRC_ICON}`);
  }
  if (!fs.existsSync(SRC_TRAY)) {
    throw new Error(`Source tray icon not found: ${SRC_TRAY}`);
  }

  fs.mkdirSync(ASSETS, { recursive: true });

  const iconPng = fs.readFileSync(SRC_ICON);
  const trayPng = fs.readFileSync(SRC_TRAY);

  // Verify PNG signature
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!iconPng.subarray(0, 8).equals(pngSig)) {
    throw new Error('Source icon-512.png is not a valid PNG file');
  }

  fs.writeFileSync(path.join(ASSETS, 'icon.png'), iconPng);
  fs.writeFileSync(path.join(ASSETS, 'tray.png'), trayPng);
  fs.writeFileSync(path.join(ASSETS, 'icon.ico'), buildPngIco(iconPng));

  console.log('Generated assets/icon.png, assets/tray.png, assets/icon.ico');
}

main();
