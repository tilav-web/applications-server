import { createHash } from 'node:crypto';

import type {
  FlowCardNode,
  FlowCellRef,
  FlowDraft,
  FlowEdgeDraft,
  FlowIssue,
  FlowOwnerDraft,
  FlowPdfBlock,
  FlowSourceRef,
  FlowTargetKind,
} from '../../flow-import.types';
import { formatCard, mergeExactDuplicates } from '../excel-flow.parser';
import {
  classifyServiceTarget,
  cleanPersonName,
  digitsOnly,
  guessProvider,
  parseAmount,
} from '../flow-value.util';
import type { OcrLang, OcrReader, OcrResult } from './flow-ocr.service';
import { detectLayout, type LayoutBlock, type LayoutField } from './pdf-flow-layout';
import { cropToPpm, extractPdfImages, PdfImageError, type RgbImage } from './pdf-image.util';

export { PdfImageError };

/** OCR ishonchi shundan past bo'lsa — hodimga "rasm bilan solishtiring" ogohlantirishi */
export const OCR_CONFIDENCE_WARN = 75;

const DIGITS = '0123456789 ';

interface ReadValue {
  text: string;
  confidence: number;
  rect: [number, number, number, number, number];
}

let issueSeq = 0;
function issue(partial: Omit<FlowIssue, 'id'>): FlowIssue {
  issueSeq += 1;
  return { id: `pdf${issueSeq}`, ...partial };
}

