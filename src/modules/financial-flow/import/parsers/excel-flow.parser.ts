import { createHash } from 'node:crypto';

import * as ExcelJS from 'exceljs';

import type {
  FlowCardNode,
  FlowCellRef,
  FlowDraft,
  FlowEdgeDraft,
  FlowIssue,
  FlowOwnerDraft,
  FlowRegistryRow,
  FlowSheetSnapshot,
  FlowSourceRef,
  FlowTargetKind,
} from '../flow-import.types';
import {
  cellAddress,
  classifyServiceTarget,
  classifyTerminalMarker,
  classifyValue,
  cleanPersonName,
  cleanPhone,
  cleanPinfl,
  cleanRaw,
  digitsOnly,
  excelDateToIso,
  guessProvider,
  isCardLike,
  parseAmount,
  parseDateTime,
  type ParsedDateTime,
} from './flow-value.util';

/**
 * Qo'lda tuzilgan "pul zanjiri" Excel faylini o'qiydi.
 *
 * Format (crime-transactions-*.xlsx):
 *  - sarlavha qatorida `Karta 1 | Summa | Vaqt | Terminal ID | MerchandID | Ilova`, keyin `Karta 2 …`;
 *  - N-guruhning summa/vaqt/terminal/merchant/tavsifi = Karta N dan keyingi ustundagi qiymatga chiqim
 *    (keyingi karta, "↑Выдача наличных" — bankomat, "Tulov"/"Cross pay" — to'lov, yoki izoh);
 *  - ota karta birlashtirilgan (merged) katak orqali pastki qatorlarga yoyiladi;
 *  - guruh ichida ustunlar siljigan bo'lishi mumkin — kataklar turiga qarab tanlanadi;
 *  - zanjir jadvalidan keyin (≥2 bo'sh qator) reyestr va karta egalari ro'yxati bo'lishi mumkin;
 *  - "Anketa" varag'i: Карта | Тури | Банк | ПИНФЛ | Ф.И.О | Телефон.
 */

const GROUP_WIDTH = 6;
const MAX_SNAPSHOT_ROWS = 400;
const MAX_SNAPSHOT_COLS = 80;

type CellInfo = {
  text: string;
  numeric: boolean;
  date: ParsedDateTime | null;
  merged: boolean;
};

interface SheetGrid {
  name: string;
  rowCount: number;
  colCount: number;
  get(row: number, col: number): CellInfo;
  merges: string[];
}

function cellValueToText(v: ExcelJS.CellValue): {
  text: string;
  numeric: boolean;
  date: Date | null;
} {
  if (v === null || v === undefined) return { text: '', numeric: false, date: null };
  if (v instanceof Date) return { text: '', numeric: false, date: v };
  if (typeof v === 'number') return { text: String(v), numeric: true, date: null };
  if (typeof v === 'string') return { text: v, numeric: false, date: null };
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', numeric: false, date: null };
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if (Array.isArray(o.richText)) {
      return {
        text: (o.richText as Array<{ text?: string }>).map((r) => r.text ?? '').join(''),
        numeric: false,
        date: null,
      };
    }
    if ('result' in o) return cellValueToText(o.result as ExcelJS.CellValue);
    if (typeof o.text === 'string') return { text: o.text, numeric: false, date: null };
  }
  return { text: '', numeric: false, date: null };
}

