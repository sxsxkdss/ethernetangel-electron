'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC_PUBLIC = path.resolve(ROOT, '..', 'v0.2.0', 'public');
const ASSETS = path.join(ROOT, 'assets');

const SRC_ICON = path.join(SRC_PUBLIC, 'icon-512.png');
const SRC_TRAY = path.join(SRC_PUBLIC, 'favicon.png');

function generateMultiSizeIco(srcPngPath, destIcoPath) {
  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$srcPath = $env:EA_SRC_PNG
$dstPath = $env:EA_DST_ICO

$src = [System.Drawing.Bitmap]::FromFile($srcPath)
try {
  $sizes = @(16, 24, 32, 48, 64, 128, 256)
  $payloads = New-Object System.Collections.Generic.List[byte[]]

  foreach ($s in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $g.Clear([System.Drawing.Color]::Transparent)
        $g.DrawImage($src, 0, 0, $s, $s)
      } finally {
        $g.Dispose()
      }

      if ($s -eq 256) {
        $ms = New-Object System.IO.MemoryStream
        try {
          $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
          $payloads.Add($ms.ToArray())
        } finally {
          $ms.Dispose()
        }
      } else {
        # 32-bit BGRA DIB (BITMAPINFOHEADER 40 bytes + bottom-up XOR pixels + 1-bit AND mask)
        $andRowBytes = [int]([Math]::Ceiling($s / 32.0) * 4)
        $xorBytes = $s * $s * 4
        $andBytes = $andRowBytes * $s
        $ms = New-Object System.IO.MemoryStream
        $bw = New-Object System.IO.BinaryWriter($ms)
        try {
          $bw.Write([UInt32]40)           # biSize
          $bw.Write([Int32]$s)             # biWidth
          $bw.Write([Int32]($s * 2))       # biHeight (XOR + AND)
          $bw.Write([UInt16]1)             # biPlanes
          $bw.Write([UInt16]32)            # biBitCount
          $bw.Write([UInt32]0)             # biCompression (BI_RGB)
          $bw.Write([UInt32]($xorBytes + $andBytes)) # biSizeImage
          $bw.Write([Int32]0)              # biXPelsPerMeter
          $bw.Write([Int32]0)              # biYPelsPerMeter
          $bw.Write([UInt32]0)             # biClrUsed
          $bw.Write([UInt32]0)             # biClrImportant

          $rect = New-Object System.Drawing.Rectangle(0, 0, $s, $s)
          $bmpData = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
          try {
            $stride = $bmpData.Stride
            $raw = New-Object byte[] ($stride * $s)
            [System.Runtime.InteropServices.Marshal]::Copy($bmpData.Scan0, $raw, 0, $raw.Length)
            # Bottom-up rows
            for ($y = $s - 1; $y -ge 0; $y--) {
              $bw.Write($raw, $y * $stride, $s * 4)
            }
          } finally {
            $bmp.UnlockBits($bmpData)
          }

          # Zeroed AND mask (alpha channel handles transparency)
          $mask = New-Object byte[] $andBytes
          $bw.Write($mask)
          $bw.Flush()
          $payloads.Add($ms.ToArray())
        } finally {
          $bw.Dispose()
          $ms.Dispose()
        }
      }
    } finally {
      $bmp.Dispose()
    }
  }

  $fsOut = [System.IO.File]::Open($dstPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write)
  $out = New-Object System.IO.BinaryWriter($fsOut)
  try {
    $out.Write([UInt16]0)             # reserved
    $out.Write([UInt16]1)             # type: icon
    $out.Write([UInt16]$sizes.Count)  # count

    $offset = 6 + (16 * $sizes.Count)
    for ($i = 0; $i -lt $sizes.Count; $i++) {
      $s = $sizes[$i]
      $data = $payloads[$i]
      $wByte = if ($s -ge 256) { [byte]0 } else { [byte]$s }
      $out.Write($wByte)              # width
      $out.Write($wByte)              # height
      $out.Write([byte]0)             # palette
      $out.Write([byte]0)             # reserved
      $out.Write([UInt16]1)           # planes
      $out.Write([UInt16]32)          # bpp
      $out.Write([UInt32]$data.Length)# size
      $out.Write([UInt32]$offset)     # offset
      $offset += $data.Length
    }
    foreach ($data in $payloads) {
      $out.Write($data)
    }
    $out.Flush()
  } finally {
    $out.Dispose()
    $fsOut.Dispose()
  }
} finally {
  $src.Dispose()
}
`;

  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        EA_SRC_PNG: srcPngPath,
        EA_DST_ICO: destIcoPath,
      },
    }
  );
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

  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!iconPng.subarray(0, 8).equals(pngSig)) {
    throw new Error('Source icon-512.png is not a valid PNG file');
  }

  const destIconPng = path.join(ASSETS, 'icon.png');
  const destTrayPng = path.join(ASSETS, 'tray.png');
  const destIco = path.join(ASSETS, 'icon.ico');

  fs.writeFileSync(destIconPng, iconPng);
  fs.writeFileSync(destTrayPng, trayPng);

  if (process.platform === 'win32') {
    generateMultiSizeIco(destIconPng, destIco);
  } else {
    throw new Error('Multi-resolution ICO generation requires Windows (System.Drawing)');
  }

  console.log('Generated assets/icon.png, assets/tray.png, and 7-size assets/icon.ico');
}

main();
