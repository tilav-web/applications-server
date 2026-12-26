import type { HistoryBlock, HistoryChange } from '../audit/record-history.service';
import { changeKey, rankOf } from './record-sections';

/** Xabardagi bitta qator: nima, nimadan, nimaga */
export interface ChangeLine {
  key: string;
  op: 'edit' | 'add' | 'remove';
  label: string;
  old: string | null;
  new: string | null;
}

export const MAX_LINES = 10;
const VALUE_MAX = 200;
const CONTEXT = 30;

/** Telegram xabari 4096 belgidan oshmaydi: sarlavha va izoh uchun joy qoldiriladi */
const HTML_BUDGET = 3_200;
/** O'tkazma qaysi yozuvga tegishli — bu o'zgarish emas, bog'lanish (yozuvning o'zida ko'rinadi) */
const LINK_FIELDS = new Set(['application_id', 'criminal_case_id', 'detected_crime_id']);

const oneLine = (v: string) =>
  v
    .replace(/\s*\n\s*/g, '; ')
    .replace(/\s+/g, ' ')
    .trim();
const cut = (v: string, max = VALUE_MAX) => {
  const chars = Array.from(v);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : v;
};

/** Uzun matnda farq boshidan emas, o'zgargan joyidan ko'rsatiladi */
export function excerptPair(before: string, after: string): [string, string] {
  if (before.length <= VALUE_MAX && after.length <= VALUE_MAX) return [before, after];
  const a = Array.from(before);
  const b = Array.from(after);
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  const from = same > CONTEXT * 2 ? same - CONTEXT : 0;
  const part = (x: string[]) => cut((from > 0 ? '…' : '') + x.slice(from).join(''));
  return [part(a), part(b)];
}

const EVENT_OP = {
  CREATE: 'add',
  LINK: 'add',
  RESTORE: 'add',
  UPDATE: 'edit',
  DELETE: 'remove',
  SOFT_DELETE: 'remove',
  UNLINK: 'remove',
} as const;

/** Qo'shilgan / olib tashlangan bog'liq yozuvning qisqa mazmuni: summa, oluvchi yoki nomi */
function describeLinked(change: HistoryChange): string | null {
  const side = EVENT_OP[change.action] === 'remove' ? 'old' : 'new';
  const value = (field: string) => change.fields.find((f) => f.field === field)?.[side] ?? '';
  const amount = [value('amount'), value('currency')].filter(Boolean).join(' ');
  const target =
    value('receiver_card_id') || value('destination_label') || value('organization_name');
  const parts = [value('amount') ? amount : '', target].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : change.record;
}

/** Tarix blokidan hodim kuzatayotgan o'zgarishlar */
export function selectLines(
  block: HistoryBlock,
  entityType: string,
  wants: (key: string) => boolean,
): ChangeLine[] {
  const lines: ChangeLine[] = [];
  for (const change of block.changes) {
    const op = EVENT_OP[change.action];
    if (change.entity_type === entityType && change.record === null) {
      if (change.action === 'SOFT_DELETE' || change.action === 'DELETE') {
        if (wants('record:delete')) {
          lines.push({ key: 'record:delete', op, label: 'Yozuv o‘chirildi', old: null, new: null });
        }
        continue;
      }
      if (change.action === 'RESTORE' && wants('record:restore')) {
        lines.push({ key: 'record:restore', op, label: 'Yozuv tiklandi', old: null, new: null });
      }
      for (const f of change.fields) {
        const key = changeKey(f.field);
        if (wants(key)) lines.push(fieldLine(key, f.label, f.old, f.new));
      }
      continue;
    }
    // Karta va fuqaro shu so'rovda yaratilgan bo'lsa, buni yozuvning o'z maydoni aytadi
    const key = `${change.entity_type}:${op}`;
    if (!wants(key)) continue;
    if (op === 'edit') {
      const name = change.record ? `${change.entity} (${change.record})` : change.entity;
      for (const f of change.fields) {
        if (LINK_FIELDS.has(f.field)) continue;
        lines.push(fieldLine(key, `${name}: ${f.label.toLowerCase()}`, f.old, f.new));
      }
      continue;
    }
    const text = describeLinked(change);
    lines.push({
      key,
      op,
      label: `${change.entity} ${op === 'add' ? 'qo‘shildi' : 'olib tashlandi'}`,
      old: op === 'remove' && text ? cut(oneLine(text)) : null,
      new: op === 'add' && text ? cut(oneLine(text)) : null,
    });
  }
  return lines.sort((a, b) => rankOf(a.key) - rankOf(b.key));
}

