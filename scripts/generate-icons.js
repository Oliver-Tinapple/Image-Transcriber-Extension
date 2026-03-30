// Generates simple PNG icons for the extension
// Uses raw PNG encoding (no dependencies needed)

function createPNG(size) {
  // Create a camera/image icon on a blue background
  const pixels = [];
  const bg = [66, 133, 244]; // Google blue
  const fg = [255, 255, 255]; // White

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;

      // Rounded corner mask
      const cornerR = 0.12;
      const inBounds = (
        (nx >= cornerR && nx <= 1 - cornerR) ||
        (ny >= cornerR && ny <= 1 - cornerR) ||
        (Math.hypot(nx - cornerR, ny - cornerR) <= cornerR) ||
        (Math.hypot(nx - (1 - cornerR), ny - cornerR) <= cornerR) ||
        (Math.hypot(nx - cornerR, ny - (1 - cornerR)) <= cornerR) ||
        (Math.hypot(nx - (1 - cornerR), ny - (1 - cornerR)) <= cornerR)
      );

      if (!inBounds) {
        pixels.push(0, 0, 0, 0); // transparent
        continue;
      }

      // Draw a simple camera icon:
      // - Rectangle body (rounded)
      // - Circle lens in center
      // - Small bump on top for viewfinder

      // Camera body: rounded rectangle from 0.15-0.85 x, 0.30-0.80 y
      const bodyLeft = 0.15, bodyRight = 0.85;
      const bodyTop = 0.30, bodyBottom = 0.80;
      const bodyCornerR = 0.06;

      // Viewfinder bump on top
      const bumpLeft = 0.35, bumpRight = 0.65;
      const bumpTop = 0.20, bumpBottom = 0.32;

      const inBody = inRoundedRect(nx, ny, bodyLeft, bodyTop, bodyRight, bodyBottom, bodyCornerR);
      const inBump = nx >= bumpLeft && nx <= bumpRight && ny >= bumpTop && ny <= bumpBottom;

      // Circle lens (outline): center at (0.50, 0.55), radius 0.16
      const lensCx = 0.50, lensCy = 0.55, lensR = 0.16;
      const distToLens = Math.hypot(nx - lensCx, ny - lensCy);
      const lensThickness = size >= 48 ? 0.035 : 0.05;
      const inLensRing = distToLens >= lensR - lensThickness && distToLens <= lensR + lensThickness;

      // Small dot in center of lens
      const inLensDot = distToLens <= 0.04;

      const isCamera = inBody || inBump;
      const isLens = inLensRing || inLensDot;

      if (isLens && isCamera) {
        // Lens detail on camera body = blue on white
        pixels.push(bg[0], bg[1], bg[2], 255);
      } else if (isCamera) {
        pixels.push(fg[0], fg[1], fg[2], 255);
      } else {
        pixels.push(bg[0], bg[1], bg[2], 255);
      }
    }
  }

  return encodePNG(size, size, pixels);
}

function inRoundedRect(px, py, left, top, right, bottom, r) {
  if (px < left || px > right || py < top || py > bottom) return false;

  // Check corners
  if (px < left + r && py < top + r) return Math.hypot(px - (left + r), py - (top + r)) <= r;
  if (px > right - r && py < top + r) return Math.hypot(px - (right - r), py - (top + r)) <= r;
  if (px < left + r && py > bottom - r) return Math.hypot(px - (left + r), py - (bottom - r)) <= r;
  if (px > right - r && py > bottom - r) return Math.hypot(px - (right - r), py - (bottom - r)) <= r;

  return true;
}

function encodePNG(width, height, pixels) {
  // Minimal PNG encoder
  const crc32Table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    crc32Table[i] = c;
  }
  function crc32(buf) {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = crc32Table[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  }

  function adler32(buf) {
    let a = 1, b = 0;
    for (let i = 0; i < buf.length; i++) {
      a = (a + buf[i]) % 65521;
      b = (b + a) % 65521;
    }
    return ((b << 16) | a) >>> 0;
  }

  const raw = [];
  for (let y = 0; y < height; y++) {
    raw.push(0);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw.push(pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]);
    }
  }
  const rawBuf = Buffer.from(raw);

  const deflated = deflateStored(rawBuf);

  function deflateStored(data) {
    const blocks = [];
    const maxBlock = 65535;
    for (let i = 0; i < data.length; i += maxBlock) {
      const end = Math.min(i + maxBlock, data.length);
      const len = end - i;
      const last = end === data.length ? 1 : 0;
      blocks.push(last);
      blocks.push(len & 0xFF, (len >> 8) & 0xFF);
      blocks.push((~len) & 0xFF, ((~len) >> 8) & 0xFF);
      for (let j = i; j < end; j++) blocks.push(data[j]);
    }
    const adler = adler32(data);
    return Buffer.from([
      0x78, 0x01,
      ...blocks,
      (adler >> 24) & 0xFF, (adler >> 16) & 0xFF, (adler >> 8) & 0xFF, adler & 0xFF
    ]);
  }

  function chunk(type, data) {
    const typeBytes = Buffer.from(type);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length);
    const crcData = Buffer.concat([typeBytes, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcData));
    return Buffer.concat([lenBuf, typeBytes, data, crcBuf]);
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflated),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const fs = require('fs');
const path = require('path');
const iconsDir = path.join(__dirname, '..', 'icons');
fs.mkdirSync(iconsDir, { recursive: true });

[16, 48, 128].forEach(size => {
  const png = createPNG(size);
  const dest = path.join(iconsDir, `icon${size}.png`);
  fs.writeFileSync(dest, png);
  console.log(`Generated: icon${size}.png (${png.length} bytes)`);
});
