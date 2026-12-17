/**
 * "Мурожаатлар" kunlik hisoboti (.docx): tizimdagi arizalardan, tanlangan sana bo'yicha.
 * Kirill yoki lotin alifbosida yig'iladi. Ma'lumotlar tizimda qanday bo'lsa shunday olinadi.
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  HighlightColor,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';

import {
  cyrillicToLatin,
  latinToCyrillic,
} from '../applications/documents/utils/transliterate.util';

export type ReportScript = 'krill' | 'lotin';

export interface AppealsReportRow {
  id: string;
  application_number: string | null;
  /** YYYY-MM-DD (Toshkent) */
  date: string | null;
  description: string | null;
  officer_notes: string | null;
  repeat_type: string | null;
  awareness: string | null;
  awareness_note: string | null;
  /** Hisobotda qaysi tuman ostida chiqishi (raqam prefiksi bo'yicha) */
  group_district: string | null;
  citizen_name: string | null;
  citizen_district: string | null;
  neighborhood: string | null;
  crime_title: string | null;
  crime_method: string | null;
  occupation: string | null;
  workplace: string | null;
  criminal_case_number: string | null;
  damage_uzs: number;
  /** Boshqa valyutadagi summalar: "500.00 USD" */
  damage_other: string | null;
}

const FONT = 'Cambria';
const SIZE = 28; // 14pt
const RED = 'FF0000';

const MONTHS_CYR = [
  'январь',
  'февраль',
  'март',
  'апрель',
  'май',
  'июнь',
  'июль',
  'август',
  'сентябрь',
  'октябрь',
  'ноябрь',
  'декабрь',
];

/**
 * Svodkadagi tumanlar tartibi (raqam prefiksi bo'yicha guruhlash).
 * Ro'yxatda yo'q tumanlar oxirida alifbo bo'yicha chiqadi.
 */
const DISTRICT_ORDER = [
  'QARSHI SH',
  'KOSON T',
  'MUBORAK T',
  'QARSHI T',
  'CHIROQCHI T',
  'KOKDALA T',
  'KASBI T',
  'MIRISHKOR T',
  'NISHON T',
  'GUZOR T',
  'DEHQONOBOD T',
  'QAMASHI T',
  'YAKKABOG T',
  'SHAHRISABZ T',
  'SHAHRISABZ SH',
  'KITOB T',
];

// ───────────────────────── matn yordamchilari ─────────────────────────

/** E-raqamdagi "Е" lotinda "Ye" bo'lib ketmasin */
function toLatin(s: string): string {
  return cyrillicToLatin(s).replace(/\bY[Ee](\s*[-–]\s*\d)/g, 'E$1');
}

/** Tizim qiymatini (lotin yoki krill) kerakli alifboga o'giradi */
export function toScript(text: string | null | undefined, script: ReportScript): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (script === 'lotin') return /[Ѐ-ӿ]/.test(t) ? toLatin(t) : t;
  return /[A-Za-z]/.test(t) ? latinToCyrillic(t) : t;
}

/** Hisobotning o'z matni (krillda yozilgan) */
function label(cyr: string, script: ReportScript): string {
  return script === 'krill' ? cyr : toLatin(cyr);
}