function buildGrid(ws: ExcelJS.Worksheet): SheetGrid {
  const cache = new Map<string, CellInfo>();
  const rowCount = ws.actualRowCount ? ws.rowCount : 0;
  const colCount = ws.columnCount;
  const merges: string[] = Array.isArray((ws.model as { merges?: string[] }).merges)
    ? ((ws.model as { merges?: string[] }).merges as string[])
    : [];
  return {
    name: ws.name,
    rowCount,
    colCount,
    merges,
    get(row: number, col: number): CellInfo {
      const key = `${row}:${col}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const cell = ws.getCell(row, col);
      const merged = Boolean(cell.isMerged && cell.master && cell.master.address !== cell.address);
      const source = merged ? cell.master : cell;
      const { text, numeric, date } = cellValueToText(source.value);
      const info: CellInfo = {
        text: text.replace(/[\u00A0\u202F]/g, ' ').trim(),
        numeric,
        date: date ? excelDateToIso(date) : null,
        merged,
      };
      cache.set(key, info);
      return info;
    },
  };
}

function rowIsEmpty(grid: SheetGrid, row: number): boolean {
  for (let c = 1; c <= grid.colCount; c++) {
    if (grid.get(row, c).text || grid.get(row, c).date) return false;
  }
  return true;
}

function displayText(info: CellInfo): string {
  if (info.date) return info.date.iso.replace('T', ' ').replace(/\+05:00$/, '');
  return info.text;
}

function snapshot(grid: SheetGrid, chainRows: [number, number] | null): FlowSheetSnapshot {
  const cells: Array<[number, number, string]> = [];
  const maxRow = Math.min(grid.rowCount, MAX_SNAPSHOT_ROWS);
  const maxCol = Math.min(grid.colCount, MAX_SNAPSHOT_COLS);
  for (let r = 1; r <= maxRow; r++) {
    for (let c = 1; c <= maxCol; c++) {
      const info = grid.get(r, c);
      if (info.merged) continue; // UI merge'ni o'zi chizadi
      const t = displayText(info);
      if (t) cells.push([r, c, t.slice(0, 120)]);
    }
  }
  return {
    name: grid.name,
    rowCount: maxRow,
    colCount: maxCol,
    cells,
    merges: grid.merges,
    chainRows,
  };
}

/** `Karta 1`, `Karta 2` … sarlavha qatori va guruh boshlanish ustunlari */
function findChainHeader(grid: SheetGrid): { row: number; groupCols: number[] } | null {
  const maxScan = Math.min(grid.rowCount, 15);
  for (let r = 1; r <= maxScan; r++) {
    const cols: Array<{ n: number; col: number }> = [];
    for (let c = 1; c <= grid.colCount; c++) {
      const m = /^(?:karta|карта|card)\s*(\d{1,2})$/i.exec(grid.get(r, c).text);
      if (m) cols.push({ n: Number(m[1]), col: c });
    }
    if (cols.length >= 2) {
      cols.sort((a, b) => a.n - b.n);
      return { row: r, groupCols: cols.map((x) => x.col) };
    }
  }
  return null;
}

function findAnketaSheet(
  wb: ExcelJS.Workbook,
): { ws: ExcelJS.Worksheet; header: Map<string, number>; headerRow: number } | null {
  for (const ws of wb.worksheets) {
    const grid = buildGrid(ws);
    for (let r = 1; r <= Math.min(grid.rowCount, 5); r++) {
      const header = new Map<string, number>();
      for (let c = 1; c <= grid.colCount; c++) {
        const t = grid.get(r, c).text.toLowerCase();
        if (/^(карта|karta|card)$/.test(t)) header.set('card', c);
        else if (/(пинфл|pinfl|jshshir)/.test(t)) header.set('pinfl', c);
        else if (/(ф\.?и\.?о|fio|f\.i\.o|ism)/.test(t)) header.set('name', c);
        else if (/(телефон|telefon|phone)/.test(t)) header.set('phone', c);
        else if (/^(банк|bank)$/.test(t)) header.set('bank', c);
      }
      if (header.has('card') && (header.has('pinfl') || header.has('name'))) {
        return { ws, header, headerRow: r };
      }
    }
  }
  return null;
}

let issueSeq = 0;
function issue(partial: Omit<FlowIssue, 'id'>): FlowIssue {
  issueSeq += 1;
  return { id: `p${issueSeq}`, ...partial };
}

interface GroupFields {
  amount: { value: number | null; raw: string; cell: string } | null;
  at: { value: ParsedDateTime; raw: string; cell: string } | null;
  codes: Array<{ raw: string; cell: string; col: number }>;
  texts: Array<{ raw: string; cell: string; col: number }>;
  shifted: boolean;
  hasAny: boolean;
}

/** Guruhning 5 ta maydon ustunini turiga qarab o'qish (siljigan ustunlarga chidamli) */
function readGroupFields(grid: SheetGrid, row: number, cardCol: number): GroupFields {
  const res: GroupFields = {
    amount: null,
    at: null,
    codes: [],
    texts: [],
    shifted: false,
    hasAny: false,
  };
  const expected: Record<string, number> = {
    amount: cardCol + 1,
    at: cardCol + 2,
  };
  for (let c = cardCol + 1; c <= cardCol + GROUP_WIDTH - 1; c++) {
    const info = grid.get(row, c);
    if (info.merged) continue; // birlashtirilgan maydon qiymatlari qatorga tegishli emas
    const addr = cellAddress(row, c);
    if (info.date) {
      res.hasAny = true;
      if (!res.at) {
        res.at = { value: info.date, raw: displayText(info), cell: addr };
        if (c !== expected.at) res.shifted = true;
      }
      continue;
    }
    const raw = info.text;
    if (!raw) continue;
    res.hasAny = true;
    const kind = classifyValue(raw, { numeric: info.numeric });
    if (kind === 'amount' && !res.amount) {
      res.amount = { value: parseAmount(raw), raw, cell: addr };
      if (c !== expected.amount) res.shifted = true;
    } else if (kind === 'datetime' && !res.at) {
      const dt = parseDateTime(raw);
      if (dt) res.at = { value: dt, raw, cell: addr };
      if (c !== expected.at) res.shifted = true;
    } else if (kind === 'code') {
      res.codes.push({ raw: cleanRaw(raw), cell: addr, col: c });
    } else {
      res.texts.push({ raw: cleanRaw(raw), cell: addr, col: c });
    }
  }
  if (res.amount && res.at) {
    // summa va vaqt bor, lekin kodlar o'z joyida emas
    for (const code of res.codes) {
      if (code.col < cardCol + 3) res.shifted = true;
    }
  } else if (!res.amount && res.at) {
    res.shifted = true;
  }
  return res;
}

export async function parseExcelFlow(buffer: Buffer, fileName: string): Promise<FlowDraft> {
  issueSeq = 0;
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);

  const issues: FlowIssue[] = [];
  const edges: FlowEdgeDraft[] = [];
  const registry: FlowRegistryRow[] = [];
  const ownerMap = new Map<string, FlowOwnerDraft>();
  const nodeMap = new Map<string, FlowCardNode>();
  const sheets: FlowSheetSnapshot[] = [];

  const ensureNode = (card: string, isRoot = false): FlowCardNode => {
    let n = nodeMap.get(card);
    if (!n) {
      n = { card, bank: null, isRoot, note: null };
      nodeMap.set(card, n);
    } else if (isRoot) {
      n.isRoot = true;
    }
    return n;
  };

  const addOwner = (
    card: string,
    data: {
      fullName?: string | null;
      pinfl?: string | null;
      phone?: string | null;
      bank?: string | null;
    },
    ref: FlowSourceRef,
  ) => {
    let o = ownerMap.get(card);
    if (!o) {
      o = { card, fullName: null, pinfl: null, phone: null, bank: null, sources: [] };
      ownerMap.set(card, o);
    }
    const conflicts: string[] = [];
    const merge = (
      key: 'fullName' | 'pinfl' | 'phone' | 'bank',
      value: string | null | undefined,
    ) => {
      if (!value) return;
      const cur = o[key];
      if (!cur) {
        o[key] = value;
      } else if (key === 'pinfl' && cur !== value) {
        conflicts.push(`JSHSHIR: ${cur} ≠ ${value}`);
      }
    };
    merge('fullName', data.fullName);
    merge('pinfl', data.pinfl);
    merge('phone', data.phone);
    merge('bank', data.bank);
    o.sources.push(ref);
    if (conflicts.length) {
      issues.push(
        issue({
          severity: 'warning',
          code: 'OWNER_CONFLICT_IN_FILE',
          card,
          cell: ref.cells[0]?.cell,
          message: `Faylning o'zida ${formatCard(card)} karta egasi bo'yicha qarama-qarshi ma'lumot: ${conflicts.join('; ')}`,
        }),
      );
    }
  };

  // ── 1. Zanjir varag'i ───────────────────────────────────────────────────────
  let chainFound = false;
  for (const ws of wb.worksheets) {
    const grid = buildGrid(ws);
    const header = findChainHeader(grid);
    if (!header) continue;
    chainFound = true;

    const groupCols = header.groupCols;
    const firstDataRow = header.row + 1;

    // Zanjir jadvali oxiri: ma'lumot boshlangandan keyin ≥2 ketma-ket bo'sh qator
    let lastChainRow = firstDataRow - 1;
    let emptyRun = 0;
    let started = false;
    for (let r = firstDataRow; r <= grid.rowCount; r++) {
      if (rowIsEmpty(grid, r)) {
        emptyRun += 1;
        if (started && emptyRun >= 2) break;
        continue;
      }
      // Reyestr belgisi: A ustunida tartib raqami + B da karta + C da sana
      if (started && /^\d{1,4}$/.test(grid.get(r, 1).text) && isCardLike(grid.get(r, 2).text))
        break;
      emptyRun = 0;
      started = true;
      lastChainRow = r;
    }

    // Har guruh uchun joriy karta va unga kelgan oxirgi o'tkazma
    const currentCard: Array<{ card: string; raw: string; cell: string; merged: boolean } | null> =
      groupCols.map(() => null);
    const incomingEdge: Array<FlowEdgeDraft | null> = groupCols.map(() => null);

    for (let r = firstDataRow; r <= lastChainRow; r++) {
      if (rowIsEmpty(grid, r)) continue;

      for (let g = 0; g < groupCols.length; g++) {
        const cardCol = groupCols[g];
        const cardInfo = grid.get(r, cardCol);
        const fields = readGroupFields(grid, r, cardCol);

        // Karta ustunidagi qiymat (to'g'ridan-to'g'ri yoki merged)
        if (cardInfo.text && isCardLike(cardInfo.text)) {
          const card = digitsOnly(cardInfo.text);
          const prev = currentCard[g];
          if (!prev || prev.card !== card) {
            // Yangi karta — undan chuqurroq guruhlar holati yangilanadi
            for (let k = g + 1; k < groupCols.length; k++) {
              currentCard[k] = null;
              incomingEdge[k] = null;
            }
            if (prev && prev.card !== card && g > 0 && incomingEdge[g]?.toCard !== card) {
              incomingEdge[g] = null;
            }
          }
          currentCard[g] = {
            card,
            raw: cardInfo.text,
            cell: cellAddress(r, cardCol),
            merged: cardInfo.merged,
          };
          ensureNode(card, g === 0);
        } else if (cardInfo.text && !cardInfo.merged && !fields.hasAny) {
          // Karta o'rnida matn: izoh (masalan, "Майдалаб ишлатиб юборган") — oldingi edge da qayta ishlanadi
          continue;
        }

        if (!fields.hasAny) continue;

        // Faqat matn (summa va vaqt yo'q) — kartaga izoh
        if (!fields.amount && !fields.at && fields.codes.length === 0) {
          const cur = currentCard[g];
          const noteText = fields.texts.map((t) => t.raw).join(' ');
          if (cur && noteText) {
            const node = ensureNode(cur.card);
            node.note = node.note ? `${node.note}; ${noteText}` : noteText;
          }
          continue;
        }

        const from = currentCard[g];
        const cells: FlowCellRef[] = [];
        if (from)
          cells.push({
            field: 'card_from',
            cell: from.cell,
            raw: from.raw,
            merged: from.cell !== cellAddress(r, cardCol) || from.merged,
          });

        // Qabul qiluvchi: keyingi guruhning karta ustuni
        const targetCol = cardCol + GROUP_WIDTH;
        const targetInfo = grid.get(r, targetCol);
        let targetKind: FlowTargetKind = 'OTHER';
        let toCard: string | null = null;
        let targetLabel: string | null = null;
        let targetRaw: string | null = null;
        let note: string | null = null;

        if (targetInfo.text) {
          targetRaw = targetInfo.text;
          cells.push({
            field: 'target',
            cell: cellAddress(r, targetCol),
            raw: targetInfo.text,
            merged: targetInfo.merged,
          });
          if (isCardLike(targetInfo.text)) {
            targetKind = 'CARD';
            toCard = digitsOnly(targetInfo.text);
          } else {
            const marker = classifyTerminalMarker(targetInfo.text);
            if (marker === 'CASH') targetKind = 'CASH';
            else if (marker === 'PLATFORM') targetKind = 'PLATFORM';
            else {
              targetKind = 'OTHER';
              note = cleanRaw(targetInfo.text);
            }
          }
        }
        const descriptionText = fields.texts.map((t) => t.raw).join(' ') || null;
        // Karta ko'rsatilmagan, lekin tavsif bor — pul xizmatga ketgan (kripto / to'lov)
        if (!targetInfo.text || targetKind === 'PLATFORM') {
          const service = classifyServiceTarget(descriptionText);
          if (service === 'CRYPTO') targetKind = 'CRYPTO';
          else if (service === 'PLATFORM' && !targetInfo.text) targetKind = 'PLATFORM';
        }

        // Kodlar: birinchisi terminal, ikkinchisi merchant ID (bitta bo'lsa — ustun joyiga qarab)
        let terminal: string | null = null;
        let merchantId: string | null = null;
        const codes = fields.codes;
        if (codes.length >= 2) {
          terminal = codes[0].raw;
          merchantId = codes[1].raw;
          cells.push({ field: 'terminal', cell: codes[0].cell, raw: codes[0].raw });
          cells.push({ field: 'merchant_id', cell: codes[1].cell, raw: codes[1].raw });
        } else if (codes.length === 1) {
          const isMerchantPos = codes[0].col === cardCol + 4;
          if (isMerchantPos) merchantId = codes[0].raw;
          else terminal = codes[0].raw;
          cells.push({
            field: isMerchantPos ? 'merchant_id' : 'terminal',
            cell: codes[0].cell,
            raw: codes[0].raw,
          });
        }
        const description = descriptionText;
        if (fields.texts[0])
          cells.push({ field: 'description', cell: fields.texts[0].cell, raw: description ?? '' });
        if (fields.amount)
          cells.push({ field: 'amount', cell: fields.amount.cell, raw: fields.amount.raw });
        if (fields.at) cells.push({ field: 'at', cell: fields.at.cell, raw: fields.at.raw });

        if (targetKind !== 'CARD') {
          targetLabel =
            targetKind === 'CASH'
              ? description
                ? `Bankomat: ${description}`
                : 'Bankomatdan naqd yechish'
              : targetKind === 'PLATFORM' || targetKind === 'CRYPTO'
                ? description || targetRaw
                : description || note;
        }

        const provider = guessProvider(description);
        const parent = g > 0 ? incomingEdge[g] : null;
        const edge: FlowEdgeDraft = {
          id: `r${r}g${g + 1}`,
          depth: g,
          parentId: parent && from && parent.toCard === from.card ? parent.id : null,
          fromCard: from?.card ?? null,
          fromCardRaw: from?.raw ?? null,
          targetKind,
          toCard,
          targetLabel,
          targetRaw,
          amount: fields.amount?.value ?? null,
          amountRaw: fields.amount?.raw ?? null,
          currency: 'UZS',
          at: fields.at?.value.iso ?? null,
          atRaw: fields.at?.raw ?? null,
          atPrecision: fields.at?.value.precision ?? null,
          terminal,
          merchantId,
          description,
          provider,
          providerGuessed: Boolean(provider),
          note,
          occurrences: 1,
          duplicateRows: [],
          sourceRef: { sheet: grid.name, row: r, cells },
        };
        edges.push(edge);

        if (fields.shifted) {
          issues.push(
            issue({
              severity: 'warning',
              code: 'COLUMNS_SHIFTED',
              edgeId: edge.id,
              cell: cellAddress(r, cardCol + 1),
              message: `${r}-qator, "Karta ${g + 1}" guruhi: ustunlar siljigan${fields.amount ? '' : ' (summa katagi bo‘sh)'} — qiymatlar turiga qarab o‘qildi, tekshiring`,
            }),
          );
        }
        if (
          from &&
          from.merged === false &&
          from.cell !== cellAddress(r, cardCol) &&
          !grid.get(r, cardCol).merged
        ) {
          issues.push(
            issue({
              severity: 'info',
              code: 'CARD_INHERITED',
              edgeId: edge.id,
              cell: cellAddress(r, cardCol),
              message: `${cellAddress(r, cardCol)} bo'sh — jo'natuvchi karta yuqoridagi ${from.cell} katagidan olindi`,
            }),
          );
        }

        if (toCard) {
          ensureNode(toCard);
          if (g + 1 < groupCols.length) {
            // Keyingi guruh kartasi shu qatorda — unga kelgan o'tkazma shu edge
            if (currentCard[g + 1]?.card !== toCard) {
              for (let k = g + 2; k < groupCols.length; k++) {
                currentCard[k] = null;
                incomingEdge[k] = null;
              }
            }
            currentCard[g + 1] = {
              card: toCard,
              raw: targetInfo.text,
              cell: cellAddress(r, targetCol),
              merged: targetInfo.merged,
            };
            incomingEdge[g + 1] = edge;
          }
        }
      }
    }

    // ── 2. Zanjirdan keyingi qism: reyestr va egalar ro'yxati ──────────────────
    for (let r = lastChainRow + 1; r <= grid.rowCount; r++) {
      // Reyestr: A=tartib, B=karta, C=sana, D=summa, E=bank
      const a = grid.get(r, 1).text;
      const b = grid.get(r, 2).text;
      // Tartib raqami faqat birinchi qatorda bo'lishi mumkin (birlashtirilgan katak):
      // keyingi qatorlar A bo'sh, lekin B=karta, C=sana, D=summa — ular ham reyestr.
      const prevReg = registry.length ? registry[registry.length - 1] : null;
      const continuation = !a && prevReg?.sourceRef.row === r - 1 && isCardLike(b);
      if ((/^\d{1,4}$/.test(a) || continuation) && isCardLike(b)) {
        const c = grid.get(r, 3);
        const d = grid.get(r, 4);
        const at = c.date ?? parseDateTime(c.text);
        registry.push({
          index: continuation && prevReg ? prevReg.index : Number(a),
          fromCard: digitsOnly(b),
          amount: d.numeric ? Number(d.text) : parseAmount(d.text),
          at: at?.iso ?? null,
          bank: grid.get(r, 5).text || null,
          matchedEdgeId: null,
          sourceRef: {
            sheet: grid.name,
            row: r,
            cells: [
              { field: 'card_from', cell: cellAddress(r, 2), raw: b },
              { field: 'at', cell: cellAddress(r, 3), raw: displayText(c) },
              { field: 'amount', cell: cellAddress(r, 4), raw: d.text },
            ],
          },
        });
      }

      // Egalar ro'yxati: ism | JSHSHIR(14) | karta(16) | bank | telefon — istalgan ustundan
      for (let col = 1; col + 4 <= grid.colCount; col++) {
        const nameCell = grid.get(r, col);
        const pinflCell = grid.get(r, col + 1);
        const cardCell = grid.get(r, col + 2);
        if (!isCardLike(cardCell.text)) continue;
        const pinfl = cleanPinfl(pinflCell.text);
        if (!pinfl || pinfl.length !== 14) continue;
        const card = digitsOnly(cardCell.text);
        addOwner(
          card,
          {
            fullName: cleanPersonName(nameCell.text),
            pinfl,
            bank: grid.get(r, col + 3).text || null,
            phone: cleanPhone(grid.get(r, col + 4).text),
          },
          {
            sheet: grid.name,
            row: r,
            cells: [
              { field: 'card_from', cell: cellAddress(r, col + 2), raw: cardCell.text },
              { field: 'note', cell: cellAddress(r, col), raw: nameCell.text },
            ],
          },
        );
        col += 4;
      }

      // Izoh bloki: karta, keyin "ПИНФЛ: …" / "Ф.И.О: …" bir ustunda
      for (let col = 1; col <= grid.colCount; col++) {
        const t = grid.get(r, col).text;
        if (!isCardLike(t)) continue;
        const card = digitsOnly(t);
        let pinfl: string | null = null;
        let fullName: string | null = null;
        for (let k = 1; k <= 4; k++) {
          const below = grid.get(r + k, col).text;
          const mP = /^(?:пинфл|pinfl|jshshir)\s*:\s*(\d{14})/i.exec(below);
          const mN = /^(?:ф\.?и\.?о|fio)\s*:\s*(.+)$/i.exec(below);
          if (mP) pinfl = mP[1];
          if (mN) fullName = cleanPersonName(mN[1]);
        }
        if (pinfl || fullName) {
          addOwner(
            card,
            { pinfl, fullName },
            {
              sheet: grid.name,
              row: r,
              cells: [{ field: 'card_from', cell: cellAddress(r, col), raw: t }],
            },
          );
        }
      }
    }

    sheets.push(snapshot(grid, lastChainRow >= firstDataRow ? [header.row, lastChainRow] : null));
    break; // bitta zanjir varag'i
  }

  if (!chainFound) {
    issues.push(
      issue({
        severity: 'error',
        code: 'NO_CHAIN_TABLE',
        message:
          "Faylda zanjir jadvali topilmadi: sarlavhada 'Karta 1 | Summa | Vaqt | Terminal ID | MerchandID | Ilova' ustunlari bo'lishi kerak",
      }),
    );
  }

  // ── 3. Anketa varag'i ──────────────────────────────────────────────────────
  const anketa = findAnketaSheet(wb);
  if (anketa) {
    const grid = buildGrid(anketa.ws);
    for (let r = anketa.headerRow + 1; r <= grid.rowCount; r++) {
      const cardText = grid.get(r, anketa.header.get('card')!).text;
      if (!isCardLike(cleanRaw(cardText))) continue;
      const card = digitsOnly(cardText);
      const get = (k: string) =>
        anketa.header.has(k) ? grid.get(r, anketa.header.get(k)!).text : '';
      addOwner(
        card,
        {
          fullName: cleanPersonName(get('name')),
          pinfl: cleanPinfl(get('pinfl')),
          phone: cleanPhone(get('phone')),
          bank: cleanRaw(get('bank')) || null,
        },
        {
          sheet: grid.name,
          row: r,
          cells: [
            { field: 'card_from', cell: cellAddress(r, anketa.header.get('card')!), raw: cardText },
          ],
        },
      );
    }
    if (!sheets.some((s) => s.name === grid.name)) sheets.push(snapshot(grid, null));
  }

  // Egalardan bankni tugunlarga o'tkazish
  for (const o of ownerMap.values()) {
    const n = nodeMap.get(o.card);
    if (n && !n.bank && o.bank) n.bank = o.bank;
  }

  // ── 4. Faylning o'zidagi aniq takrorlar ────────────────────────────────────
  const merged = mergeExactDuplicates(edges, issues);

  // ── 5. Reyestrni zanjir bilan solishtirish ─────────────────────────────────
  // 5a. Vaqti farq qiladigan, lekin summasi aynan bir xil yozuvlar: bank jadvalidagi vaqt va
  // jabrlanuvchi aytgan (reyestr) vaqt bir necha soatgacha farq qilishi mumkin. Bir karta + summa
  // guruhida reyestr va jadval yozuvlari soni teng bo'lsa — xronologik tartibda juftlanadi.
  const timeShifted = new Map<FlowRegistryRow, FlowEdgeDraft>();
  {
    const closeToAny = (reg: FlowRegistryRow) =>
      merged.some(
        (e) =>
          e.depth === 0 &&
          e.fromCard === reg.fromCard &&
          e.amount !== null &&
          reg.amount !== null &&
          Math.abs(e.amount - reg.amount) < 1000 &&
          reg.at &&
          e.at &&
          Math.abs(Date.parse(e.at) - Date.parse(reg.at)) <= 3 * 60_000,
      );
    const groups = new Map<string, FlowRegistryRow[]>();
    for (const reg of registry) {
      if (!reg.fromCard || reg.amount === null || !reg.at || closeToAny(reg)) continue;
      const key = `${reg.fromCard}|${reg.amount}`;
      groups.set(key, [...(groups.get(key) ?? []), reg]);
    }
    for (const regs of groups.values()) {
      const { fromCard, amount } = regs[0];
      const edgesSame = merged
        .filter(
          (e) =>
            e.depth === 0 &&
            e.fromCard === fromCard &&
            e.amount === amount &&
            e.at &&
            !registry.some(
              (r) =>
                r.at &&
                r.amount === e.amount &&
                Math.abs(Date.parse(e.at!) - Date.parse(r.at)) <= 3 * 60_000,
            ),
        )
        .sort((x, y) => Date.parse(x.at!) - Date.parse(y.at!));
      if (edgesSame.length !== regs.length) continue;
      const sortedRegs = [...regs].sort((x, y) => Date.parse(x.at!) - Date.parse(y.at!));
      const shifts = sortedRegs.map((r, i) => Date.parse(r.at!) - Date.parse(edgesSame[i].at!));
      // Barcha juftlarda farq taxminan bir xil (±5 daqiqa) va 12 soatdan oshmaydi
      if (
        Math.max(...shifts) - Math.min(...shifts) > 5 * 60_000 ||
        Math.max(...shifts.map(Math.abs)) > 12 * 3600_000
      )
        continue;
      sortedRegs.forEach((r, i) => timeShifted.set(r, edgesSame[i]));
    }
  }
  for (const reg of registry) {
    const shifted = timeShifted.get(reg);
    if (shifted) {
      reg.matchedEdgeId = shifted.id;
      const mins = Math.round(Math.abs(Date.parse(reg.at!) - Date.parse(shifted.at!)) / 60_000);
      issues.push(
        issue({
          severity: 'info',
          code: 'REGISTRY_TIME_DIFF',
          edgeId: shifted.id,
          cell: reg.sourceRef.cells[1]?.cell,
          message: `Reyestrda (${reg.sourceRef.row}-qator) vaqt ${reg.at!.slice(11, 16)}, jadvalda ${shifted.at!.slice(11, 16)} — ${Math.floor(mins / 60)} soat ${mins % 60} daqiqa farq (bank vaqti va jabrlanuvchi aytgan vaqt). Arizaga moslashtirishda ikkalasi ham hisobga olinadi`,
        }),
      );
      continue;
    }
    const candidates = merged.filter(
      (e) =>
        e.depth === 0 && e.fromCard === reg.fromCard && e.amount !== null && reg.amount !== null,
    );
    const close = candidates
      .map((e) => ({
        e,
        dAmount: Math.abs((e.amount ?? 0) - (reg.amount ?? 0)),
        dTime:
          reg.at && e.at
            ? Math.abs(Date.parse(e.at) - Date.parse(reg.at))
            : Number.MAX_SAFE_INTEGER,
      }))
      .filter((x) => x.dTime <= 3 * 60_000 && x.dAmount < 1000)
      .sort((x, y) => x.dTime - y.dTime || x.dAmount - y.dAmount)[0];
    if (close) {
      reg.matchedEdgeId = close.e.id;
      if (close.dAmount > 0) {
        issues.push(
          issue({
            severity: 'info',
            code: 'REGISTRY_AMOUNT_DIFF',
            edgeId: close.e.id,
            cell: reg.sourceRef.cells[2]?.cell,
            message: `Reyestrda (${reg.sourceRef.row}-qator) summa ${fmt(reg.amount)}, jadvalda ${fmt(close.e.amount)} — farq ${fmt(close.dAmount)} so'm (reyestr yaxlitlangan bo'lishi mumkin)`,
          }),
        );
      }
    } else {
      issues.push(
        issue({
          severity: 'warning',
          code: 'REGISTRY_MISSING_IN_CHAIN',
          cell: reg.sourceRef.cells[0]?.cell,
          message: `Reyestrdagi ${reg.index ?? ''}-yozuv (${formatCard(reg.fromCard)}, ${fmt(reg.amount)} so'm, ${reg.at?.slice(0, 16).replace('T', ' ') ?? '—'}) zanjir jadvalida topilmadi`,
        }),
      );
    }
  }

  const roots = [...nodeMap.values()].filter((n) => n.isRoot).map((n) => n.card);

  return {
    source: { kind: 'xlsx', fileName, sha256, size: buffer.length },
    roots,
    nodes: [...nodeMap.values()],
    edges: merged,
    owners: [...ownerMap.values()],
    registry,
    issues,
    sheets,
  };
}

