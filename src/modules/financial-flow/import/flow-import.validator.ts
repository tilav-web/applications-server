import type {
  FlowDraft,
  FlowEdgeDraft,
  FlowEdgeEdit,
  FlowImportUserInput,
  FlowIssue,
  FlowTargetKind,
} from './flow-import.types';
import { formatCard } from './parsers/excel-flow.parser';
import {
  cleanRaw,
  digitsOnly,
  luhnValid,
  parseAmount,
  parseDateTime,
} from './parsers/flow-value.util';

/** Hodim tahriri qo'llangan o'tkazma (asl qiymatlar `original` da saqlanadi) */
export interface ResolvedFlowEdge extends FlowEdgeDraft {
  excluded: boolean;
  /** field → fayldagi asl qiymat (faqat o'zgartirilgan maydonlar) */
  edited: Partial<Record<FlowEdgeEdit['field'], string | null>>;
  /** Zanjir boshidagi (jabrlanuvchi) karta */
  rootCard: string | null;
}

const TARGET_KINDS: FlowTargetKind[] = ['CARD', 'CASH', 'PLATFORM', 'CRYPTO', 'OTHER'];

function originalValue(e: FlowEdgeDraft, field: FlowEdgeEdit['field']): string | null {
  switch (field) {
    case 'fromCard':
      return e.fromCard;
    case 'toCard':
      return e.toCard;
    case 'amount':
      return e.amount === null ? null : String(e.amount);
    case 'at':
      return e.at;
    case 'terminal':
      return e.terminal;
    case 'merchantId':
      return e.merchantId;
    case 'description':
      return e.description;
    case 'provider':
      return e.provider;
    case 'targetKind':
      return e.targetKind;
    case 'targetLabel':
      return e.targetLabel;
    default:
      return null;
  }
}

/**
 * Tahrirlarni qo'llash. Noto'g'ri formatdagi tahrir qiymati rad etilmaydi — maydon bo'sh qoladi
 * va validatsiya uni xato sifatida ko'rsatadi (hodim nima noto'g'ri ekanini ko'radi).
 */
export function applyUserInput(draft: FlowDraft, input: FlowImportUserInput): ResolvedFlowEdge[] {
  const excluded = new Set(input.excludedEdgeIds ?? []);
  const editsByEdge = new Map<string, FlowEdgeEdit[]>();
  for (const ed of input.edits ?? []) {
    if (!ed || typeof ed.edgeId !== 'string') continue;
    const list = editsByEdge.get(ed.edgeId) ?? [];
    list.push(ed);
    editsByEdge.set(ed.edgeId, list);
  }

  const edges: ResolvedFlowEdge[] = draft.edges.map((src) => {
    const e: ResolvedFlowEdge = {
      ...src,
      excluded: excluded.has(src.id),
      edited: {},
      rootCard: null,
    };
    for (const ed of editsByEdge.get(src.id) ?? []) {
      const raw = ed.value === null || ed.value === undefined ? null : cleanRaw(String(ed.value));
      const before = originalValue(src, ed.field);
      switch (ed.field) {
        case 'fromCard':
          e.fromCard = raw ? digitsOnly(raw) : null;
          break;
        case 'toCard':
          e.toCard = raw ? digitsOnly(raw) : null;
          if (e.toCard) e.targetKind = 'CARD';
          break;
        case 'amount':
          e.amount = raw ? parseAmount(raw) : null;
          break;
        case 'at': {
          const dt = raw ? parseDateTime(raw.replace(/\+05:00$/, '').replace('T', ' ')) : null;
          e.at = dt?.iso ?? null;
          e.atPrecision = dt?.precision ?? null;
          break;
        }
        case 'terminal':
          e.terminal = raw || null;
          break;
        case 'merchantId':
          e.merchantId = raw || null;
          break;
        case 'description':
          e.description = raw || null;
          break;
        case 'provider':
          e.provider = raw || null;
          e.providerGuessed = false;
          break;
        case 'targetKind':
          if (raw && (TARGET_KINDS as string[]).includes(raw)) {
            e.targetKind = raw as FlowTargetKind;
            if (e.targetKind !== 'CARD') e.toCard = null;
          }
          break;
        case 'targetLabel':
          e.targetLabel = raw || null;
          break;
        default:
          continue;
      }
      const after = originalValue(e, ed.field);
      if (after !== before) e.edited[ed.field] = before;
    }
    return e;
  });

  // Zanjir boshi (root) kartasini aniqlash
  const byId = new Map(edges.map((e) => [e.id, e]));
  for (const e of edges) {
    let cur: ResolvedFlowEdge | undefined = e;
    const seen = new Set<string>();
    while (cur && cur.parentId && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = byId.get(cur.parentId);
    }
    e.rootCard = cur && cur.depth === 0 ? cur.fromCard : null;
  }
  return edges;
}