/** Taqqoslash kaliti: "Ko'kdala t." -> "KOKDALA T" */
export function districtKey(name: string | null | undefined): string {
  return toLatin(name || '')
    .toUpperCase()
    .replace(/['‘’ʻʼ`´.]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Qarshi sh." -> { base: 'Qarshi', city: true } */
function splitDistrictName(name: string): { base: string; city: boolean } {
  const m = /^(.*?)\s*(sh\.?|shahri|shahar|t\.?|tumani)$/i.exec(name.trim());
  if (!m) return { base: name.trim(), city: false };
  return { base: m[1].trim(), city: /^sh/i.test(m[2]) };
}

/** Guruh sarlavhasi: "ҚАРШИ ШАҲРИДА" / "KOSON TUMANIDA" */
export function districtHeading(name: string | null, script: ReportScript): string {
  if (!name) return label('ТУМАНИ КЎРСАТИЛМАГАН', script);
  const { base, city } = splitDistrictName(name);
  const text = `${toScript(base, 'krill')} ${city ? 'шаҳрида' : 'туманида'}`;
  return label(text, script).toUpperCase();
}

/** Yashash joyi: "Қарши шаҳар Хонтепа МФЙда" */
function residence(row: AppealsReportRow, script: ReportScript): string {
  const parts: string[] = [];
  if (row.citizen_district) {
    const { base, city } = splitDistrictName(row.citizen_district);
    parts.push(`${toScript(base, 'krill')} ${city ? 'шаҳар' : 'тумани'}`);
  }
  if (row.neighborhood) parts.push(toScript(row.neighborhood, 'krill'));
  if (parts.length === 0) return '';
  return label(`${parts.join(' ')}да`, script);
}

export function eNumber(applicationNumber: string | null): string {
  const m = /-0*(\d+)\s*$/.exec(applicationNumber || '');
  return m ? `Е-${m[1]}` : 'Е-?';
}

export function formatDamage(amount: number): string {
  return amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function isCrimeApplication(row: AppealsReportRow): boolean {
  const k = districtKey(row.crime_title);
  return k !== '' && k !== 'BOSHQA';
}

// ───────────────────────── docx elementlari ─────────────────────────

interface RunOpts {
  bold?: boolean;
  italics?: boolean;
  color?: string;
  highlight?: boolean;
}

function runs(text: string, o: RunOpts = {}): TextRun[] {
  return text.split('\n').map(
    (line, idx) =>
      new TextRun({
        text: line,
        font: FONT,
        size: SIZE,
        bold: o.bold,
        italics: o.italics,
        color: o.color,
        highlight: o.highlight ? HighlightColor.YELLOW : undefined,
        break: idx > 0 ? 1 : undefined,
      }),
  );
}

function fieldLine(name: string, value: string, script: ReportScript, color?: string): Paragraph {
  return new Paragraph({
    indent: { left: 1440 },
    spacing: { after: 0 },
    children: [
      ...runs(`${label(name, script)}:  `, { bold: true, italics: true, color }),
      ...runs(value, { italics: true, color }),
    ],
  });
}

function cell(text: string, width: number, color?: string): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    children: [new Paragraph({ children: runs(text || '—', { color }) })],
  });
}

function countLines(map: Map<string, number>, script: ReportScript): string {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${toScript(k, script)} – ${n} ${label('та', script)}`)
    .join('\n');
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) || 0) + 1);
}

/** Bitta ariza: svodka uslubidagi paragraf + ostidagi tizim maydonlari */
function applicationParagraphs(row: AppealsReportRow, script: ReportScript): Paragraph[] {
  const empty = label('киритилмаган', script);
  const lead: TextRun[] = [...runs(label(eNumber(row.application_number), script), { bold: true })];

  const intro: string[] = [];
  if (row.date) {
    const [y, mo, d] = row.date.split('-').map(Number);
    intro.push(label(`${y} йил ${d} ${MONTHS_CYR[mo - 1]} куни тушган хабарга кўра,`, script));
  }
  lead.push(...runs(`. ${intro.join(' ')}`));
  const place = residence(row, script);
  if (place) {
    lead.push(...runs(` ${place}`, { bold: true }));
    lead.push(...runs(` ${label('яшовчи', script)} `));
  } else {
    lead.push(...runs(' '));
  }
  lead.push(...runs(toScript(row.citizen_name, script) || empty, { bold: true, highlight: true }));
  lead.push(...runs(` ${label('мурожаатида', script)}, `));
  let description = toScript(row.description, script);
  if (description && !/[.!?]$/.test(description)) description += '.';
  lead.push(...runs(description || label('мазмуни киритилмаган.', script)));
  lead.push(...runs(` (${row.application_number || ''})`, { italics: true }));

  const out: Paragraph[] = [
    new Paragraph({
      indent: { firstLine: 567 },
      alignment: AlignmentType.JUSTIFIED,
      spacing: { before: 120, after: 0 },
      children: lead,
    }),
  ];

  const damage = formatDamage(row.damage_uzs) + (row.damage_other ? ` + ${row.damage_other}` : '');
  out.push(fieldLine('Моддий зарар', damage, script, RED));
  out.push(fieldLine('Содир этиш усули', toScript(row.crime_method, script) || empty, script));
  out.push(fieldLine('Касби', toScript(row.occupation, script) || empty, script));
  if (row.workplace) out.push(fieldLine('Иш жойи', toScript(row.workplace, script), script));
  if (row.officer_notes?.trim()) {
    out.push(fieldLine('Изоҳ', toScript(row.officer_notes, script), script));
  }
  if (row.criminal_case_number) {
    out.push(fieldLine('Жиноят иши', row.criminal_case_number, script));
  }
  const awareness = [row.awareness, row.awareness_note]
    .map((v) => (v || '').trim())
    .filter(Boolean)
    .join('. ');
  out.push(fieldLine('Тарғибот', toScript(awareness, script) || empty, script));
  return out;
}

export function groupRows(rows: AppealsReportRow[]): Array<[string | null, AppealsReportRow[]]> {
  const groups = new Map<string | null, AppealsReportRow[]>();
  for (const r of rows) {
    const k = r.group_district;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const rank = (name: string | null) => {
    if (!name) return Number.MAX_SAFE_INTEGER;
    const i = DISTRICT_ORDER.indexOf(districtKey(name));
    return i < 0 ? DISTRICT_ORDER.length : i;
  };
  return [...groups.entries()].sort(
    (a, b) => rank(a[0]) - rank(b[0]) || (a[0] || '').localeCompare(b[0] || ''),
  );
}

export function buildAppealsReportDocument(
  rows: AppealsReportRow[],
  date: string,
  script: ReportScript,
): Document {
  const ta = label('та', script);

  // Tepadagi jadval: tizimdagi modda / usul / takroriylik bo'yicha
  const crime = new Map<string, number>();
  const noCrime = new Map<string, number>();
  const crimeTitles = new Set<string>();
  let crimeTotal = 0;
  for (const r of rows) {
    if (isCrimeApplication(r)) {
      crimeTotal += 1;
      crimeTitles.add(r.crime_title as string);
      bump(crime, r.crime_method || 'Усул киритилмаган');
    } else if (r.repeat_type === 'REPEAT') {
      bump(noCrime, 'Такрорий');
    } else {
      bump(noCrime, r.crime_method || 'Усул киритилмаган');
    }
  }
  const noCrimeTotal = rows.length - crimeTotal;
  const crimeNames = [...crimeTitles]
    .sort()
    .map((t) => toScript(t, script))
    .join(', ');

  const children: Array<Paragraph | Table> = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: runs(
        `${label('АХБОРОТ ТЕХНОЛОГИЯЛАРИ ОРҚАЛИ СОДИР ЭТИЛГАН ЖИНОЯТ БЎЙИЧА МУРОЖААТЛАР', script)} – ${rows.length} ${ta}.`,
        { bold: true },
      ),
    }),
    new Paragraph({
      alignment: AlignmentType.RIGHT,
      children: runs(`${date.split('-').reverse().join('.')} ${label('йил', script)}`, {
        bold: true,
      }),
    }),
  ];

  const widths = [4672, 4673];
  const border = { style: BorderStyle.SINGLE, size: 4, color: '000000' };
  children.push(
    new Table({
      width: { size: 9345, type: WidthType.DXA },
      columnWidths: widths,
      layout: TableLayoutType.FIXED,
      borders: {
        top: border,
        bottom: border,
        left: border,
        right: border,
        insideHorizontal: border,
        insideVertical: border,
      },
      rows: [
        new TableRow({
          children: [
            cell(
              `${label('Банк пластик картасидан пулларни ўзлаштирилиши', script)}${crimeNames ? ` (${crimeNames})` : ''} ${label('билан боғлиқ', script)} – ${crimeTotal} ${ta}`,
              widths[0],
            ),
            cell(countLines(crime, script), widths[1]),
          ],
        }),
        new TableRow({
          children: [
            cell(
              `${label('Банк пластик картасидан пулларни ўзлаштирилишида жиноят ҳолати мавжуд бўлмаган', script)} – ${noCrimeTotal} ${ta}`,
              widths[0],
            ),
            cell(countLines(noCrime, script), widths[1]),
          ],
        }),
      ],
    }),
  );

  if (rows.length === 0) {
    children.push(
      new Paragraph({
        spacing: { before: 240 },
        children: runs(label('Ушбу санада тизимда ариза қайд этилмаган.', script), {
          italics: true,
        }),
      }),
    );
  }

  for (const [district, list] of groupRows(rows)) {
    children.push(
      new Paragraph({
        indent: { firstLine: 567 },
        spacing: { before: 240, after: 0 },
        children: runs(`${districtHeading(district, script)} – ${list.length} ${ta}.`, {
          bold: true,
        }),
      }),
    );
    for (const r of list) children.push(...applicationParagraphs(r, script));
  }

  return new Document({
    creator: 'E-cyber',
    title: label('Мурожаатлар', script),
    styles: { default: { document: { run: { font: FONT, size: SIZE } } } },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 709, right: 850, bottom: 709, left: 1701 },
          },
        },
        children,
      },
    ],
  });
}

export function buildAppealsReportDocx(
  rows: AppealsReportRow[],
  date: string,
  script: ReportScript,
): Promise<Buffer> {
  return Packer.toBuffer(buildAppealsReportDocument(rows, date, script));
}
