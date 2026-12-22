import type { RgbImage } from './pdf-image.util';

/**
 * PDF-daraxt (boshqa tizim sahifasining skrinshoti) bloklarini piksellar bo'yicha topish.
 * OCR'siz: bloklar chegarasi va rangi, chuqurlik (chapdan surilish), qatorlar, maydonlar,
 * maydon oldidagi ikonka turi. Barcha o'lchamlar asl eksport kengligiga (2104 px) nisbatan masshtablanadi.
 */

export type LayoutBlockKind = 'header' | 'root' | 'node' | 'leaf';
export type IconKind = 'calendar' | 'phone' | 'hash' | 'terminal' | 'eye' | 'wallet';

export interface LayoutField {
  /** Butun maydon (ikonka bilan) */
  x0: number;
  x1: number;
  /** Matn qismi (ikonkadan keyin) */
  textX0: number;
  icon: IconKind | null;
  iconDistance: number | null;
}

export interface LayoutRow {
  y0: number;
  y1: number;
  fields: LayoutField[];
}

export interface LayoutBlock {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: LayoutBlockKind;
  /** Bloklar chap chekkasi klasterlari tartibi: root = 0 */
  depth: number;
  rows: LayoutRow[];
  /** Summa (o'ng ustun, birinchi qator) */
  amount: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Valyuta yozuvi ("UZS (Сум)") */
  currency: { x0: number; y0: number; x1: number; y1: number } | null;
}

const BASE_WIDTH = 2104;

export function luminance(img: RgbImage, x: number, y: number): number {
  const o = (y * img.width + x) * 3;
  return (img.data[o] * 299 + img.data[o + 1] * 587 + img.data[o + 2] * 114) / 1000;
}

function rgb(img: RgbImage, x: number, y: number): [number, number, number] {
  const o = (y * img.width + x) * 3;
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
}

const isInk = (img: RgbImage, x: number, y: number) => luminance(img, x, y) < 200;
const isWhite = (c: [number, number, number]) => c[0] >= 250 && c[1] >= 250 && c[2] >= 250;
const sameColor = (a: [number, number, number], b: [number, number, number]) =>
  Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2 && Math.abs(a[2] - b[2]) <= 2;

interface Span {
  a: number;
  b: number;
}

/** Bir o'lchamli "bor/yo'q" massivdan uzluksiz bo'laklar; `gap` dan kichik bo'shliqlar birlashtiriladi */
function spans(mask: boolean[], gap: number, offset = 0): Span[] {
  const out: Span[] = [];
  let start = -1;
  let last = -1;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    if (start < 0) {
      start = i;
    } else if (i - last - 1 > gap) {
      out.push({ a: start + offset, b: last + offset });
      start = i;
    }
    last = i;
  }
  if (start >= 0) out.push({ a: start + offset, b: last + offset });
  return out;
}

function columnInk(img: RgbImage, x0: number, x1: number, y0: number, y1: number): boolean[] {
  const mask: boolean[] = [];
  for (let x = x0; x <= x1; x++) {
    let on = false;
    for (let y = y0; y <= y1 && !on; y++) on = isInk(img, x, y);
    mask.push(on);
  }
  return mask;
}

function rowInk(img: RgbImage, x0: number, x1: number, y0: number, y1: number): boolean[] {
  const mask: boolean[] = [];
  for (let y = y0; y <= y1; y++) {
    let on = false;
    for (let x = x0; x <= x1 && !on; x++) on = isInk(img, x, y);
    mask.push(on);
  }
  return mask;
}

// ── Ikonka imzosi ────────────────────────────────────────────────────────────
const GRID = 6;

/** Ikonka chegarasidagi 6×6 to'r bo'yicha "siyoh" ulushi + tomonlar nisbati */
export function iconSignature(
  img: RgbImage,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): number[] {
  const rows = rowInk(img, x0, x1, y0, y1);
  const ys = spans(rows, 2, y0);
  const top = ys.length ? ys[0].a : y0;
  const bottom = ys.length ? ys[ys.length - 1].b : y1;
  const w = x1 - x0 + 1;
  const h = bottom - top + 1;
  const sig: number[] = [];
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const xa = x0 + Math.floor((w * gx) / GRID);
      const xb = x0 + Math.floor((w * (gx + 1)) / GRID);
      const ya = top + Math.floor((h * gy) / GRID);
      const yb = top + Math.floor((h * (gy + 1)) / GRID);
      let n = 0;
      let t = 0;
      for (let y = ya; y < Math.max(yb, ya + 1); y++) {
        for (let x = xa; x < Math.max(xb, xa + 1); x++) {
          t++;
          if (isInk(img, x, y)) n++;
        }
      }
      sig.push(t ? n / t : 0);
    }
  }
  sig.push(w / Math.max(1, h));
  return sig;
}