let seq = 0;
function v(partial: Omit<FlowIssue, 'id'>): FlowIssue {
  seq += 1;
  return { id: `v${seq}`, ...partial };
}

/**
 * DB'siz tekshiruvlar. `error` — saqlashni bloklaydi; `warning` — hodim e'tiboriga;
 * `info` — tushuntirish.
 */
/** PDF bloklari uchun "blok", Excel uchun "qator" */
function unitOf(e: { sourceRef: { sheet: string } }): string {
  return e.sourceRef.sheet === 'PDF' ? 'blok' : 'qator';
}

export function validateEdges(edges: ResolvedFlowEdge[], now = new Date()): FlowIssue[] {
  seq = 0;
  const issues: FlowIssue[] = [];
  const byId = new Map(edges.map((e) => [e.id, e]));
  const futureLimit = now.getTime() + 24 * 3600_000;

  for (const e of edges) {
    if (e.excluded) continue;
    const firstCell = (field: string) => e.sourceRef.cells.find((c) => c.field === field)?.cell;

    if (!e.fromCard) {
      issues.push(
        v({
          severity: 'error',
          code: 'FROM_CARD_MISSING',
          edgeId: e.id,
          cell: firstCell('amount'),
          message: `${e.sourceRef.row}-${unitOf(e)}: jo'natuvchi karta aniqlanmadi`,
        }),
      );
    } else if (e.fromCard.length !== 16) {
      issues.push(
        v({
          severity: 'error',
          code: 'CARD_INVALID',
          edgeId: e.id,
          card: e.fromCard,
          cell: firstCell('card_from'),
          message: `Jo'natuvchi karta 16 raqamli emas: ${e.fromCard}`,
        }),
      );
    } else if (!luhnValid(e.fromCard)) {
      issues.push(
        v({
          severity: e.sourceRef.sheet === 'PDF' ? 'error' : 'warning',
          code: 'CARD_LUHN',
          edgeId: e.id,
          card: e.fromCard,
          cell: firstCell('card_from'),
          message: `${formatCard(e.fromCard)} — nazorat raqami (Luhn) mos kelmadi, raqamda xato bo'lishi mumkin${e.sourceRef.sheet === 'PDF' ? " (OCR noto'g'ri o'qigan bo'lishi mumkin — rasm bilan solishtirib tuzating)" : ''}`,
        }),
      );
    }

    if (e.targetKind === 'CARD') {
      if (!e.toCard || e.toCard.length !== 16) {
        issues.push(
          v({
            severity: 'error',
            code: 'CARD_INVALID',
            edgeId: e.id,
            card: e.toCard ?? undefined,
            cell: firstCell('target'),
            message: `Qabul qiluvchi karta 16 raqamli emas: ${e.toCard ?? '—'}`,
          }),
        );
      } else if (!luhnValid(e.toCard)) {
        issues.push(
          v({
            severity: e.sourceRef.sheet === 'PDF' ? 'error' : 'warning',
            code: 'CARD_LUHN',
            edgeId: e.id,
            card: e.toCard,
            cell: firstCell('target'),
            message: `${formatCard(e.toCard)} — nazorat raqami (Luhn) mos kelmadi, raqamda xato bo'lishi mumkin${e.sourceRef.sheet === 'PDF' ? " (OCR noto'g'ri o'qigan bo'lishi mumkin — rasm bilan solishtirib tuzating)" : ''}`,
          }),
        );
      }
      if (e.fromCard && e.toCard && e.fromCard === e.toCard) {
        issues.push(
          v({
            severity: 'error',
            code: 'SELF_TRANSFER',
            edgeId: e.id,
            cell: firstCell('target'),
            message: `Jo'natuvchi va qabul qiluvchi karta bir xil: ${formatCard(e.toCard)}`,
          }),
        );
      }
    } else if (e.targetKind === 'CRYPTO' || (e.targetKind === 'PLATFORM' && !e.targetRaw)) {
      issues.push(
        v({
          severity: 'info',
          code: 'TARGET_SERVICE_GUESSED',
          edgeId: e.id,
          cell: firstCell('description'),
          message: `${e.sourceRef.row}-${unitOf(e)}: qabul qiluvchi karta yo'q — "${e.targetLabel ?? e.description ?? 'xizmat'}" ${e.targetKind === 'CRYPTO' ? 'kripto-birja/hamyon' : "to'lov xizmati / merchant"} sifatida saqlanadi (kerak bo'lsa turini o'zgartiring)`,
        }),
      );
    } else if (e.targetKind === 'OTHER') {
      issues.push(
        v({
          severity: 'info',
          code: 'TARGET_CHANNEL_ONLY',
          edgeId: e.id,
          cell: firstCell('description'),
          message: `${e.sourceRef.row}-${unitOf(e)}: qabul qiluvchi karta ko'rsatilmagan — "${e.targetLabel ?? e.description ?? 'kanal'}" kanali sifatida saqlanadi`,
        }),
      );
    }

    if (e.amount === null) {
      issues.push(
        v({
          severity: 'error',
          code: 'AMOUNT_MISSING',
          edgeId: e.id,
          cell: firstCell('amount') ?? firstCell('at'),
          message: `${e.sourceRef.row}-${unitOf(e)}: summa yo'q — fayldan yoki bank javobidan kiriting, yoki qatorni importdan chiqaring`,
        }),
      );
    } else if (!(e.amount > 0)) {
      issues.push(
        v({
          severity: 'error',
          code: 'AMOUNT_INVALID',
          edgeId: e.id,
          cell: firstCell('amount'),
          message: `${e.sourceRef.row}-${unitOf(e)}: summa musbat bo'lishi kerak`,
        }),
      );
    }

    if (!e.at) {
      issues.push(
        v({
          severity: 'error',
          code: 'DATE_MISSING',
          edgeId: e.id,
          cell: firstCell('at'),
          message: `${e.sourceRef.row}-${unitOf(e)}: sana/vaqt o'qilmadi`,
        }),
      );
    } else if (Date.parse(e.at) > futureLimit) {
      issues.push(
        v({
          severity: 'warning',
          code: 'DATE_FUTURE',
          edgeId: e.id,
          cell: firstCell('at'),
          message: `${e.sourceRef.row}-${unitOf(e)}: sana kelajakda (${e.at.slice(0, 16).replace('T', ' ')})`,
        }),
      );
    }

    const parent = e.parentId ? byId.get(e.parentId) : undefined;
    if (
      parent &&
      !parent.excluded &&
      parent.at &&
      e.at &&
      Date.parse(e.at) < Date.parse(parent.at) - 60_000
    ) {
      issues.push(
        v({
          severity: 'warning',
          code: 'CHILD_BEFORE_PARENT',
          edgeId: e.id,
          cell: firstCell('at'),
          message: `${e.sourceRef.row}-${unitOf(e)}: o'tkazma (${e.at.slice(0, 16).replace('T', ' ')}) kartaga pul tushishidan (${parent.at.slice(0, 16).replace('T', ' ')}) oldin — sanani tekshiring`,
        }),
      );
    }
  }

  // Bolalar yig'indisi ota summasidan katta (kartada boshqa mablag' ham bo'lishi mumkin — faqat ma'lumot)
  const childSum = new Map<string, number>();
  for (const e of edges) {
    if (e.excluded || !e.parentId || e.amount === null) continue;
    childSum.set(e.parentId, (childSum.get(e.parentId) ?? 0) + e.amount);
  }
  for (const [pid, sum] of childSum) {
    const p = byId.get(pid);
    if (!p || p.excluded || p.amount === null) continue;
    if (sum > p.amount + 1) {
      issues.push(
        v({
          severity: 'info',
          code: 'CHILDREN_EXCEED_PARENT',
          edgeId: pid,
          message: `${formatCard(p.toCard)} kartasidan chiqim (${sum.toLocaleString('ru-RU')}) unga shu o'tkazmada tushgan summadan (${p.amount.toLocaleString('ru-RU')}) ko'p — kartada boshqa manbadan ham pul bo'lgan`,
        }),
      );
    }
  }

  return issues;
}
