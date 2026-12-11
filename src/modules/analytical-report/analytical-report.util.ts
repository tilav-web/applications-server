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
/* Matn tuzish                                                         */
/* ------------------------------------------------------------------ */

export type ReportParagraphKind = 'title' | 'greeting' | 'body' | 'heading' | 'bullet' | 'closing';

export interface ReportParagraph {
  kind: ReportParagraphKind;
  text: string;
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

export function buildAnalyticalReportParagraphs(
  data: AnalyticalReportData,
  now = new Date(),
): ReportParagraph[] {
  const p = buildPeriodPhrases(data.startDate, data.endDate, now);
  const out: ReportParagraph[] = [];
  const body = (text: string) => out.push({ kind: 'body', text });

  out.push({
    kind: 'title',
    text: `Қашқадарё вилоятида ${p.during} содир этилган ахборот технологиялари соҳасидаги жиноятлар аҳволи юзасидан`,
  });
  out.push({ kind: 'title', text: 'Т А Ҳ Л И Л И Й   М А Ъ Л У М О Т' });
  out.push({ kind: 'greeting', text: 'Ассалому алайкум' });
  out.push({ kind: 'greeting', text: 'Ҳурматли Вазирим!' });
  body(
    'Бугунги кунда кибермаконда юзага келаётган таҳдидлар, фуқароларнинг молиявий манфаатларига қаратилган тажовузлар ва фирибгарликнинг янги усуллари ушбу турдаги жиноятларнинг олдини олиш ҳамда уларга қарши курашиш борасида ишларни янги босқичга олиб чиқишни тақозо этмоқда.',
  );

  // Murojaatlar
  const apps = data.applications;
  if (apps.prevTotal > 0) {
    const c = changePhrase(apps.prevTotal, apps.total);
    body(
      `${capitalize(p.resultOf)} ахборот технологиялари соҳасидаги жиноий ҳолатлар билан боғлиқ ${formatCount(apps.total)} та мурожаат (${formatCount(apps.prevTotal)}/${formatCount(apps.total)}) келиб тушиб, ${c.diff} тага ёки ${c.pct} фоизга ${c.verb}.`,
    );
  } else {
    body(
      `${capitalize(p.resultOf)} ахборот технологиялари соҳасидаги жиноий ҳолатлар билан боғлиқ ${formatCount(apps.total)} та мурожаат келиб тушган.`,
    );
  }
  if (apps.repeat > 0) {
    body(
      `Келиб тушган мурожаатларнинг ${formatCount(apps.repeat)} таси ёки ${formatPercent(apps.repeat, apps.total)} фоизи такрорий.`,
    );
  }
  const districts = apps.topDistricts.filter((d) => d.count > 0);
  if (districts.length > 0) {
    body(
      `Мурожаатларнинг ҳудудлар кесимидаги асосий қисми ${districts
        .map((d) => `${d.label} (${formatCount(d.count)} та)`)
        .join(', ')} ҳиссасига тўғри келади.`,
    );
  }

  // Jinoyatlar
  const crimes = data.crimes;
  if (crimes.prevTotal > 0) {
    const c = changePhrase(crimes.prevTotal, crimes.total);
    body(
      `${capitalize(p.within)} вилоят ҳудудида Ахборот технологиялари соҳасида ${formatCount(crimes.total)} та жиноят қайд этилиб, ўтган йилга нисбатан ${c.diff} тага (${formatCount(crimes.prevTotal)}/${formatCount(crimes.total)}) ${c.verb}.`,
    );
  } else {
    body(
      `${capitalize(p.within)} вилоят ҳудудида Ахборот технологиялари соҳасида ${formatCount(crimes.total)} та жиноят қайд этилган.`,
    );
  }
  if (crimes.total > 0) {
    body(
      `Жиноят турлари кесимида, жами кибержиноятларнинг ${formatPercent(crimes.theft, crimes.total)} фоизи ёки ${formatCount(crimes.theft)} таси ўғирлик, ${formatPercent(crimes.fraud, crimes.total)} фоизи ёки ${formatCount(crimes.fraud)} таси фирибгарлик жиноятларни ташкил этмоқда.`,
    );
    const others = crimes.otherArticles
      .filter((a) => a.count > 0)
      .map(
        (a) =>
          `${formatCount(a.count)} таси ёки ${formatPercent(a.count, crimes.total)} фоизи ${a.label}`,
      );
    if (others.length > 0 || crimes.otherRest > 0) {
      const rest =
        crimes.otherRest > 0 ? `${formatCount(crimes.otherRest)} та бошқа АТС жиноятларини` : '';
      const parts = [...others];
      body(
        `Бундан ташқари, ${parts.join(', ')}${parts.length > 0 && rest ? ', ' : ''}${rest} ташкил қилади.`,
      );
    }
  }

  // Usullar
  const methods = data.methods.filter((m) => m.count > 0);
  if (methods.length > 0 || data.methodsOther > 0) {
    body(
      'Шунингдек, келиб тушган мурожаатлар таҳлили асосида содир этилган жиноятларнинг усуллари ўрганилганда,',
    );
    for (const m of methods) {
      out.push({ kind: 'bullet', text: `– ${formatCount(m.count)} таси ${m.label};` });
    }
    if (data.methodsOther > 0) {
      out.push({
        kind: 'bullet',
        text: `– ${formatCount(data.methodsOther)} таси бошқа турдаги усулларга тўғри келган.`,
      });
    }
  }

  // Fosh etish
  out.push({ kind: 'heading', text: 'Фош этиш йўналиши' });
  body(
    data.solved.ic !== null && data.solved.ic !== undefined
      ? `${p.shortResult} ${formatCount(data.solved.operative)} та (оператив) жиноят фош этилган бўлса, ИЦ ҳисоботига кўра бу кўрсатгич ${formatCount(data.solved.ic)} тани ташкил этмоқда.`
      : `${p.shortResult} ${formatCount(data.solved.operative)} та (оператив) жиноят фош этилган.`,
  );

  // Zarar
  const hasRecovered =
    data.damage.recovered !== null &&
    data.damage.recovered !== undefined &&
    data.damage.recovered > 0;
  out.push({
    kind: 'heading',
    text: hasRecovered ? 'Етказилган ва қопланган зарар' : 'Етказилган зарар',
  });
  body(
    `Қашқадарёда ${p.short} содир этилган кибержиноятлар натижасида фуқароларга ${formatMoneyUzs(data.damage.total)} моддий зарар етказилган.`,
  );
  if (hasRecovered && data.damage.recovered) {
    body(
      `Ўтказилган терговга қадар текширув ва тергов ҳаракатлари натижасида етказилган зарарнинг ${formatPercent(data.damage.recovered, data.damage.total)} фоизи, яъни ${formatMoneyUzs(data.damage.recovered)} қопланган.`,
    );
  }

  // Jabrlanuvchilar
  const age = data.victimsAge;
  const dominant = dominantAgeRange(age);
  if (dominant) {
    out.push({ kind: 'heading', text: 'Кибержиноятдан жабрланганлар' });
    body(
      `Мурожаатлар таҳлилига кўра, кибержиноятдан жабрланган аҳолининг энг катта қисми ${dominant} шахсларни ташкил этади.`,
    );
    const parts = AGE_GROUPS.map((g) => `${formatCount(age[g.key])} нафари ${g.label}`);
    body(
      `Хусусан, ${p.within} жабрланган фуқароларнинг ${parts.slice(0, -1).join(', ')} ва ${parts[parts.length - 1]} шахсларни ташкил этади.`,
    );
  }

  const investigation = nonEmptyLines(data.investigationText);
  if (investigation.length > 0) {
    out.push({ kind: 'heading', text: 'Тергов йўналишида' });
    investigation.forEach(body);
  }

  const apk = nonEmptyLines(data.apkText);
  if (apk.length > 0) {
    out.push({ kind: 'heading', text: 'АПК Қўриқчи иловасига уланиш ҳолати' });
    apk.forEach(body);
  }

  out.push({ kind: 'greeting', text: 'Ҳурматли Вазирим!' });
  nonEmptyLines(data.closingText).forEach(body);
  out.push({ kind: 'closing', text: 'Эътиборларингиз учун раҳмат.' });
  out.push({ kind: 'closing', text: 'Маърузам тугади.' });
  return out;
}

/* ------------------------------------------------------------------ */
/* DOCX                                                                */
/* ------------------------------------------------------------------ */

const FONT = 'Times New Roman';
const SIZE = 32; // 16 pt (namunadagi kabi)

function toDocxParagraph(p: ReportParagraph): Paragraph {
  const run = new TextRun({ text: p.text, bold: true, font: FONT, size: SIZE });
  switch (p.kind) {
    case 'title':
      return new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { line: 276 },
        children: [run],
      });
    case 'greeting':
      return new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { firstLine: 708 },
        spacing: { before: 120, line: 276 },
        children: [run],
      });
    case 'heading':
      return new Paragraph({
        alignment: AlignmentType.RIGHT,
        spacing: { before: 240, after: 40, line: 276 },
        children: [run],
      });
    case 'closing':
      return new Paragraph({
        alignment: AlignmentType.RIGHT,
        spacing: { before: 40, after: 40, line: 264 },
        children: [run],
      });
    case 'bullet':
      return new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { firstLine: 567 },
        spacing: { before: 60, after: 20, line: 276 },
        children: [run],
      });
    default:
      return new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { firstLine: 567 },
        spacing: { before: 120, after: 40, line: 288 },
        children: [run],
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
