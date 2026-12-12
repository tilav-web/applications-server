import { AlignmentType, Document, Packer, Paragraph, TextRun } from 'docx';

import type {
  AnalyticalReportAgeGroups,
  AnalyticalReportCountItem,
  AnalyticalReportData,
} from './analytical-report.types';

/* ------------------------------------------------------------------ */
/* Lotin → Kirill (o'zbek) transliteratsiyasi                          */
/* ------------------------------------------------------------------ */

const SINGLE: Record<string, string> = {
  a: 'а',
  b: 'б',
  c: 'с',
  d: 'д',
  f: 'ф',
  g: 'г',
  h: 'ҳ',
  i: 'и',
  j: 'ж',
  k: 'к',
  l: 'л',
  m: 'м',
  n: 'н',
  o: 'о',
  p: 'п',
  q: 'қ',
  r: 'р',
  s: 'с',
  t: 'т',
  u: 'у',
  v: 'в',
  w: 'в',
  x: 'х',
  y: 'й',
  z: 'з',
};

const DIGRAPHS: Array<[string, string]> = [
  ["o'", 'ў'],
  ["g'", 'ғ'],
  ['sh', 'ш'],
  ['ch', 'ч'],
  ['yo', 'ё'],
  ['yu', 'ю'],
  ['ya', 'я'],
  ['ye', 'е'],
];

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

const isUpper = (ch: string) => ch !== ch.toLowerCase();
const applyCase = (cyr: string, upper: boolean) => (upper ? cyr.toUpperCase() : cyr);

