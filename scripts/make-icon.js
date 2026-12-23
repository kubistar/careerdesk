// 임시 앱 아이콘(build/icon.png, 1024x1024)을 만든다. 외부 의존성 없이 PNG 를 직접 쓴다. 실제 아이콘이 생기면 build/icon.png 만 바꾸면 된다.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const SIZE = 1024;
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'icon.png');

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
const cx = SIZE / 2;
const radius = SIZE * 0.22; // 둥근 사각형 모서리
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0;
  for (let x = 0; x < SIZE; x++) {
    const o = y * (SIZE * 4 + 1) + 1 + x * 4;
    // 둥근 사각형 안쪽인지
    const dx = Math.max(Math.abs(x - cx) - (cx - radius), 0);
    const dy = Math.max(Math.abs(y - cx) - (cx - radius), 0);
    const inside = Math.hypot(dx, dy) <= radius;
    if (!inside) { raw[o + 3] = 0; continue; }
    // 배경: 파란 그라데이션
    const t = (x + y) / (2 * SIZE);
    let r = Math.round(37 + 40 * t), g = Math.round(99 + 40 * t), b = Math.round(235 - 20 * t);
    // 흰색 "C": 고리에서 오른쪽 부분을 비운다
    const d = Math.hypot(x - cx, y - cx);
    const ang = Math.atan2(y - cx, x - cx); // 오른쪽이 0
    if (d > SIZE * 0.2 && d < SIZE * 0.33 && Math.abs(ang) > 0.62) { r = 255; g = 255; b = 255; }
    raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = 255;
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log(`${out} ${png.length} bytes`);
