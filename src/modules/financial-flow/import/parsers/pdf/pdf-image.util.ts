import * as zlib from 'node:zlib';

import * as jpeg from 'jpeg-js';

/** Xom RGB rasm (har piksel 3 bayt, qatorma-qator) */
export interface RgbImage {
  width: number;
  height: number;
  data: Buffer;
}

export class PdfImageError extends Error {}

const MIN_IMAGE_SIDE = 400;

function findDictValue(dict: string, key: string): string | null {
  const m = new RegExp(
    `/${key}\\s*(\\[[^\\]]*\\]|<<[\\s\\S]*?>>|/[A-Za-z0-9]+|\\d+\\s+\\d+\\s+R|-?\\d+(?:\\.\\d+)?)`,
  ).exec(dict);
  return m ? m[1].trim() : null;
}

/** `12 0 R` → obyektning qiymati (faqat oddiy son uchun, masalan /Length) */
function resolveNumber(buf: Buffer, raw: string | null): number | null {
  if (!raw) return null;
  const ref = /^(\d+)\s+(\d+)\s+R$/.exec(raw);
  if (!ref) return Number.isFinite(Number(raw)) ? Number(raw) : null;
  const marker = Buffer.from(`\n${ref[1]} ${ref[2]} obj`, 'latin1');
  let pos = buf.indexOf(marker);
  if (pos < 0) pos = buf.indexOf(Buffer.from(`\r${ref[1]} ${ref[2]} obj`, 'latin1'));
  if (pos < 0) return null;
  const tail = buf.subarray(pos + marker.length, pos + marker.length + 64).toString('latin1');
  const m = /^\s*(\d+)/.exec(tail);
  return m ? Number(m[1]) : null;
}

/** PNG predictor (DecodeParms /Predictor 10–15) ni ochish */
function unpredictPng(data: Buffer, columns: number, colors: number): Buffer {
  const bpp = colors;
  const rowLen = columns * colors;
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = Buffer.alloc(rows * rowLen);
  for (let r = 0; r < rows; r++) {
    const filter = data[r * (rowLen + 1)];
    const src = r * (rowLen + 1) + 1;
    const dst = r * rowLen;
    for (let i = 0; i < rowLen; i++) {
      const x = data[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = r > 0 ? out[dst - rowLen + i] : 0;
      const c = r > 0 && i >= bpp ? out[dst - rowLen + i - bpp] : 0;
      let v: number;
      switch (filter) {
        case 1:
          v = x + a;
          break;
        case 2:
          v = x + b;
          break;
        case 3:
          v = x + ((a + b) >> 1);
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default:
          v = x;
      }
      out[dst + i] = v & 0xff;
    }
  }
  return out;
}

function toRgb(pixels: Buffer, width: number, height: number, colors: number): Buffer {
  if (colors === 3) return pixels.subarray(0, width * height * 3);
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    if (colors === 1) {
      const g = pixels[i];
      out[i * 3] = g;
      out[i * 3 + 1] = g;
      out[i * 3 + 2] = g;
    } else if (colors === 4) {
      // DeviceCMYK → RGB (taxminiy)
      const c = pixels[i * 4] / 255;
      const m = pixels[i * 4 + 1] / 255;
      const y = pixels[i * 4 + 2] / 255;
      const k = pixels[i * 4 + 3] / 255;
      out[i * 3] = Math.round(255 * (1 - c) * (1 - k));
      out[i * 3 + 1] = Math.round(255 * (1 - m) * (1 - k));
      out[i * 3 + 2] = Math.round(255 * (1 - y) * (1 - k));
    }
  }
  return out;
}

/**
 * PDF ichidagi katta rasmlarni (sahifa skrinshotlari) tartib bilan ajratib oladi.
 * Qo'llab-quvvatlanadi: siqilmagan, FlateDecode (PNG predictor bilan) va DCTDecode (JPEG).
 * Matnli (vektor) PDF lar bu yerda rasm bermaydi — chaqiruvchi alohida xabar beradi.
 */