/**
 * Ikonka namunalari — "moliyaviy oqim" eksportidagi lucide ikonkalar (kalendar, telefon, #, monitor,
 * ko'z, hamyon). Shaxsiy ma'lumot emas — faqat shakl.
 */
export const ICON_TEMPLATES: Record<IconKind, number[]> = {
  calendar: [
    0.22, 0.56, 0.5, 0.33, 0.78, 0.25, 0.75, 0.42, 0.38, 0.25, 0.58, 0.63, 0.83, 0.5, 0.5, 0.5, 0.5,
    0.75, 0.67, 0, 0, 0, 0, 0.5, 0.67, 0, 0, 0, 0, 0.5, 0.75, 0.5, 0.5, 0.5, 0.5, 0.69, 0.91,
  ],
  phone: [
    0.78, 0.75, 0.25, 0, 0, 0, 0.83, 0, 0.63, 0, 0, 0, 0.58, 0.44, 0.5, 0, 0, 0, 0.11, 0.67, 0.67,
    0.33, 0.58, 0.25, 0, 0.38, 0.69, 0.5, 0.19, 0.69, 0, 0, 0.19, 0.5, 0.63, 0.63, 1,
  ],
  hash: [
    0, 0.22, 0.67, 0.22, 0.67, 0, 0, 0.33, 0.44, 0.33, 0.44, 0, 0.5, 0.67, 0.67, 0.67, 0.67, 0.5,
    0.33, 0.78, 0.56, 0.78, 0.56, 0.33, 0.33, 0.78, 0.33, 0.78, 0.33, 0.33, 0, 0.67, 0, 0.67, 0, 0,
    0.9,
  ],
  terminal: [
    0.89, 0.67, 0.67, 0.67, 0.67, 0.75, 0.67, 0, 0, 0, 0, 0.5, 0.67, 0, 0, 0, 0, 0.5, 0.67, 0, 0, 0,
    0, 0.5, 0.89, 0.67, 0.67, 0.67, 0.67, 0.75, 0, 0.13, 0.63, 0.67, 0.25, 0, 1.1,
  ],
  eye: [
    0, 0.25, 1, 1, 0.5, 0, 0.22, 0.75, 0.33, 0.33, 0.58, 0.33, 0.78, 0.08, 0.67, 0.67, 0.17, 0.58,
    0.83, 0, 0.63, 0.5, 0.25, 0.63, 0.44, 0.33, 0.42, 0.56, 0.17, 0.58, 0, 0.5, 0.75, 0.67, 0.67,
    0.08, 1.38,
  ],
  wallet: [
    0.78, 0.83, 0.83, 0.67, 0.67, 0.75, 0.89, 0.83, 0.83, 0.67, 0.67, 0.83, 0.67, 0, 0, 0, 0, 0.5,
    0.67, 0, 0, 0, 0, 0.5, 0.67, 0, 0, 0, 0, 0.5, 0.78, 0.67, 0.67, 0.67, 0.67, 0.75, 1.22,
  ],
};

/** Eksportda ikonkalar doim shu tartibda keladi (ba'zilari tushib qolishi mumkin) */
export const ICON_ORDER: IconKind[] = ['calendar', 'phone', 'hash', 'terminal', 'eye', 'wallet'];

export function iconDistances(sig: number[]): number[] {
  return ICON_ORDER.map((kind) => {
    const tpl = ICON_TEMPLATES[kind];
    if (tpl.length !== sig.length) return Infinity;
    let d = 0;
    for (let i = 0; i < sig.length; i++) d += (sig[i] - tpl[i]) ** 2;
    return Math.sqrt(d);
  });
}

export function classifyIcon(sig: number[]): { kind: IconKind | null; distance: number } {
  const ds = iconDistances(sig);
  let best = 0;
  for (let i = 1; i < ds.length; i++) if (ds[i] < ds[best]) best = i;
  return { kind: ds[best] <= ICON_MAX_DISTANCE ? ICON_ORDER[best] : null, distance: ds[best] };
}