/** O'zbek lotin yozuvidagi matnni kirill yozuviga o'giradi (kirill harflar o'zgarmaydi). */
export function latinToCyrillic(input: string): string {
  const text = (input || '').replace(/[‘’ʻʼ`]/g, "'");
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const lower = ch.toLowerCase();
    const pair = text.slice(i, i + 2).toLowerCase();
    const digraph = DIGRAPHS.find(([lat]) => lat === pair);
    if (digraph) {
      out += applyCase(digraph[1], isUpper(ch));
      i += 2;
      continue;
    }
    if (lower === 'e') {
      const prev = text[i - 1]?.toLowerCase() || '';
      const wordStart = !/[a-z']/.test(prev);
      out += applyCase(wordStart || VOWELS.has(prev) ? 'э' : 'е', isUpper(ch));
      i += 1;
      continue;
    }
    if (ch === "'") {
      const prev = text[i - 1] || '';
      const next = text[i + 1] || '';
      out += /[a-zA-Z]/.test(prev) && /[a-zA-Z]/.test(next) ? 'ъ' : ch;
      i += 1;
      continue;
    }
    const mapped = SINGLE[lower];
    out += mapped ? applyCase(mapped, isUpper(ch)) : ch;
    i += 1;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Formatlash                                                          */
/* ------------------------------------------------------------------ */

const NBSP = ' ';

export function formatCount(n: number): string {
  const v = Math.round(Number(n) || 0);
  return String(Math.abs(v))
    .replace(/\B(?=(\d{3})+(?!\d))/g, NBSP)
    .replace(/^/, v < 0 ? '-' : '');
}

/** Foiz: 1 xona aniqlikda, vergul bilan, ",0" tashlab yuboriladi (masalan "2,7", "55"). */
export function formatPercent(part: number, total: number): string {
  if (!total) return '0';
  const v = Math.round((part / total) * 1000) / 10;
  return String(v).replace('.', ',');
}

/** "33 млрд 471 млн сўм" ko'rinishidagi summa. */
export function formatMoneyUzs(amount: number): string {
  const sum = Math.max(0, Math.round(Number(amount) || 0));
  const mlrd = Math.floor(sum / 1_000_000_000);
  const mln = Math.floor((sum % 1_000_000_000) / 1_000_000);
  if (mlrd > 0) {
    return mln > 0
      ? `${formatCount(mlrd)} млрд ${formatCount(mln)} млн сўм`
      : `${formatCount(mlrd)} млрд сўм`;
  }
  if (mln > 0) return `${formatCount(mln)} млн сўм`;
  return `${formatCount(sum)} сўм`;
}

const capitalize = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/* ------------------------------------------------------------------ */
/* Davr iboralari                                                      */
/* ------------------------------------------------------------------ */

export interface PeriodPhrases {
  /** "жорий йилнинг 11 ойи давомида" */
  during: string;
  /** "жорий йилнинг 11 ойи якуни бўйича" */
  resultOf: string;
  /** "жорий йилнинг 11 ойида" */
  within: string;
  /** "11 ойда" (qisqa) */
  short: string;
  /** "Жорий йил 11 ой якунида" */
  shortResult: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const toDotted = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

export function buildPeriodPhrases(
  startDate: string,
  endDate: string,
  now = new Date(),
): PeriodPhrases {
  const sy = Number(startDate.slice(0, 4));
  const ey = Number(endDate.slice(0, 4));
  const em = Number(endDate.slice(5, 7));
  const ed = Number(endDate.slice(8, 10));
  const lastDayOfMonth = new Date(ey, em, 0).getDate();
  const isYearToMonthEnd =
    sy === ey && startDate.slice(5) === '01-01' && ed === lastDayOfMonth && em >= 1;

  if (isYearToMonthEnd) {
    const yearWord = ey === now.getFullYear() ? 'жорий йил' : `${ey} йил`;
    return {
      during: `${yearWord}нинг ${em} ойи давомида`,
      resultOf: `${yearWord}нинг ${em} ойи якуни бўйича`,
      within: `${yearWord}нинг ${em} ойида`,
      short: `${em} ойда`,
      shortResult: `${capitalize(yearWord)} ${em} ой якунида`,
    };
  }

  const range = `${toDotted(startDate)}–${toDotted(endDate)}`;
  return {
    during: `${range} даврида`,
    resultOf: `${range} давр якуни бўйича`,
    within: `${range} даврида`,
    short: `${range} даврида`,
    shortResult: `${range} давр якунида`,
  };
}

/** Bir yil oldingi xuddi shu davr (29-fevral kabi holatlar oy oxiriga qisqartiriladi). */
export function shiftIsoYear(iso: string, deltaYears: number): string {
  const y = Number(iso.slice(0, 4)) + deltaYears;
  const m = Number(iso.slice(5, 7));
  const d = Math.min(Number(iso.slice(8, 10)), new Date(y, m, 0).getDate());
  return `${y}-${pad(m)}-${pad(d)}`;
}

/* ------------------------------------------------------------------ */
/* Rangli belgilash (namunadagi kabi: raqamlar qizil, tushunchalar     */
/* ko'k, qavs ichidagi solishtirishlar binafsha kursiv)                */
/* ------------------------------------------------------------------ */

export type ReportTone = 'num' | 'key' | 'note' | 'up' | 'down' | 'navy';

const MARK_START = '\uE000';
const MARK_END = '\uE001';
const TONE_CODES: Record<ReportTone, string> = {
  num: 'n',
  key: 'k',
  note: 'p',
  up: 'u',
  down: 'd',
  navy: 'v',
};
const CODE_TONES = Object.fromEntries(
  Object.entries(TONE_CODES).map(([tone, code]) => [code, tone as ReportTone]),
) as Record<string, ReportTone>;

const markAs =
  (tone: ReportTone) =>
  (value: string | number): string =>
    `${MARK_START}${TONE_CODES[tone]}${value}${MARK_END}`;

/** Raqam / miqdor — to'q qizil */
const num = markAs('num');
/** Asosiy tushuncha (tuman, jinoyat turi, usul, yosh) — ko'k */
const key = markAs('key');
/** Qavs ichidagi solishtirish yoki modda — binafsha, kursiv, kichikroq */
const note = markAs('note');
/** Ta'kid — to'q ko'k */
const navy = markAs('navy');
const trend = (verb: string) => (verb === 'ошган' ? markAs('up')(verb) : markAs('down')(verb));

export interface ReportSegment {
  text: string;
  tone?: ReportTone;
}

const MARK_RE = /\uE000([a-z])([^\uE000\uE001]*)\uE001/g;

function stripMarks(s: string): string {
  return s.replace(MARK_RE, '$2');
}

export function parseMarkedText(s: string): ReportSegment[] {
  const out: ReportSegment[] = [];
  let last = 0;
  for (const m of s.matchAll(MARK_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ text: s.slice(last, idx) });
    if (m[2]) out.push({ text: m[2], tone: CODE_TONES[m[1]] });
    last = idx + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** Hodim kiritgan matnda raqamlarni avtomatik qizil qiladi. */
function markNumbers(line: string): string {
  return line.replace(/[\uE000\uE001]/g, '').replace(/\d+(?:[.,/\s]\d+)*/g, (m) => num(m));
}

/* ------------------------------------------------------------------ */
/* Matn tuzish                                                         */
/* ------------------------------------------------------------------ */

export type ReportParagraphKind =
  'title' | 'subtitle' | 'greeting' | 'body' | 'heading' | 'bullet' | 'closing';

export interface ReportParagraph {
  kind: ReportParagraphKind;
  /** Belgilarsiz toza matn */
  text: string;
  /** Rangli bo'laklar (DOCX uchun) */
  segments: ReportSegment[];
}

function changePhrase(prev: number, cur: number): { diff: string; pct: string; verb: string } {
  const diff = Math.abs(cur - prev);
  return {
    diff: formatCount(diff),
    pct: formatPercent(diff, prev),
    verb: cur >= prev ? 'ошган' : 'камайган',
  };
}

const AGE_GROUPS: Array<{
  key: keyof AnalyticalReportAgeGroups;
  from: number;
  to: number | null;
  label: string;
}> = [
  { key: 'under18', from: 0, to: 17, label: '18 ёшгача' },
  { key: 'from18to30', from: 18, to: 30, label: '18 - 30 ёш' },
  { key: 'from31to40', from: 31, to: 40, label: '31 - 40 ёш' },
  { key: 'from41to50', from: 41, to: 50, label: '41 - 50 ёш' },
  { key: 'from51to60', from: 51, to: 60, label: '51 - 60 ёш' },
  { key: 'over60', from: 61, to: null, label: '61 ва ундан юқори' },
];

/** Eng ko'p jabrlanuvchilar guruhi (yonidagi ikkinchi eng katta guruh bilan birlashtiriladi). */
export function dominantAgeRange(groups: AnalyticalReportAgeGroups): string | null {
  const counts = AGE_GROUPS.map((g) => Number(groups[g.key]) || 0);
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const top = counts.indexOf(Math.max(...counts));
  const neighbours = [top - 1, top + 1].filter((i) => i >= 0 && i < counts.length);
  const second = neighbours.sort((a, b) => counts[b] - counts[a])[0];
  const sorted = [...counts].sort((a, b) => b - a);
  const useSecond = second !== undefined && counts[second] > 0 && counts[second] >= sorted[1];
  const lo = useSecond ? Math.min(top, second) : top;
  const hi = useSecond ? Math.max(top, second) : top;
  const from = AGE_GROUPS[lo].from;
  const to = AGE_GROUPS[hi].to;
  if (from === 0) return `${(to ?? 0) + 1} ёшгача`;
  if (to === null) return `${from} ва ундан юқори ёшли`;
  return `${from} - ${to} ёшли`;
}

const nonEmptyLines = (text: string) =>
  (text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** Moddani qavs ichidan ajratadi: "Ҳақорат қилиш (140-м)" → ["Ҳақорат қилиш", "(140-м)"] */
function splitArticleLabel(label: string): [string, string | null] {
  const m = /^(.*?)\s*(\([^()]*\))\s*$/.exec(label);
  return m ? [m[1], m[2]] : [label, null];
}

export function buildAnalyticalReportParagraphs(
  data: AnalyticalReportData,
  now = new Date(),
): ReportParagraph[] {
  const p = buildPeriodPhrases(data.startDate, data.endDate, now);
  const out: ReportParagraph[] = [];
  const add = (kind: ReportParagraphKind, marked: string) =>
    out.push({ kind, text: stripMarks(marked), segments: parseMarkedText(marked) });
  const body = (marked: string) => add('body', marked);

  add(
    'title',
    `Қашқадарё вилоятида ${num(p.during)} содир этилган ахборот технологиялари соҳасидаги жиноятлар аҳволи юзасидан`,
  );
  add('subtitle', 'Т А Ҳ Л И Л И Й   М А Ъ Л У М О Т');
  add('greeting', 'Ассалому алайкум');
  add('greeting', 'Ҳурматли Вазирим!');
  body(
    `Бугунги кунда ${key('кибермаконда')} юзага келаётган таҳдидлар, фуқароларнинг молиявий манфаатларига қаратилган тажовузлар ва ${num('фирибгарликнинг янги усуллари')} ушбу турдаги жиноятларнинг олдини олиш ҳамда уларга қарши курашиш борасида ишларни ${navy('янги босқичга')} олиб чиқишни тақозо этмоқда.`,
  );

  // Murojaatlar
  const apps = data.applications;
  if (apps.prevTotal > 0) {
    const c = changePhrase(apps.prevTotal, apps.total);
    body(
      `${capitalize(p.resultOf)} ахборот технологиялари соҳасидаги жиноий ҳолатлар билан боғлиқ ${num(formatCount(apps.total))} та ${key('мурожаат')} ${note(`(${formatCount(apps.prevTotal)}/${formatCount(apps.total)})`)} келиб тушиб, ${num(c.diff)} тага ёки ${num(c.pct)} фоизга ${trend(c.verb)}.`,
    );
  } else {
    body(
      `${capitalize(p.resultOf)} ахборот технологиялари соҳасидаги жиноий ҳолатлар билан боғлиқ ${num(formatCount(apps.total))} та ${key('мурожаат')} келиб тушган.`,
    );
  }
  if (apps.repeat > 0) {
    body(
      `Келиб тушган мурожаатларнинг ${num(formatCount(apps.repeat))} таси ёки ${num(formatPercent(apps.repeat, apps.total))} фоизи ${num('такрорий')}.`,
    );
  }
  const districts = apps.topDistricts.filter((d) => d.count > 0);
  if (districts.length > 0) {
    body(
      `Мурожаатларнинг ҳудудлар кесимидаги асосий қисми ${districts
        .map((d) => `${key(d.label)} ${note(`(${formatCount(d.count)} та)`)}`)
        .join(', ')} ҳиссасига тўғри келади.`,
    );
  }

  // Jinoyatlar
  const crimes = data.crimes;
  if (crimes.prevTotal > 0) {
    const c = changePhrase(crimes.prevTotal, crimes.total);
    body(
      `${capitalize(p.within)} вилоят ҳудудида Ахборот технологиялари соҳасида ${num(`${formatCount(crimes.total)} та`)} жиноят қайд этилиб, ўтган йилга нисбатан ${num(`${c.diff} тага`)} ${note(`(${formatCount(crimes.prevTotal)}/${formatCount(crimes.total)})`)} ${trend(c.verb)}.`,
    );
  } else {
    body(
      `${capitalize(p.within)} вилоят ҳудудида Ахборот технологиялари соҳасида ${num(`${formatCount(crimes.total)} та`)} жиноят қайд этилган.`,
    );
  }
  if (crimes.total > 0) {
    body(
      `${key('Жиноят турлари')} кесимида, жами кибержиноятларнинг ${num(formatPercent(crimes.theft, crimes.total))} фоизи ёки ${num(formatCount(crimes.theft))} таси ${key('ўғирлик')}, ${num(formatPercent(crimes.fraud, crimes.total))} фоизи ёки ${num(formatCount(crimes.fraud))} таси ${key('фирибгарлик')} жиноятларни ташкил этмоқда.`,
    );
    const others = crimes.otherArticles
      .filter((a) => a.count > 0)
      .map((a) => {
        const [name, article] = splitArticleLabel(a.label);
        return `${num(formatCount(a.count))} таси ёки ${num(formatPercent(a.count, crimes.total))} фоизи ${name}${article ? ` ${note(article)}` : ''}`;
      });
    if (others.length > 0 || crimes.otherRest > 0) {
      const rest =
        crimes.otherRest > 0
          ? `${num(formatCount(crimes.otherRest))} та бошқа АТС жиноятларини`
          : '';
      const parts = [...others];
      body(
        `${key('Бундан ташқари,')} ${parts.join(', ')}${parts.length > 0 && rest ? ', ' : ''}${rest} ташкил қилади.`,
      );
    }
  }

  // Usullar
  const methods = data.methods.filter((m) => m.count > 0);
  if (methods.length > 0 || data.methodsOther > 0) {
    body(
      num(
        'Шунингдек, келиб тушган мурожаатлар таҳлили асосида содир этилган жиноятларнинг усуллари ўрганилганда,',
      ),
    );
    for (const m of methods) {
      add('bullet', `– ${num(formatCount(m.count))} таси ${key(m.label)};`);
    }
    if (data.methodsOther > 0) {
      add(
        'bullet',
        `– ${num(formatCount(data.methodsOther))} таси бошқа турдаги усулларга тўғри келган.`,
      );
    }
  }

  // Fosh etish
  add('heading', 'Фош этиш йўналиши');
  body(
    data.solved.ic !== null && data.solved.ic !== undefined
      ? `${p.shortResult} ${num(`${formatCount(data.solved.operative)} та`)} ${note('(оператив)')} жиноят фош этилган бўлса, ${navy('ИЦ ҳисоботига')} кўра бу кўрсатгич ${num(formatCount(data.solved.ic))} тани ташкил этмоқда.`
      : `${p.shortResult} ${num(`${formatCount(data.solved.operative)} та`)} ${note('(оператив)')} жиноят фош этилган.`,
  );

  // Zarar
  const hasRecovered =
    data.damage.recovered !== null &&
    data.damage.recovered !== undefined &&
    data.damage.recovered > 0;
  add('heading', hasRecovered ? 'Етказилган ва қопланган зарар' : 'Етказилган зарар');
  body(
    `Қашқадарёда ${p.short} содир этилган кибержиноятлар натижасида фуқароларга ${num(formatMoneyUzs(data.damage.total))} ${num('моддий зарар')} етказилган.`,
  );
  if (hasRecovered && data.damage.recovered) {
    body(
      `Ўтказилган терговга қадар текширув ва тергов ҳаракатлари натижасида етказилган зарарнинг ${num(formatPercent(data.damage.recovered, data.damage.total))} фоизи, яъни ${num(formatMoneyUzs(data.damage.recovered))} ${key('қопланган')}.`,
    );
  }

  // Jabrlanuvchilar
  const age = data.victimsAge;
  const dominant = dominantAgeRange(age);
  if (dominant) {
    add('heading', 'Кибержиноятдан жабрланганлар');
    body(
      `Мурожаатлар таҳлилига кўра, ${navy('кибержиноятдан жабрланган')} аҳолининг ${num('энг катта қисми')} ${key(dominant)} шахсларни ташкил этади.`,
    );
    const parts = AGE_GROUPS.map(
      (g) => `${num(formatCount(age[g.key]))} ${navy('нафари')} ${key(g.label)}`,
    );
    body(
      `Хусусан, ${p.within} жабрланган фуқароларнинг ${parts.slice(0, -1).join(', ')} ва ${parts[parts.length - 1]} шахсларни ташкил этади.`,
    );
  }

  const investigation = nonEmptyLines(data.investigationText);
  if (investigation.length > 0) {
    add('heading', 'Тергов йўналишида');
    investigation.forEach((l) => body(markNumbers(l)));
  }

  const apk = nonEmptyLines(data.apkText);
  if (apk.length > 0) {
    add('heading', 'АПК Қўриқчи иловасига уланиш ҳолати');
    apk.forEach((l) => body(markNumbers(l)));
  }

  add('greeting', 'Ҳурматли Вазирим!');
  nonEmptyLines(data.closingText).forEach((l) => body(markNumbers(l)));
  add('closing', 'Эътиборларингиз учун раҳмат.');
  add('closing', 'Маърузам тугади.');
  return out;
}

/* ------------------------------------------------------------------ */
/* DOCX                                                                */
/* ------------------------------------------------------------------ */

const FONT = 'Times New Roman';
const SIZE = 32; // 16 pt (namunadagi kabi)
const NOTE_SIZE = 28; // 14 pt — qavs ichidagi izohlar

/** Namunadagi ranglar */
const COLORS = {
  red: 'C00000',
  brightRed: 'FF0000',
  blue: '0070C0',
  navy: '002060',
  purple: '7030A0',
} as const;

const TONE_STYLE: Record<ReportTone, { color: string; italics?: boolean; size?: number }> = {
  num: { color: COLORS.red },
  key: { color: COLORS.blue },
  note: { color: COLORS.purple, italics: true, size: NOTE_SIZE },
  up: { color: COLORS.brightRed },
  down: { color: COLORS.blue },
  navy: { color: COLORS.navy },
};

/** Paragraf turi bo'yicha belgilanmagan matn rangi (undefined — qora). */
const KIND_COLOR: Partial<Record<ReportParagraphKind, string>> = {
  title: COLORS.navy,
  subtitle: COLORS.blue,
  greeting: COLORS.navy,
  heading: COLORS.red,
  closing: COLORS.navy,
};

function toRuns(p: ReportParagraph): TextRun[] {
  const base = KIND_COLOR[p.kind];
  return p.segments.map((seg) => {
    const style = seg.tone ? TONE_STYLE[seg.tone] : undefined;
    return new TextRun({
      text: seg.text,
      bold: true,
      font: FONT,
      size: style?.size ?? SIZE,
      italics: style?.italics,
      color: style?.color ?? base,
    });
  });
}

function toDocxParagraph(p: ReportParagraph): Paragraph {
  const children = toRuns(p);
  switch (p.kind) {
    case 'title':
    case 'subtitle':
      return new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { line: 276 },
        children,
      });
    case 'greeting':
      return new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { firstLine: 708 },
        spacing: { before: 120, line: 276 },
        children,
      });
    case 'heading':
      return new Paragraph({
        alignment: AlignmentType.RIGHT,
        spacing: { before: 240, after: 40, line: 276 },
        children,
      });
    case 'closing':
      return new Paragraph({
        alignment: AlignmentType.RIGHT,
        spacing: { before: 40, after: 40, line: 264 },
        children,
      });
    case 'bullet':
      return new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { firstLine: 567 },
        spacing: { before: 60, after: 20, line: 276 },
        children,
      });
    default:
      return new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { firstLine: 567 },
        spacing: { before: 120, after: 40, line: 288 },
        children,
      });
  }
}

export async function buildAnalyticalReportDocx(
  data: AnalyticalReportData,
  now = new Date(),
): Promise<Buffer> {
  const doc = new Document({
    creator: 'E-cyber',
    title: 'Таҳлилий маълумот',
    styles: { default: { document: { run: { font: FONT, size: SIZE } } } },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 993, right: 851, bottom: 851, left: 851 },
          },
        },
        children: buildAnalyticalReportParagraphs(data, now).map(toDocxParagraph),
      },
    ],
  });
  return Packer.toBuffer(doc);
}

/** Ro'yxatdan eng kattalarini oladi, qolganini "boshqa" ga yig'adi. */
export function splitTopItems(
  items: AnalyticalReportCountItem[],
  limit: number,
): { top: AnalyticalReportCountItem[]; rest: number } {
  const sorted = [...items].filter((i) => i.count > 0).sort((a, b) => b.count - a.count);
  return {
    top: sorted.slice(0, limit),
    rest: sorted.slice(limit).reduce((sum, i) => sum + i.count, 0),
  };
}
