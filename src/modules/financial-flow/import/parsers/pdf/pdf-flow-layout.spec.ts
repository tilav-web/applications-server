import {
  assignIconsInOrder,
  classifyIcon,
  detectLayout,
  ICON_ORDER,
  ICON_TEMPLATES,
} from './pdf-flow-layout';
import type { RgbImage } from './pdf-image.util';

type Color = [number, number, number];

const W = 2104;
const GRAY_BORDER: Color = [229, 231, 235];
const INK: Color = [55, 65, 81];

function canvas(height: number): RgbImage {
  return { width: W, height, data: Buffer.alloc(W * height * 3, 255) };
}

function rect(img: RgbImage, x0: number, y0: number, x1: number, y1: number, c: Color) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const o = (y * img.width + x) * 3;
      img.data[o] = c[0];
      img.data[o + 1] = c[1];
      img.data[o + 2] = c[2];
    }
  }
}

/** Eksportdagi blok: chegara + ichki rang + "matn" qatorlari va summa */
function block(
  img: RgbImage,
  x: number,
  y: number,
  h: number,
  fill: Color,
  border: Color,
  opts: { amount?: boolean; button?: boolean } = {},
) {
  const x1 = W - 20;
  rect(img, x, y, x1, y + h - 1, border);
  rect(img, x + 3, y + 3, x1 - 3, y + h - 4, fill);
  const tx = x + 147;
  rect(img, tx, y + 50, tx + 260, y + 72, INK); // karta raqami
  rect(img, tx + 300, y + 50, tx + 450, y + 72, INK); // yorliq
  rect(img, tx, y + 95, tx + 180, y + 118, INK); // bank
  if (opts.amount) {
    rect(img, W - 300, y + 55, W - 292, y + 80, INK); // "1" — tor, lekin baland
    rect(img, W - 270, y + 55, W - 170, y + 80, INK); // "000 000"
    rect(img, W - 260, y + 95, W - 170, y + 112, INK); // UZS (Сум)
  }
  if (opts.button) rect(img, W - 110, y + 60, W - 104, y + 64, INK); // "´" tugma belgisi
}

describe('detectLayout', () => {
  const img = canvas(1300);
  block(img, 35, 30, 126, [249, 250, 251], [249, 250, 251]); // sarlavha (FIO)
  block(img, 40, 190, 150, [254, 242, 242], [254, 202, 202]); // jabrlanuvchi kartasi
  block(img, 136, 370, 230, [255, 255, 255], GRAY_BORDER, { amount: true, button: true });
  block(img, 232, 630, 190, [240, 253, 244], [187, 247, 208], { amount: true });
  block(img, 136, 850, 230, [255, 255, 255], GRAY_BORDER, { amount: true, button: true });
  const blocks = detectLayout([img]);

  it('finds blocks with their kind from colour', () => {
    expect(blocks.map((b) => b.kind)).toEqual(['header', 'root', 'node', 'leaf', 'node']);
  });

  it('derives depth from left indentation', () => {
    expect(blocks.map((b) => b.depth)).toEqual([-1, 0, 1, 2, 1]);
  });

  it('splits text rows and fields', () => {
    const node = blocks[2];
    expect(node.rows.length).toBe(2);
    expect(node.rows[0].fields.length).toBe(2);
  });

  it('keeps a narrow but tall "1" in the amount and drops the small button glyph', () => {
    const node = blocks[2];
    expect(node.amount?.x0).toBe(W - 300);
    expect(node.amount?.x1).toBe(W - 170);
    expect(node.currency).not.toBeNull();
  });
});

describe('icon classification', () => {
  it('matches each template to itself', () => {
    for (const kind of ICON_ORDER) {
      expect(classifyIcon(ICON_TEMPLATES[kind]).kind).toBe(kind);
    }
  });

  it('assigns icons in the export order even when a single match is ambiguous', () => {
    // 2-nomzod yakka holda "calendar"ga yaqinroq, lekin tartib bo'yicha telefondan keyin kalendar bo'lmaydi
    const d = (over: Partial<Record<string, number>>) => ICON_ORDER.map((k) => over[k] ?? 1.05);
    const kinds = assignIconsInOrder([
      d({ calendar: 0.01 }),
      d({ calendar: 0.6, phone: 0.7 }),
      d({ hash: 0.2 }),
      d({ wallet: 0.3 }),
    ]);
    expect(kinds).toEqual(['calendar', 'phone', 'hash', 'wallet']);
  });

  it('leaves a candidate without a type when nothing fits', () => {
    expect(assignIconsInOrder([ICON_ORDER.map(() => 5)])).toEqual([null]);
  });
});