export function extractPdfImages(buf: Buffer): RgbImage[] {
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new PdfImageError('Fayl PDF formatida emas');
  }
  if (buf.indexOf(Buffer.from('/Encrypt', 'latin1')) >= 0) {
    throw new PdfImageError('PDF parol bilan himoyalangan — himoyasiz nusxasini yuklang');
  }
  const images: RgbImage[] = [];
  const needle = Buffer.from('/Image', 'latin1');
  let pos = 0;
  while ((pos = buf.indexOf(needle, pos)) >= 0) {
    const next = buf[pos + needle.length];
    // `/ImageB`, `/ImageC` kabi ProcSet nomlarini o'tkazib yuborish
    if (next !== undefined && /[A-Za-z]/.test(String.fromCharCode(next))) {
      pos += needle.length;
      continue;
    }
    const windowStart = Math.max(0, pos - 4096);
    const head = buf.subarray(windowStart, pos).toString('latin1');
    const objIdx = head.lastIndexOf(' obj');
    const streamPos = buf.indexOf(Buffer.from('stream', 'latin1'), pos);
    if (objIdx < 0 || streamPos < 0) {
      pos += needle.length;
      continue;
    }
    const dict = buf.subarray(windowStart + objIdx, streamPos).toString('latin1');
    if (!/\/Subtype\s*\/Image\b/.test(dict) || dict.includes('endobj')) {
      pos += needle.length;
      continue;
    }
    const width = Number(findDictValue(dict, 'Width'));
    const height = Number(findDictValue(dict, 'Height'));
    const length = resolveNumber(buf, findDictValue(dict, 'Length'));
    const bpc = Number(findDictValue(dict, 'BitsPerComponent') ?? 8);
    const cs = findDictValue(dict, 'ColorSpace') ?? '/DeviceRGB';
    const filter = findDictValue(dict, 'Filter') ?? '';
    let start = streamPos + 'stream'.length;
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;
    pos = start;
    if (!width || !height || width < MIN_IMAGE_SIDE || height < MIN_IMAGE_SIDE || !length) continue;
    if (/\/SMask|\/ImageMask\s+true/.test(dict) && !/\/ColorSpace/.test(dict)) continue;
    const raw = buf.subarray(start, start + length);
    pos = start + length;

    if (/DCTDecode/.test(filter)) {
      const decoded = jpeg.decode(raw, {
        useTArray: true,
        formatAsRGBA: false,
        maxMemoryUsageInMB: 1024,
      });
      images.push({
        width: decoded.width,
        height: decoded.height,
        data: Buffer.from(decoded.data),
      });
      continue;
    }
    if (bpc !== 8) continue;
    const colors = /DeviceGray|CalGray/.test(cs) ? 1 : /DeviceCMYK/.test(cs) ? 4 : 3;
    let pixels: Buffer;
    if (/FlateDecode/.test(filter)) {
      const inflated = zlib.inflateSync(raw);
      const parms = findDictValue(dict, 'DecodeParms') ?? '';
      const predictor = Number(/\/Predictor\s+(\d+)/.exec(parms)?.[1] ?? 1);
      pixels = predictor >= 10 ? unpredictPng(inflated, width, colors) : inflated;
    } else if (!filter) {
      pixels = raw;
    } else {
      continue; // LZW, JBIG2 va boshqalar — hozircha yo'q
    }
    if (pixels.length < width * height * colors) continue;
    images.push({ width, height, data: toRgb(pixels, width, height, colors) });
  }
  return images;
}

// ── PNG (chap panelda ko'rsatish uchun) ───────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** RGB rasmni PNG ga (filtr 0 + deflate) — tashqi kutubxonasiz */
export function encodePng(img: RgbImage): Buffer {
  const rowLen = img.width * 3;
  const raw = Buffer.alloc((rowLen + 1) * img.height);
  for (let y = 0; y < img.height; y++) {
    raw[y * (rowLen + 1)] = 0;
    img.data.copy(raw, y * (rowLen + 1) + 1, y * rowLen, (y + 1) * rowLen);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** OCR uchun kesma (oq hoshiya bilan, ixtiyoriy kattalashtirish) — PPM (P6) formatida */
export function cropToPpm(
  img: RgbImage,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  opts: { pad?: number; scale?: number } = {},
): Buffer {
  const pad = opts.pad ?? 12;
  const scale = Math.max(1, Math.round(opts.scale ?? 1));
  const cx0 = Math.max(0, Math.floor(x0));
  const cy0 = Math.max(0, Math.floor(y0));
  const cx1 = Math.min(img.width, Math.ceil(x1));
  const cy1 = Math.min(img.height, Math.ceil(y1));
  const w = Math.max(1, cx1 - cx0) * scale + pad * 2;
  const h = Math.max(1, cy1 - cy0) * scale + pad * 2;
  const body = Buffer.alloc(w * h * 3, 255);
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      const s = (y * img.width + x) * 3;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const d = (((y - cy0) * scale + dy + pad) * w + (x - cx0) * scale + dx + pad) * 3;
          body[d] = img.data[s];
          body[d + 1] = img.data[s + 1];
          body[d + 2] = img.data[s + 2];
        }
      }
    }
  }
  return Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`, 'latin1'), body]);
}
