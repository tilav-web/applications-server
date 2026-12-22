import * as zlib from 'node:zlib';

import * as jpeg from 'jpeg-js';

import {
  cropToPpm,
  encodePng,
  extractPdfImages,
  PdfImageError,
  type RgbImage,
} from './pdf-image.util';

/** Bitta rasm obyektli minimal PDF */
function pdfWithImage(dict: string, stream: Buffer, extra = ''): Buffer {
  return Buffer.concat([
    Buffer.from(
      `%PDF-1.3\n${extra}1 0 obj\n<< /Type /Catalog >>\nendobj\n5 0 obj\n<< ${dict} /Length ${stream.length} >>\nstream\n`,
      'latin1',
    ),
    stream,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
}

function gradient(w: number, h: number): Buffer {
  const b = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      b[o] = x % 256;
      b[o + 1] = y % 256;
      b[o + 2] = (x + y) % 256;
    }
  }
  return b;
}

describe('extractPdfImages', () => {
  const W = 420;
  const H = 410;

  it('reads an uncompressed RGB image (jsPDF export)', () => {
    const px = gradient(W, H);
    const pdf = pdfWithImage(
      `/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8`,
      px,
      '3 0 obj\n<< /ProcSet [/PDF /ImageB /ImageC /ImageI] >>\nendobj\n',
    );
    const [img] = extractPdfImages(pdf);
    expect(img.width).toBe(W);
    expect(img.height).toBe(H);
    expect(img.data.equals(px)).toBe(true);
  });

  it('reads FlateDecode with PNG predictors (Sub / Up / Paeth rows)', () => {
    const px = gradient(W, H);
    const rowLen = W * 3;
    const filtered = Buffer.alloc((rowLen + 1) * H);
    for (let y = 0; y < H; y++) {
      const type = y % 3 === 0 ? 1 : y % 3 === 1 ? 2 : 0;
      filtered[y * (rowLen + 1)] = type;
      for (let i = 0; i < rowLen; i++) {
        const x = px[y * rowLen + i];
        const a = i >= 3 ? px[y * rowLen + i - 3] : 0;
        const b = y > 0 ? px[(y - 1) * rowLen + i] : 0;
        filtered[y * (rowLen + 1) + 1 + i] = (type === 1 ? x - a : type === 2 ? x - b : x) & 0xff;
      }
    }
    const pdf = pdfWithImage(
      `/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${W} >>`,
      zlib.deflateSync(filtered),
    );
    const [img] = extractPdfImages(pdf);
    expect(img.data.equals(px)).toBe(true);
  });

  it('converts grayscale to RGB', () => {
    const gray = Buffer.alloc(W * H, 77);
    const pdf = pdfWithImage(
      `/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 8`,
      gray,
    );
    const [img] = extractPdfImages(pdf);
    expect([img.data[0], img.data[1], img.data[2]]).toEqual([77, 77, 77]);
  });

  it('decodes JPEG (DCTDecode)', () => {
    const rgba = Buffer.alloc(W * H * 4, 200);
    const encoded = jpeg.encode({ data: rgba, width: W, height: H }, 90).data;
    const pdf = pdfWithImage(
      `/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
      Buffer.from(encoded),
    );
    const [img] = extractPdfImages(pdf);
    expect(img.width).toBe(W);
    expect(img.data.length).toBe(W * H * 3);
    expect(Math.abs(img.data[0] - 200)).toBeLessThan(6);
  });

  it('skips small images (logos, icons)', () => {
    const pdf = pdfWithImage(
      '/Type /XObject /Subtype /Image /Width 40 /Height 40 /ColorSpace /DeviceRGB /BitsPerComponent 8',
      Buffer.alloc(40 * 40 * 3),
    );
    expect(extractPdfImages(pdf)).toEqual([]);
  });

  it('rejects non-PDF and encrypted files with a clear message', () => {
    expect(() => extractPdfImages(Buffer.from('PK\x03\x04 not a pdf'))).toThrow(PdfImageError);
    expect(() =>
      extractPdfImages(Buffer.from('%PDF-1.7\ntrailer << /Encrypt 9 0 R >>', 'latin1')),
    ).toThrow(/parol/);
  });
});

describe('encodePng / cropToPpm', () => {
  const img: RgbImage = {
    width: 3,
    height: 2,
    data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]),
  };

  it('writes a valid PNG with the raw rows inside IDAT', () => {
    const png = encodePng(img);
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    const idatAt = png.indexOf('IDAT');
    const len = png.readUInt32BE(idatAt - 4);
    const raw = zlib.inflateSync(png.subarray(idatAt + 4, idatAt + 4 + len));
    expect([...raw]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  });

  it('crops with white padding and integer upscaling', () => {
    const ppm = cropToPpm(img, 1, 0, 3, 1, { pad: 1, scale: 2 });
    const header = 'P6\n6 4\n255\n';
    expect(ppm.subarray(0, header.length).toString('latin1')).toBe(header);
    const body = ppm.subarray(header.length);
    expect([body[0], body[1], body[2]]).toEqual([255, 255, 255]); // hoshiya
    const firstPixel = (1 * 6 + 1) * 3; // (1,1) — kesmaning (0,0) nuqtasi
    expect([body[firstPixel], body[firstPixel + 1], body[firstPixel + 2]]).toEqual([4, 5, 6]);
  });
});