function edgeIdentity(e: FlowEdgeDraft): string {
  const target = e.toCard ?? `${e.targetKind}:${e.terminal ?? ''}:${e.merchantId ?? ''}`;
  return [e.fromCard ?? '', target, e.amount ?? '', e.at ?? ''].join('|');
}

/** Bir xil (jo'natuvchi, qabul qiluvchi, summa, vaqt soniyagacha) qatorlarni bittaga birlashtiradi */
export function mergeExactDuplicates(edges: FlowEdgeDraft[], issues: FlowIssue[]): FlowEdgeDraft[] {
  const seen = new Map<string, FlowEdgeDraft>();
  const result: FlowEdgeDraft[] = [];
  const remap = new Map<string, string>();
  for (const e of edges) {
    if (!e.fromCard || e.amount === null || !e.at) {
      result.push(e);
      continue;
    }
    const key = edgeIdentity(e);
    const first = seen.get(key);
    if (first) {
      first.occurrences += 1;
      first.duplicateRows.push(e.sourceRef.row);
      remap.set(e.id, first.id);
      issues.push(
        issue({
          severity: 'info',
          code: 'DUP_IN_FILE',
          edgeId: first.id,
          cell: e.sourceRef.cells[0]?.cell,
          message:
            e.sourceRef.sheet === 'PDF'
              ? `${e.sourceRef.row}-blok ${first.sourceRef.row}-blokning aynan nusxasi (karta, summa, vaqt bir xil) — bitta o'tkazma sifatida olinadi`
              : `${e.sourceRef.row}-qator ${first.sourceRef.row}-qatorning aynan nusxasi — bitta o'tkazma sifatida olinadi`,
        }),
      );
      continue;
    }
    seen.set(key, e);
    result.push(e);
  }
  if (remap.size) {
    for (const e of result) {
      if (e.parentId && remap.has(e.parentId)) e.parentId = remap.get(e.parentId)!;
    }
  }
  return result;
}

export function formatCard(card: string | null | undefined): string {
  if (!card) return '—';
  return card.replace(/(\d{4})(?=\d)/g, '$1 ');
}

function fmt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString('ru-RU').replace(/\u00A0/g, ' ');
}