const ICON_MAX_DISTANCE = 1.1;

/**
 * Bitta blokdagi ikonka nomzodlariga tur berish: tartib qat'iy o'sib boradi (kalendar → … → hamyon),
 * umumiy masofa eng kichik bo'ladi. Nomzod "ikonka emas" deb ham qoldirilishi mumkin (jarima = chegara).
 */
export function assignIconsInOrder(candidates: number[][]): Array<IconKind | null> {
  const n = candidates.length;
  const K = ICON_ORDER.length;
  // dp[i][k] — birinchi i nomzod, oxirgi ishlatilgan tur indeksi < k
  const INF = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(K + 1).fill(INF));
  const choice: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(K + 1).fill(-1));
  for (let k = 0; k <= K; k++) dp[0][k] = 0;
  for (let i = 1; i <= n; i++) {
    for (let k = 0; k <= K; k++) {
      // i-nomzod ikonka emas
      let best = dp[i - 1][k] + ICON_MAX_DISTANCE;
      let pick = -1;
      // i-nomzod turi j (j < k), oldingilar < j
      for (let j = 0; j < k; j++) {
        const d = candidates[i - 1][j];
        if (d > ICON_MAX_DISTANCE) continue;
        const v = dp[i - 1][j] + d;
        if (v < best) {
          best = v;
          pick = j;
        }
      }
      dp[i][k] = best;
      choice[i][k] = pick;
    }
  }
  const out: Array<IconKind | null> = new Array<IconKind | null>(n).fill(null);
  let k = K;
  for (let i = n; i >= 1; i--) {
    const j = choice[i][k];
    if (j >= 0) {
      out[i - 1] = ICON_ORDER[j];
      k = j;
    }
  }
  return out;
}

// ── Bloklar ──────────────────────────────────────────────────────────────────
function classifyFill(c: [number, number, number]): LayoutBlockKind | null {
  if (c[0] > c[1] + 6 && c[0] > c[2] + 6) return 'root';
  if (c[1] > c[0] + 6 && c[1] > c[2] + 2) return 'leaf';
  if (c[0] >= 244 && c[0] < 252 && c[2] >= c[0] && c[2] - c[0] <= 4) return 'header';
  return null;
}

/** Bitta rasm (sahifa) dagi bloklarni topadi. `depth` hali klaster tartibi emas — chap chekka x */
function findBlocks(img: RgbImage, page: number): LayoutBlock[] {
  const s = img.width / BASE_WIDTH;
  const X = img.width - Math.round(44 * s);
  // Ustun bo'ylab: oq bo'lmagan bo'laklar — rangli blok ichi yoki oq blokning ramkasi
  const mask: boolean[] = [];
  for (let y = 0; y < img.height; y++) mask.push(!isWhite(rgb(img, X, y)));
  const segs = spans(mask, 0);
  const blocks: LayoutBlock[] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const thin = seg.b - seg.a <= Math.max(4, Math.round(5 * s));
    const top = seg.a;
    let bottom = seg.b;
    let kind: LayoutBlockKind | null;
    if (thin) {
      // Oq blok: yuqori va pastki ramka juftligi
      const next = segs[i + 1];
      if (!next || next.b - next.a > Math.max(4, Math.round(5 * s))) continue;
      bottom = next.b;
      kind = 'node';
      i++;
    } else {
      kind = classifyFill(rgb(img, X, (seg.a + seg.b) >> 1));
      if (!kind) continue;
    }
    if (bottom - top < 60 * s) continue;
    // Chap chekka: ramka ichidagi qatorda to'ldirish rangi tugagan joy
    const row = Math.min(bottom, top + Math.round(5 * s));
    const fill = rgb(img, X, row);
    let x = X;
    while (x > 0 && sameColor(rgb(img, x, row), fill)) x--;
    blocks.push({
      page,
      x,
      y: top,
      w: img.width - x - Math.round(20 * s),
      h: bottom - top + 1,
      kind,
      depth: 0,
      rows: [],
      amount: null,
      currency: null,
    });
  }
  return blocks;
}