function fieldLine(
  key: string,
  label: string,
  old: string | null,
  next: string | null,
): ChangeLine {
  const [a, b] = excerptPair(oneLine(old ?? ''), oneLine(next ?? ''));
  return { key, op: 'edit', label, old: a || null, new: b || null };
}

/** "Yangi → Jarayonda", "kiritildi: X", "olib tashlandi: X" */
export function valueText(line: ChangeLine): string {
  if (line.op !== 'edit') return line.new ?? line.old ?? '';
  if (line.old !== null && line.new !== null) return `${line.old} → ${line.new}`;
  if (line.new !== null) return `kiritildi: ${line.new}`;
  return `olib tashlandi: ${line.old ?? ''}`;
}

const EMOJI = { edit: '✏️', add: '➕', remove: '➖' } as const;

export interface ChangeFooter {
  actor: string;
  role: string;
  at: string;
  reason: string;
}

export function renderChangeText(lines: readonly ChangeLine[], footer: ChangeFooter): string {
  const out = lines.slice(0, MAX_LINES).map((l) => {
    const value = valueText(l);
    return value ? `${l.label}: ${value}` : l.label;
  });
  if (lines.length > MAX_LINES) out.push(`yana ${lines.length - MAX_LINES} ta o‘zgarish`);
  out.push(`${footer.actor}${footer.role ? ` (${footer.role})` : ''} · ${footer.at}`);
  if (footer.reason) out.push(`Sababi: ${footer.reason}`);
  return out.join('\n');
}

export function renderChangeHtml(
  title: string,
  lines: readonly ChangeLine[],
  footer: ChangeFooter,
  esc: (s: string) => string,
): string {
  const out = [`✏️ <b>${esc(title)}</b>`, ''];
  let shown = 0;
  let used = 0;
  for (const l of lines.slice(0, MAX_LINES)) {
    used += l.label.length + (l.old?.length ?? 0) + (l.new?.length ?? 0);
    if (shown > 0 && used > HTML_BUDGET) break;
    shown++;
    const value =
      l.op === 'edit' && l.old !== null && l.new !== null
        ? `<s>${esc(l.old)}</s> → <b>${esc(l.new)}</b>`
        : esc(valueText(l));
    out.push(`${EMOJI[l.op]} <b>${esc(l.label)}</b>${value ? `: ${value}` : ''}`);
  }
  if (lines.length > shown) out.push(`… yana ${lines.length - shown} ta o‘zgarish`);
  out.push('', `👤 ${esc(footer.actor)}${footer.role ? ` (${esc(footer.role)})` : ''}`);
  out.push(`🕒 ${esc(footer.at)}`);
  if (footer.reason) out.push(`🎯 <b>Sababi:</b> ${esc(footer.reason)}`);
  return out.join('\n');
}

/** Sarlavhadagi qisqa ro'yxat: "Status, Muddat va yana 2 ta" */
export function titleParts(lines: readonly ChangeLine[], max = 3): string {
  const labels = [...new Set(lines.map((l) => l.label))];
  const rest = labels.length - max;
  return labels.slice(0, max).join(', ') + (rest > 0 ? ` va yana ${rest} ta` : '');
}