function cleanText(t: string): string {
  return t
    .replace(/[|]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** OCR'da tez-tez adashadigan belgilar raqam maydonida tuzatiladi */
function fixDigits(t: string): string {
  return t.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/[Ss]/g, '5').replace(/[B]/g, '8');
}

/**
 * Bir kesmaning ingliz va rus o'qishidan birini tanlash: har model "o'z" yozuvida ishonchi yuqori
 * (kirill matnda eng ≈ 20–60%, lotin matnda rus ≈ 0–55%). Teng bo'lsa — lotin (Payme ≠ Рауте).
 */
export function pickByConfidence(eng: OcrResult, rus: OcrResult): OcrResult {
  return rus.confidence > eng.confidence + 2 ? rus : eng;
}

/** O'zbekiston raqami: 998 + 9 raqam; boshqasi (masalan "00") — saqlanmaydi */
export function normalizePdfPhone(raw: string): string | null {
  let p = digitsOnly(raw);
  if (p.length === 9) p = `998${p}`;
  return /^998\d{9}$/.test(p) ? p : null;
}

/** `10/11/2026, 13:59` → ISO (+05:00, daqiqa aniqligi) */
export function parsePdfDate(raw: string): string | null {
  const m = /(\d{1,2})[./](\d{1,2})[./](\d{4})\D{0,4}(\d{1,2})[:.](\d{2})/.exec(raw);
  if (!m) return null;
  const [d, mo, y, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:00+05:00`;
}

/** Operatsiya turi yorlig'i ("P2P операция", "Снятия с банкомата", "Оплата") */
export function classifyBadge(raw: string): 'P2P' | 'CASH' | 'PAYMENT' | null {
  const t = raw.toLowerCase();
  if (/банкомат|налич|cash|atm|снят/.test(t)) return 'CASH';
  if (/[pр]\s*2\s*[pр]/.test(t)) return 'P2P';
  if (/оплат|покуп|плат[её]ж|payment|xarid|to.?lov/.test(t)) return 'PAYMENT';
  return null;
}

/** Valyuta yozuvi; noaniq bo'lsa — so'm (eksport asosan "UZS (Сум)") */
export function parseCurrency(raw: string): string {
  const t = raw.toUpperCase();
  if (/UZS|СУМ|CYM|SUM|SO.?M/.test(t)) return 'UZS';
  if (/USD|ДОЛЛ/.test(t)) return 'USD';
  if (/RUB|РУБ/.test(t)) return 'RUB';
  if (/EUR|ЕВРО/.test(t)) return 'EUR';
  return 'UZS';
}

/** Bir blokdan OCR bilan o'qilgan qiymatlar (yig'ish bosqichi shu bilan ishlaydi) */
export interface BlockData {
  block: Pick<LayoutBlock, 'page' | 'x' | 'y' | 'w' | 'h' | 'kind' | 'depth'>;
  index: number;
  card: string | null;
  cardRaw: string | null;
  title: string | null;
  badge: string | null;
  bank: string | null;
  at: string | null;
  atRaw: string | null;
  phone: string | null;
  pinfl: string | null;
  terminal: string | null;
  description: string | null;
  app: string | null;
  amount: number | null;
  amountRaw: string | null;
  currency: string;
  personName: string | null;
  cells: FlowCellRef[];
}

/**
 * PDF (boshqa tizimdan eksport qilingan pul oqimi daraxti) → oraliq format.
 * Har blok — bitta o'tkazma: ota blok kartasidan shu blok kartasiga (yoki bankomat/xizmatga).
 * `#` belgisi — karta egasining JSHSHIR'i, telefon — karta egasining raqami.
 */
export async function parsePdfFlow(
  buffer: Buffer,
  fileName: string,
  ocr: OcrReader,
): Promise<{ draft: FlowDraft; pages: RgbImage[] }> {
  issueSeq = 0;
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const pages = extractPdfImages(buffer);
  const issues: FlowIssue[] = [];
  const draft: FlowDraft = {
    source: { kind: 'pdf', fileName, sha256, size: buffer.length },
    roots: [],
    nodes: [],
    edges: [],
    owners: [],
    registry: [],
    issues,
    sheets: [],
    pdf: {
      pages: pages.map((p, i) => ({ index: i, width: p.width, height: p.height })),
      blocks: [],
    },
  };
  if (!pages.length) {
    issues.push(
      issue({
        severity: 'error',
        code: 'NO_PDF_BLOCKS',
        message:
          "PDF ichida rasm topilmadi. Bu import boshqa tizimdan olingan pul oqimi daraxti (rasm ko'rinishidagi PDF) uchun mo'ljallangan.",
      }),
    );
    return { draft, pages };
  }

  const layout = detectLayout(pages);
  const transferBlocks = layout.filter((b) => b.kind !== 'header');
  if (!layout.some((b) => b.kind === 'root') || transferBlocks.length < 2) {
    issues.push(
      issue({
        severity: 'error',
        code: 'NO_PDF_BLOCKS',
        message:
          "PDF da pul oqimi daraxti topilmadi (qizil jabrlanuvchi kartasi bloki va undan keyingi o'tkazma bloklari kutilgan).",
      }),
    );
  }

  const read = async (
    block: LayoutBlock,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    lang: OcrLang | 'both',
    opts: { whitelist?: string; mode?: 'line' | 'block' } = {},
  ): Promise<ReadValue> => {
    const img = pages[block.page];
    const ppm = cropToPpm(img, x0 - 2, y0 - 3, x1 + 3, y1 + 3, { pad: 14, scale: 2 });
    let res: OcrResult;
    if (lang === 'both') {
      const [a, b] = await Promise.all([ocr.read(ppm, 'eng', opts), ocr.read(ppm, 'rus', opts)]);
      res = pickByConfidence(a, b);
    } else {
      res = await ocr.read(ppm, lang, opts);
    }
    return {
      text: cleanText(res.text),
      confidence: Math.round(res.confidence),
      rect: [block.page, x0, y0, x1 - x0 + 1, y1 - y0 + 1],
    };
  };

  const blocksData: BlockData[] = [];
  for (const [i, block] of layout.entries()) {
    const index = i + 1;
    const d: BlockData = {
      block,
      index,
      card: null,
      cardRaw: null,
      title: null,
      badge: null,
      bank: null,
      at: null,
      atRaw: null,
      phone: null,
      pinfl: null,
      terminal: null,
      description: null,
      app: null,
      amount: null,
      amountRaw: null,
      currency: 'UZS',
      personName: null,
      cells: [],
    };
    const cell = (field: FlowCellRef['field'], v: ReadValue) =>
      d.cells.push({
        field,
        cell: `#${index}`,
        raw: v.text,
        rect: v.rect,
        confidence: v.confidence,
      });

    if (block.kind === 'header') {
      const first = block.rows[0];
      const last = block.rows[block.rows.length - 1];
      if (first) {
        const x1 = Math.max(...block.rows.flatMap((r) => r.fields.map((f) => f.x1)));
        const v = await read(block, first.fields[0]?.x0 ?? block.x, first.y0, x1, last.y1, 'rus', {
          mode: 'block',
        });
        const phoneM = /\+?\s*9\s*9\s*8[\d\s-]{9,14}/.exec(v.text);
        d.phone = phoneM ? normalizePdfPhone(phoneM[0]) : null;
        const name = v.text
          .replace(phoneM?.[0] ?? '', ' ')
          .split('\n')[0]
          .replace(/[^A-Za-zА-Яа-яЁёЎўҚқҒғҲҳʻʼ'`\- ]/g, ' ');
        d.personName = cleanPersonName(name);
        cell('note', v);
      }
      blocksData.push(d);
      continue;
    }

    // 1-qator: karta raqami (yoki "Нету карты …") + operatsiya turi yorlig'i
    const titleRow = block.rows[0];
    const titleField: LayoutField | undefined = titleRow?.fields[0];
    if (titleRow && titleField) {
      const digits = await read(
        block,
        titleField.x0,
        titleRow.y0,
        titleField.x1,
        titleRow.y1,
        'eng',
        {
          whitelist: DIGITS,
        },
      );
      const num = digitsOnly(fixDigits(digits.text));
      if (num.length >= 15 && num.length <= 17) {
        d.card = num;
        d.cardRaw = digits.text;
        cell('target', digits);
      } else {
        const t = await read(block, titleField.x0, titleRow.y0, titleField.x1, titleRow.y1, 'both');
        d.title = t.text || null;
        cell('target', t);
      }
      const badgeField = titleRow.fields[1];
      if (badgeField) {
        const b = await read(block, badgeField.x0, titleRow.y0, badgeField.x1, titleRow.y1, 'both');
        d.badge = b.text || null;
      }
    }

    let rowIdx = 1;
    // 2-qator: bank (faqat karta bloklarida; ikonkasiz)
    const bankRow = block.rows[1];
    if (d.card && bankRow && bankRow.fields.every((f) => !f.icon)) {
      const f0 = bankRow.fields[0];
      const f1 = bankRow.fields[bankRow.fields.length - 1];
      const b = await read(block, f0.x0, bankRow.y0, f1.x1, bankRow.y1, 'both');
      d.bank = b.text.replace(/[^A-Za-zА-Яа-яЁёЎўҚқҒғҲҳʻʼ'`\-. ]/g, '').trim() || null;
      d.cells.push({
        field: 'note',
        cell: `#${index}`,
        raw: b.text,
        rect: b.rect,
        confidence: b.confidence,
      });
      rowIdx = 2;
    }

    // Meta qatorlar: ikonka turi bo'yicha maydonlar
    let lastKind: LayoutField['icon'] = null;
    for (const row of block.rows.slice(rowIdx)) {
      for (const f of row.fields) {
        const kind: LayoutField['icon'] = f.icon ?? lastKind;
        if (!kind) continue;
        const x0 = f.icon ? f.textX0 : f.x0;
        switch (kind) {
          case 'calendar': {
            const v = await read(block, x0, row.y0, f.x1, row.y1, 'eng', {
              whitelist: '0123456789/:,. ',
            });
            d.atRaw = v.text;
            d.at = parsePdfDate(v.text);
            cell('at', v);
            break;
          }
          case 'phone': {
            const v = await read(block, x0, row.y0, f.x1, row.y1, 'eng', {
              whitelist: '+0123456789',
            });
            d.phone = normalizePdfPhone(fixDigits(v.text));
            cell('note', v);
            break;
          }
          case 'hash': {
            const v = await read(block, x0, row.y0, f.x1, row.y1, 'eng', {
              whitelist: '0123456789',
            });
            d.pinfl = digitsOnly(fixDigits(v.text)) || null;
            cell('note', v);
            break;
          }
          case 'terminal': {
            const v = await read(block, x0, row.y0, f.x1, row.y1, 'eng');
            d.terminal = v.text.toUpperCase().replace(/[^0-9A-Z]/g, '') || null;
            cell('terminal', v);
            break;
          }
          case 'eye': {
            const v = await read(block, x0, row.y0, f.x1, row.y1, 'both');
            d.description =
              d.description && !f.icon ? `${d.description} ${v.text}` : v.text || null;
            cell('description', v);
            break;
          }
          case 'wallet': {
            const v = await read(block, x0, row.y0, f.x1, row.y1, 'both');
            d.app = d.app && !f.icon ? `${d.app} ${v.text}` : v.text || null;
            cell('provider', v);
            break;
          }
        }
        lastKind = kind;
      }
    }

    // Summa (o'ng ustun)
    if (block.amount) {
      const a = block.amount;
      const v = await read(block, a.x0, a.y0, a.x1, a.y1, 'eng', { whitelist: '0123456789 ,.' });
      d.amountRaw = v.text;
      d.amount = parseAmount(fixDigits(v.text));
      cell('amount', v);
      if (block.currency) {
        const c = block.currency;
        const cv = await read(block, c.x0, c.y0, c.x1, c.y1, 'both');
        d.currency = parseCurrency(cv.text);
      }
    }
    blocksData.push(d);
  }

  assemblePdfDraft(draft, blocksData);
  return { draft, pages };
}

/**
 * O'qilgan bloklardan daraxtni tiklash: har blok — ota blok kartasidan shu blokka o'tkazma.
 * Root (qizil) blok — jabrlanuvchi kartasi; sarlavha (FIO, telefon) shu kartaning egasi.
 */
export function assemblePdfDraft(draft: FlowDraft, blocksData: BlockData[]): void {
  const issues = draft.issues;
  // ── Daraxt → o'tkazmalar ────────────────────────────────────────────────────
  const edges: FlowEdgeDraft[] = [];
  const nodes = new Map<string, FlowCardNode>();
  const ownerMap = new Map<string, FlowOwnerDraft>();
  const stack: Array<{ data: BlockData; edgeId: string | null }> = [];
  let pendingHeader: BlockData | null = null;

  const addOwner = (card: string, data: Partial<FlowOwnerDraft>, ref: FlowSourceRef) => {
    let o = ownerMap.get(card);
    if (!o) {
      o = { card, fullName: null, pinfl: null, phone: null, bank: null, sources: [] };
      ownerMap.set(card, o);
    }
    if (data.pinfl && o.pinfl && o.pinfl !== data.pinfl) {
      issues.push(
        issue({
          severity: 'warning',
          code: 'OWNER_CONFLICT_IN_FILE',
          card,
          cell: ref.cells[0]?.cell,
          message: `PDF ning o'zida ${formatCard(card)} karta egasi JSHSHIR'i har xil: ${o.pinfl} ≠ ${data.pinfl}`,
        }),
      );
    }
    o.fullName ??= data.fullName ?? null;
    o.pinfl ??= data.pinfl ?? null;
    o.phone ??= data.phone ?? null;
    o.bank ??= data.bank ?? null;
    o.sources.push(ref);
  };

  for (const d of blocksData) {
    const b = d.block;
    const pdfBlock: FlowPdfBlock = {
      index: d.index,
      page: b.page,
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      kind: b.kind === 'header' ? 'header' : b.kind === 'root' ? 'root' : 'transfer',
      depth: b.depth,
      edgeId: null,
      card: d.card,
    };
    draft.pdf!.blocks.push(pdfBlock);
    const ref: FlowSourceRef = { sheet: 'PDF', row: d.index, cells: d.cells };

    for (const c of d.cells) {
      if (c.confidence !== undefined && c.confidence < OCR_CONFIDENCE_WARN && c.raw) {
        issues.push(
          issue({
            severity: 'warning',
            code: 'OCR_LOW_CONFIDENCE',
            edgeId: b.kind === 'root' || b.kind === 'header' ? undefined : `b${d.index}`,
            card: d.card ?? undefined,
            cell: `#${d.index}`,
            message: `${d.index}-blok: “${c.raw}” aniq o'qilmadi (ishonch ${c.confidence}%) — rasm bilan solishtiring`,
          }),
        );
      }
    }

    if (b.kind === 'header') {
      pendingHeader = d;
      continue;
    }

    if (d.card) {
      const node = nodes.get(d.card);
      if (!node)
        nodes.set(d.card, { card: d.card, bank: d.bank, isRoot: b.kind === 'root', note: null });
      else node.bank ??= d.bank;
      if (d.phone || d.pinfl || d.bank) {
        addOwner(d.card, { phone: d.phone, pinfl: d.pinfl, bank: d.bank }, ref);
      }
    }

    if (b.kind === 'root') {
      stack.length = 0;
      stack[0] = { data: d, edgeId: null };
      if (d.card) {
        draft.roots.push(d.card);
        if (pendingHeader && (pendingHeader.personName || pendingHeader.phone)) {
          addOwner(
            d.card,
            { fullName: pendingHeader.personName, phone: pendingHeader.phone },
            { sheet: 'PDF', row: pendingHeader.index, cells: pendingHeader.cells },
          );
        }
      } else {
        issues.push(
          issue({
            severity: 'error',
            code: 'PDF_BLOCK_UNREAD',
            cell: `#${d.index}`,
            message: `${d.index}-blok: jabrlanuvchi kartasi raqami o'qilmadi`,
          }),
        );
      }
      pendingHeader = null;
      continue;
    }

    const depth = Math.max(1, b.depth);
    const parent = stack[depth - 1];
    stack[depth] = { data: d, edgeId: `b${d.index}` };
    stack.length = depth + 1;
    if (!parent) {
      issues.push(
        issue({
          severity: 'error',
          code: 'PDF_BLOCK_UNREAD',
          cell: `#${d.index}`,
          message: `${d.index}-blok: ota blok (qaysi kartadan kelgani) aniqlanmadi`,
        }),
      );
    }

    const badge = d.badge ? classifyBadge(d.badge) : null;
    let targetKind: FlowTargetKind;
    let targetLabel: string | null = null;
    if (d.card) {
      targetKind = 'CARD';
    } else if (badge === 'CASH') {
      targetKind = 'CASH';
      targetLabel = d.description ? `Bankomat: ${d.description}` : 'Bankomatdan naqd yechish';
    } else {
      const service = classifyServiceTarget(d.description ?? d.title);
      targetKind =
        service === 'CRYPTO' ? 'CRYPTO' : badge === 'PAYMENT' || service ? 'PLATFORM' : 'OTHER';
      targetLabel = d.description ?? d.title;
    }
    const provider = d.app ?? guessProvider(d.description);
    const edge: FlowEdgeDraft = {
      id: `b${d.index}`,
      depth: depth - 1,
      parentId: parent?.edgeId ?? null,
      fromCard: parent?.data.card ?? null,
      fromCardRaw: parent?.data.cardRaw ?? null,
      targetKind,
      toCard: d.card,
      targetLabel,
      targetRaw: d.cardRaw ?? d.title,
      amount: d.amount,
      amountRaw: d.amountRaw,
      currency: d.currency,
      at: d.at,
      atRaw: d.atRaw,
      atPrecision: d.at ? 'minute' : null,
      terminal: d.terminal,
      merchantId: null,
      description: d.description,
      provider,
      providerGuessed: !d.app && !!provider,
      note: d.badge,
      occurrences: 1,
      duplicateRows: [],
      sourceRef: ref,
    };
    pdfBlock.edgeId = edge.id;
    edges.push(edge);
  }

  draft.edges = mergeExactDuplicates(edges, issues);
  draft.nodes = [...nodes.values()];
  draft.owners = [...ownerMap.values()];
}