function analyseBlock(img: RgbImage, b: LayoutBlock): void {
  const s = img.width / BASE_WIDTH;
  const inset = Math.round(6 * s);
  const y0 = b.y + inset;
  const y1 = b.y + b.h - 1 - inset;
  const textX0 = b.x + Math.round(125 * s);
  const amountX0 = img.width - Math.round(330 * s);
  const rightX1 = img.width - Math.round(24 * s);

  // Matn qatorlari (chap/o'rta qism)
  const rowSpans = spans(rowInk(img, textX0, amountX0 - 1, y0, y1), Math.round(2 * s), y0).filter(
    (r) => r.b - r.a >= 6 * s,
  );
  const candidates: Array<{ field: LayoutField; textStart: number; distances: number[] }> = [];
  for (const r of rowSpans) {
    const cols = columnInk(img, textX0, amountX0 - 1, r.a, r.b);
    const fieldSpans = spans(cols, Math.round(24 * s), textX0);
    const fields: LayoutField[] = [];
    for (const f of fieldSpans) {
      const sub = spans(columnInk(img, f.a, f.b, r.a, r.b), Math.round(6 * s), f.a);
      const field: LayoutField = { x0: f.a, x1: f.b, textX0: f.a, icon: null, iconDistance: null };
      const first = sub[0];
      const width = first ? first.b - first.a + 1 : 0;
      if (first && sub.length >= 2 && width >= 12 * s && width <= 27 * s) {
        candidates.push({
          field,
          textStart: sub[1].a,
          distances: iconDistances(iconSignature(img, first.a, first.b, r.a, r.b)),
        });
      }
      fields.push(field);
    }
    b.rows.push({ y0: r.a, y1: r.b, fields });
  }
  const kinds = assignIconsInOrder(candidates.map((c) => c.distances));
  candidates.forEach((c, i) => {
    const kind = kinds[i];
    if (!kind) return;
    c.field.icon = kind;
    c.field.iconDistance = c.distances[ICON_ORDER.indexOf(kind)];
    c.field.textX0 = c.textStart;
  });

  // Summa ustuni: kichik tugma belgisini (´) tashlab, birinchi qator — summa, ikkinchisi — valyuta
  const amountRows = spans(rowInk(img, amountX0, rightX1, y0, y1), Math.round(3 * s), y0)
    .map((r) => {
      // Tugma belgisi ("´") — past bo'yli mayda klaster; "1" raqami tor, lekin baland
      const cs = spans(
        columnInk(img, amountX0, rightX1, r.a, r.b),
        Math.round(14 * s),
        amountX0,
      ).filter((c) => {
        const ys = spans(rowInk(img, c.a, c.b, r.a, r.b), 1, r.a);
        const height = ys.length ? ys[ys.length - 1].b - ys[0].a + 1 : 0;
        return height >= 12 * s;
      });
      return cs.length ? { x0: cs[0].a, x1: cs[cs.length - 1].b, y0: r.a, y1: r.b } : null;
    })
    .filter(
      (r): r is { x0: number; x1: number; y0: number; y1: number } =>
        r !== null && r.y1 - r.y0 >= 8 * s,
    );
  if (amountRows.length) b.amount = amountRows[0];
  if (amountRows.length > 1) b.currency = amountRows[1];
}

/** Chap chekka x lar klasterlari → chuqurlik (root bloklari klasteri = 0) */
function assignDepths(blocks: LayoutBlock[], scale: number): void {
  const xs = [...new Set(blocks.filter((b) => b.kind !== 'header').map((b) => b.x))].sort(
    (a, b) => a - b,
  );
  const clusters: number[] = [];
  for (const x of xs) {
    if (!clusters.length || x - clusters[clusters.length - 1] > 20 * scale) clusters.push(x);
  }
  const rootX = blocks.find((b) => b.kind === 'root')?.x ?? clusters[0] ?? 0;
  const base = clusters.findIndex((c) => Math.abs(c - rootX) <= 20 * scale);
  for (const b of blocks) {
    if (b.kind === 'header') {
      b.depth = -1;
      continue;
    }
    let idx = 0;
    for (let i = 0; i < clusters.length; i++) if (b.x >= clusters[i] - 20 * scale) idx = i;
    b.depth = idx - Math.max(0, base);
  }
}

export function detectLayout(pages: RgbImage[]): LayoutBlock[] {
  const all: LayoutBlock[] = [];
  pages.forEach((img, p) => {
    const blocks = findBlocks(img, p);
    for (const b of blocks) analyseBlock(img, b);
    all.push(...blocks);
  });
  if (pages.length) assignDepths(all, pages[0].width / BASE_WIDTH);
  return all;
}
