/**
 * Viloyat svodkasini (АСОСИЙ .docx) kengaytirish:
 * "АХБОРОТ ТЕХНОЛОГИЯЛАРИ ОРҚАЛИ СОДИР ЭТИЛГАН ЖИНОЯТ БЎЙИЧА МУРОЖААТЛАР" bo'limidagi har bir
 * E-raqamni tizimdagi aniq arizaga bog'lab, paragraf ostiga ariza maydonlarini qo'shadi
 * ("16.12.2026 Мурожаатлар" namunasidagi kabi).
 *
 * Hujjatning qolgan qismi bayt darajasida o'zgarmaydi: yangi paragraflar asl XML'ga
 * kerakli joyga qo'yiladi. Lotin varianti uchun barcha `<w:t>` matnlari o'giriladi.
 */
import { formatDamage, type ReportScript, toScript } from '../appeals-report/appeals-report.util';
import { cyrillicToLatin } from '../applications/documents/utils/transliterate.util';

// ───────────────────────── XML yordamchilari ─────────────────────────

export function decodeXml(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m) => {
    const named: Record<string, string> = {
      '&lt;': '<',
      '&gt;': '>',
      '&amp;': '&',
      '&quot;': '"',
      '&apos;': "'",
    };
    if (named[m]) return named[m];
    const hex = /^&#x/i.test(m);
    const code = parseInt(m.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : m;
  });
}

export function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface BodyBlock {
  tag: string;
  /** document.xml ichidagi boshlanish/tugash (absolyut) */
  start: number;
  end: number;
  text: string;
}

/** Blok matni: `<w:t>` lar; tab -> bo'sh joy; br va paragraf chegarasi -> yangi qator */
export function blockText(xml: string): string {
  const out: string[] = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<\/w:p>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    if (m[1] !== undefined) out.push(decodeXml(m[1]));
    else if (m[0] === '<w:tab/>') out.push(' ');
    else out.push('\n');
  }
  return out.join('').replace(/\n+$/, '');
}

/** `<w:body>` ning yuqori darajadagi elementlari (paragraf, jadval, ...) */
export function bodyBlocks(xml: string): BodyBlock[] {
  const open = /<w:body(?:\s[^>]*)?>/.exec(xml);
  const close = xml.lastIndexOf('</w:body>');
  if (!open || close < 0) throw new Error('word/document.xml ichida <w:body> topilmadi');
  const from = open.index + open[0].length;

  const blocks: BodyBlock[] = [];
  const tagRe = /<(\/?)([A-Za-z0-9]+:[A-Za-z0-9]+)(?:\s[^>]*?)?(\/?)>/g;
  tagRe.lastIndex = from;
  let depth = 0;
  let start = -1;
  let tag = '';
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml)) && m.index < close) {
    const [full, closing, name, selfClosing] = m;
    if (depth === 0) {
      if (closing) continue;
      if (selfClosing) {
        blocks.push({ tag: name, start: m.index, end: m.index + full.length, text: '' });
        continue;
      }
      start = m.index;
      tag = name;
      depth = 1;
      continue;
    }
    if (name !== tag || selfClosing) continue;
    depth += closing ? -1 : 1;
    if (depth === 0) {
      const end = m.index + full.length;
      blocks.push({ tag, start, end, text: tag === 'w:p' ? blockText(xml.slice(start, end)) : '' });
    }
  }
  return blocks;
}

// ───────────────────────── bo'limni ajratish ─────────────────────────

/** Taqqoslash kaliti: lotin, katta harf, apostrofsiz, bitta bo'shliq */
export function latinKey(s: string): string {
  return cyrillicToLatin(s || '')
    .toUpperCase()
    .replace(/['‘’ʻʼ`´]/g, '')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const SECTION_HEAD_RE = /^AXBOROT TEXNOLOGIYALARI ORQALI SODIR ETILGAN JINOYAT BOYICHA MUROJAAT/;
const DISTRICT_HEAD_RE =
  /^([A-Z ]+?)\s+(TUMANIDA|TUMANI|TUMAN|SHAHRIDA|SHAHRI|SHAHAR)\s*-\s*(\d+)\s*TA\.?$/;
const COUNTED_HEAD_RE = /^[A-Z0-9 ,()."-]+-\s*\d+\s*TA\.?$/;
const SECTION_END_RE = /^(OR\.|NAZORAT\b|MUHOKAMA\b)/;
const E_NUMBER_RE = /^\s*[ЕE]\s*[-–]\s*(\d{2,6})[\s.,;]*/;

export interface SvodkaEntry {
  /** Paragrafdagi E-raqamlar (bitta paragrafda bir nechtasi bo'lishi mumkin) */
  numbers: string[];
  /** 'QARSHI SH' | 'KOSON T' ... */
  districtKey: string;
  text: string;
  /** Maydonlar shu blokdan keyin qo'yiladi */
  lastBlock: BodyBlock;
}

export interface SvodkaItSection {
  /** Bo'lim sarlavhasi ("АХБОРОТ ... МУРОЖААТЛАР – 25 та.") */
  heading: BodyBlock;
  declared: number | null;
  entries: SvodkaEntry[];
}

export function districtKeyOf(base: string, kind: string): string {
  return `${base.trim()} ${/^SHAH/.test(kind) ? 'SH' : 'T'}`;
}

/** Tizimdagi tuman nomidan kalit: "Qarshi sh." -> "QARSHI SH", "G'uzor t." -> "GUZOR T" */
export function districtKeyFromName(name: string): string {
  const k = latinKey(name).replace(/\./g, '').trim();
  const m = /^(.+?)\s+(SH|T|SHAHRI|SHAHAR|TUMANI)$/.exec(k);
  return m ? districtKeyOf(m[1], m[2].startsWith('SH') ? 'SHAH' : 'TUMAN') : k;
}

export function parseItSection(blocks: BodyBlock[]): SvodkaItSection | null {
  let i = blocks.findIndex((b) => b.tag === 'w:p' && SECTION_HEAD_RE.test(latinKey(b.text)));
  if (i < 0) return null;
  const declared = /-\s*(\d+)\s*TA\.?$/.exec(latinKey(blocks[i].text));
  const section: SvodkaItSection = {
    heading: blocks[i],
    declared: declared ? Number(declared[1]) : null,
    entries: [],
  };

  let district: string | null = null;
  let entry: SvodkaEntry | null = null;
  for (i += 1; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.tag !== 'w:p') continue;
    const key = latinKey(b.text);
    if (!key) continue;
    if (SECTION_END_RE.test(key)) break;

    const d = DISTRICT_HEAD_RE.exec(key);
    if (d) {
      district = districtKeyOf(d[1], d[2]);
      entry = null;
      continue;
    }
    // Boshqa sanalgan sarlavha ("БОҒЛИҚ МУРОЖААТЛАР – 32 та") -> bo'lim tugadi
    if (COUNTED_HEAD_RE.test(key) && !E_NUMBER_RE.test(b.text)) break;

    const numbers: string[] = [];
    let rest = b.text;
    let m: RegExpExecArray | null;
    while ((m = E_NUMBER_RE.exec(rest))) {
      numbers.push(String(Number(m[1])));
      rest = rest.slice(m[0].length);
    }
    if (numbers.length > 0 && district) {
      entry = { numbers, districtKey: district, text: b.text, lastBlock: b };
      section.entries.push(entry);
    } else if (entry) {
      entry.text += `\n${b.text}`;
      entry.lastBlock = b;
    }
  }
  return section;
}

// ───────────────────────── arizani aniqlash ─────────────────────────

export interface EnrichCandidate {
  application_number: string;
  prefix: string;
  /** Raqamning oxirgi qismi, boshidagi nollarsiz */
  number: string;
  citizen_name: string | null;
  cards: string[];
  crime_method: string | null;
  /** Jinoyat turi (Firibgarlik, O'g'rilik, Boshqa) — hisobot jadvali uchun */
  crime_title: string | null;
  repeat_type: string | null;
  occupation: string | null;
  workplace: string | null;
  officer_notes: string | null;
  awareness: string | null;
  awareness_note: string | null;
  damage_uzs: number;
  damage_other: string | null;
}

export type MatchStatus = 'MATCHED' | 'NAME_MISMATCH' | 'OTHER_DISTRICT' | 'NOT_FOUND';

export interface NumberMatch {
  number: string;
  status: MatchStatus;
  application: EnrichCandidate | null;
}

/**
 * F.I.Sh. solishtirish uchun so'zlar: imlo farqlari bir xil ko'rinishga keltiriladi
 * (Тўраева / Тураева / Turaeva, Мухриддин / Муҳриддин, Қодирова / Кодирова).
 */
function words(s: string): string[] {
  return latinKey(s)
    .replace(/[^A-Z ]/g, ' ')
    .replace(/Y([AEOU])/g, '$1')
    .replace(/O/g, 'U')
    .replace(/X/g, 'H')
    .replace(/Q/g, 'K')
    .split(' ')
    .filter((t) => t.length >= 2);
}

/** Levenshtein asosidagi o'xshashlik (0..1) */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_v, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

/** Fuqaroning familiyasi va ismi svodka matnida uchraydimi (imlo farqlariga chidamli) */
export function nameAppearsIn(citizenName: string | null, text: string): boolean {
  const name = words(citizenName || '').slice(0, 2);
  if (name.length < 2) return false;
  const textWords = words(text);
  return name.every((n) => textWords.some((w) => similarity(n, w) >= 0.8));
}

export function extractCards(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<!\d)(\d{4}[ .]?\d{4}[ .]?\d{4}[ .]?\d{4})(?!\d)/g)) {
    out.add(m[1].replace(/\D/g, ''));
  }
  return [...out];
}

/**
 * Raqamga mos ariza: prefiks (svodkadagi tuman) + F.I.Sh. yoki karta tasdiqlashi kerak.
 * Bitta raqam turli tumanlarda takrorlanadi, shuning uchun faqat raqamning o'zi yetmaydi.
 */
export function matchNumber(
  number: string,
  entryText: string,
  candidates: EnrichCandidate[],
  expectedPrefixes: Set<string>,
): NumberMatch {
  const own = candidates.filter((c) => c.number === number);
  if (own.length === 0) return { number, status: 'NOT_FOUND', application: null };

  const cards = new Set(extractCards(entryText));
  const scored = own
    .map((c) => {
      const prefix = expectedPrefixes.has(c.prefix);
      const name = nameAppearsIn(c.citizen_name, entryText);
      const card = c.cards.some((x) => cards.has(x));
      return {
        c,
        prefix,
        confirmed: name || card,
        score: (prefix ? 2 : 0) + (name || card ? 1 : 0),
      };
    })
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  if (top.prefix && top.confirmed) return { number, status: 'MATCHED', application: top.c };
  if (top.prefix) return { number, status: 'NAME_MISMATCH', application: top.c };
  if (top.confirmed) return { number, status: 'OTHER_DISTRICT', application: top.c };
  return { number, status: 'NOT_FOUND', application: null };
}

// ───────────────────────── qo'shiladigan paragraflar ─────────────────────────

/** Hujjatdan shrift aniqlanmasa ishlatiladigan standart ("Мурожаатлар" namunasi) */
const FONT = 'Cambria';
const SIZE = 28; // 14pt

export interface FontSpec {
  font: string;
  /** Yarim punktlarda (25 = 12.5pt) */
  size: number;
}

const DEFAULT_FONT: FontSpec = { font: FONT, size: SIZE };

function mostCommon(values: string[]): string | undefined {
  const count = new Map<string, number>();
  for (const v of values) count.set(v, (count.get(v) || 0) + 1);
  let best: string | undefined;
  let n = 0;
  for (const [v, c] of count) {
    if (c > n) {
      best = v;
      n = c;
    }
  }
  return best;
}

/**
 * Svodka bo'limidagi asosiy matn shrifti va o'lchami (eng ko'p uchraydigan).
 * Qo'shilgan maydonlar atrofidagi matn bilan bir xil ko'rinishi uchun.
 */
export function detectFont(xml: string): FontSpec {
  const fonts = [...xml.matchAll(/<w:rFonts\b[^>]*\bw:ascii="([^"]+)"/g)].map((m) => m[1]);
  const sizes = [...xml.matchAll(/<w:sz w:val="(\d+)"/g)].map((m) => m[1]);
  const font = mostCommon(fonts);
  const size = Number(mostCommon(sizes));
  return {
    font: font || DEFAULT_FONT.font,
    size: Number.isFinite(size) && size > 0 ? size : DEFAULT_FONT.size,
  };
}

/** `run()` yaratgan standart shrift/o'lchamni hujjatnikiga almashtiradi */
function applyFont(xml: string, f: FontSpec): string {
  if (f.font === FONT && f.size === SIZE) return xml;
  const font = escapeXml(f.font);
  return xml
    .replace(
      /<w:rFonts w:ascii="Cambria" w:eastAsia="Cambria" w:hAnsi="Cambria" w:cs="Cambria"\/>/g,
      `<w:rFonts w:ascii="${font}" w:eastAsia="${font}" w:hAnsi="${font}" w:cs="${font}"/>`,
    )
    .replace(
      new RegExp(`<w:sz w:val="${SIZE}"/><w:szCs w:val="${SIZE}"/>`, 'g'),
      `<w:sz w:val="${f.size}"/><w:szCs w:val="${f.size}"/>`,
    );
}

interface RunOpts {
  bold?: boolean;
  italic?: boolean;
  color?: string;
  highlight?: boolean;
}

function run(text: string, o: RunOpts = {}): string {
  const rPr =
    `<w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="${FONT}"/>` +
    (o.bold ? '<w:b/>' : '') +
    (o.italic ? '<w:i/>' : '') +
    (o.color ? `<w:color w:val="${o.color}"/>` : '') +
    `<w:sz w:val="${SIZE}"/><w:szCs w:val="${SIZE}"/>` +
    (o.highlight ? '<w:highlight w:val="yellow"/>' : '');
  return `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function para(runs: string): string {
  return `<w:p><w:pPr><w:spacing w:after="0"/><w:ind w:left="1440"/></w:pPr>${runs}</w:p>`;
}

/** Krill yorliq -> kerakli alifbo */
function label(cyr: string, script: ReportScript): string {
  return script === 'krill' ? cyr : toScript(cyr, 'lotin');
}

function fieldLine(name: string, value: string, script: ReportScript, color?: string): string {
  return para(
    run(`${label(name, script)}:  `, { bold: true, italic: true, color }) +
      run(value, { italic: true, color }),
  );
}

/** Bitta E-raqam uchun qo'shiladigan paragraflar (namunadagi tartibda) */
export function fieldParagraphs(m: NumberMatch, withNumber: boolean, script: ReportScript): string {
  const head = withNumber ? `Е-${m.number}: ` : '';
  const warn = { bold: true, italic: true, color: 'FF0000', highlight: true };
  const a = m.application;

  if (m.status === 'NOT_FOUND' || !a) {
    return para(run(label(`${head}Тизимда ариза топилмади`, script), warn));
  }
  if (m.status === 'NAME_MISMATCH') {
    return para(
      run(
        `${label(`${head}Тизимдаги ариза`, script)} ${a.application_number} ${label('бошқа фуқарога тегишли:', script)} ${toScript(a.citizen_name, script)}`,
        warn,
      ),
    );
  }

  const empty = label('киритилмаган', script);
  const out: string[] = [];
  if (withNumber || m.status === 'OTHER_DISTRICT') {
    const note = m.status === 'OTHER_DISTRICT' ? label(' (бошқа туман рақами)', script) : '';
    out.push(
      para(
        run(`${withNumber ? `Е-${m.number} → ` : ''}${a.application_number}${note}`, {
          bold: true,
          italic: true,
          highlight: m.status === 'OTHER_DISTRICT',
        }),
      ),
    );
  }
  const damage = formatDamage(a.damage_uzs) + (a.damage_other ? ` + ${a.damage_other}` : '');
  out.push(fieldLine('Моддий зарар', damage, script, 'FF0000'));
  out.push(fieldLine('Содир этиш усули', toScript(a.crime_method, script) || empty, script));
  out.push(fieldLine('Касби', toScript(a.occupation, script) || empty, script));
  if (a.workplace) out.push(fieldLine('Иш жойи', toScript(a.workplace, script), script));
  if (a.officer_notes?.trim()) {
    out.push(fieldLine('Изоҳ', toScript(a.officer_notes, script), script));
  }
  const awareness = [a.awareness, a.awareness_note]
    .map((v) => (v || '').trim())
    .filter(Boolean)
    .join('. ');
  out.push(fieldLine('Тарғибот', toScript(awareness, script) || empty, script));
  return out.join('');
}

// ───────────────────────── yig'ish ─────────────────────────

export interface EnrichStats {
  /** Bo'limdagi E-raqamlar soni */
  total: number;
  matched: number;
  nameMismatch: number;
  notFound: number;
}

/** Asl XML'ga paragraflarni qo'yadi (orqadan oldinga, ofsetlar buzilmasligi uchun) */
export function insertAfterBlocks(
  xml: string,
  inserts: Array<{ at: number; xml: string }>,
): string {
  let out = xml;
  for (const ins of [...inserts].sort((a, b) => b.at - a.at)) {
    out = out.slice(0, ins.at) + ins.xml + out.slice(ins.at);
  }
  return out;
}

/** Matnni lotinga o'giradi; bo'sh joylar aynan saqlanadi. E-raqamdagi "Е" "Ye" bo'lmaydi. */
export function toLatinExact(s: string): string {
  if (!/[Ѐ-ӿ]/.test(s)) return s;
  return cyrillicToLatin(s).replace(/\bY[Ee](\s*[-–]\s*\d)/g, 'E$1');
}

/** Barcha `<w:t>` matnlarini lotinga o'giradi (formatlash va bo'sh joylar saqlanadi) */
export function convertTextsToLatin(xml: string): string {
  return xml.replace(
    /(<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t>)/g,
    (_m, open: string, text: string, close: string) =>
      `${open}${escapeXml(toLatinExact(decodeXml(text)))}${close}`,
  );
}

function statsOf(matches: Map<SvodkaEntry, NumberMatch[]>): EnrichStats {
  const all = [...matches.values()].flat();
  return {
    total: all.length,
    matched: all.filter((m) => m.status === 'MATCHED' || m.status === 'OTHER_DISTRICT').length,
    nameMismatch: all.filter((m) => m.status === 'NAME_MISMATCH').length,
    notFound: all.filter((m) => m.status === 'NOT_FOUND').length,
  };
}

/** IT murojaatlari bo'limining asl XML'i (sarlavhadan oxirgi arizagacha) */
function sectionSlice(xml: string, section: SvodkaItSection): string {
  const to = section.entries.length
    ? section.entries[section.entries.length - 1].lastBlock.end
    : section.heading.end;
  return xml.slice(section.heading.start, to);
}

function fieldInserts(
  section: SvodkaItSection,
  matches: Map<SvodkaEntry, NumberMatch[]>,
  script: ReportScript,
  font: FontSpec,
): Array<{ at: number; xml: string }> {
  return section.entries.map((e) => {
    const ms = matches.get(e) || [];
    return {
      at: e.lastBlock.end,
      xml: applyFont(ms.map((m) => fieldParagraphs(m, ms.length > 1, script)).join(''), font),
    };
  });
}

/** To'liq svodka: hujjat o'zgarmaydi, faqat IT murojaatlari ostiga maydonlar qo'shiladi */
export function enrichDocumentXml(
  xml: string,
  section: SvodkaItSection,
  matches: Map<SvodkaEntry, NumberMatch[]>,
  script: ReportScript,
): { xml: string; stats: EnrichStats } {
  const font = detectFont(sectionSlice(xml, section));
  let out = insertAfterBlocks(xml, fieldInserts(section, matches, script, font));
  if (script === 'lotin') out = convertTextsToLatin(out);
  return { xml: out, stats: statsOf(matches) };
}

/**
 * Faqat IT murojaatlari bo'limi: sarlavhadan ("… МУРОЖААТЛАР – 32 та.") oxirgi arizagacha,
 * asl ko'rinishda + har bir ariza ostida tizim maydonlari. Qo'shimcha jadval/sana yo'q.
 */
export function extractItSectionXml(
  xml: string,
  section: SvodkaItSection,
  matches: Map<SvodkaEntry, NumberMatch[]>,
  script: ReportScript,
): { xml: string; stats: EnrichStats } {
  const blocks = bodyBlocks(xml);
  const bodyOpen = /<w:body(?:\s[^>]*)?>/.exec(xml)!;
  const head = xml.slice(0, bodyOpen.index + bodyOpen[0].length);
  const tail = xml.slice(xml.lastIndexOf('</w:body>'));
  const sectPr = blocks.find((b) => b.tag === 'w:sectPr');

  const from = section.heading.start;
  const to = section.entries.length
    ? section.entries[section.entries.length - 1].lastBlock.end
    : section.heading.end;
  const font = detectFont(sectionSlice(xml, section));
  const inserts = fieldInserts(section, matches, script, font).map((i) => ({
    ...i,
    at: i.at - from,
  }));
  let out =
    head +
    insertAfterBlocks(xml.slice(from, to), inserts) +
    (sectPr ? xml.slice(sectPr.start, sectPr.end) : '') +
    tail;
  if (script === 'lotin') out = convertTextsToLatin(out);
  return { xml: out, stats: statsOf(matches) };
}

// ───────────────────────── faqat IT murojaatlari bo'limi ─────────────────────────

function plainPara(runs: string, align?: 'center' | 'right'): string {
  return `<w:p>${align ? `<w:pPr><w:jc w:val="${align}"/></w:pPr>` : ''}${runs}</w:p>`;
}

function multiline(lines: string[], o: RunOpts = {}): string {
  return lines
    .map((line, i) => run(line, o).replace('<w:t ', `${i > 0 ? '<w:br/>' : ''}<w:t `))
    .join('');
}

function countTable(rows: Array<[string, string[], RunOpts?]>): string {
  const border = (side: string) =>
    `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`;
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('');
  const cell = (content: string) =>
    `<w:tc><w:tcPr><w:tcW w:w="4672" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
  const body = rows
    .map(
      ([left, right, o]) =>
        `<w:tr>${cell(plainPara(run(left, o)))}${cell(plainPara(multiline(right.length ? right : ['—'], o)))}</w:tr>`,
    )
    .join('');
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="9344" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders>` +
    `<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="4672"/><w:gridCol w:w="4672"/></w:tblGrid>` +
    `${body}</w:tbl>`
  );
}

/**
 * "Мурожаатлар" hujjati: svodkadagi IT murojaatlari bo'limining o'zi (asl formatlash bilan),
 * tepasida sana va tizim ma'lumotlari bo'yicha jadval, har bir ariza ostida maydonlar.
 * "16.12.2026 Мурожаатлар.docx" namunasidagi tuzilma.
 */
export function buildAppealsSectionXml(
  xml: string,
  section: SvodkaItSection,
  matches: Map<SvodkaEntry, NumberMatch[]>,
  script: ReportScript,
  summaryDate: string,
): { xml: string; stats: EnrichStats } {
  const blocks = bodyBlocks(xml);
  const bodyOpen = /<w:body(?:\s[^>]*)?>/.exec(xml)!;
  const head = xml.slice(0, bodyOpen.index + bodyOpen[0].length);
  const tail = xml.slice(xml.lastIndexOf('</w:body>'));
  const sectPr = blocks.find((b) => b.tag === 'w:sectPr');

  // Bo'lim: sarlavhadan keyingi blokdan oxirgi arizaning oxirigacha (asl XML)
  const from = section.heading.end;
  const to = section.entries.length
    ? section.entries[section.entries.length - 1].lastBlock.end
    : section.heading.end;
  const font = detectFont(sectionSlice(xml, section));
  const inserts = fieldInserts(section, matches, script, font).map((i) => ({
    ...i,
    at: i.at - from,
  }));
  const body = insertAfterBlocks(xml.slice(from, to), inserts);

  // Jadval: tizimdagi jinoyat turi / usul / takroriylik bo'yicha
  const crime = new Map<string, number>();
  const noCrime = new Map<string, number>();
  const crimeTitles = new Set<string>();
  let crimeTotal = 0;
  let noCrimeTotal = 0;
  const all = [...matches.values()].flat();
  for (const m of all) {
    const a = m.application;
    if (!a || m.status === 'NAME_MISMATCH' || m.status === 'NOT_FOUND') continue;
    const bump = (map: Map<string, number>, k: string) => map.set(k, (map.get(k) || 0) + 1);
    const title = latinKey(a.crime_title || '');
    if (title && title !== 'BOSHQA') {
      crimeTotal += 1;
      crimeTitles.add(a.crime_title as string);
      bump(crime, a.crime_method || 'Усул киритилмаган');
    } else {
      noCrimeTotal += 1;
      bump(
        noCrime,
        a.repeat_type === 'REPEAT' ? 'Такрорий' : a.crime_method || 'Усул киритилмаган',
      );
    }
  }
  const stats = statsOf(matches);
  const ta = label('та', script);
  const lines = (map: Map<string, number>) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, n]) => `${toScript(k, script)} – ${n} ${ta}`);
  const names = [...crimeTitles]
    .sort()
    .map((t) => toScript(t, script))
    .join(', ');

  const rows: Array<[string, string[], RunOpts?]> = [
    [
      `${label('Банк пластик картасидан пулларни ўзлаштирилиши', script)}${names ? ` (${names})` : ''} ${label('билан боғлиқ', script)} – ${crimeTotal} ${ta}`,
      lines(crime),
    ],
    [
      `${label('Банк пластик картасидан пулларни ўзлаштирилишида жиноят ҳолати мавжуд бўлмаган', script)} – ${noCrimeTotal} ${ta}`,
      lines(noCrime),
    ],
  ];
  if (stats.notFound + stats.nameMismatch > 0) {
    rows.push([
      `${label('Тизимда аниқланмаган', script)} – ${stats.notFound + stats.nameMismatch} ${ta}`,
      [
        stats.notFound ? `${label('Ариза топилмади', script)} – ${stats.notFound} ${ta}` : '',
        stats.nameMismatch
          ? `${label('Фуқаро мос эмас', script)} – ${stats.nameMismatch} ${ta}`
          : '',
      ].filter(Boolean),
      { color: 'FF0000' },
    ]);
  }

  const [y, mo, d] = summaryDate.slice(0, 10).split('-');
  const headingXml = xml.slice(section.heading.start, section.heading.end);
  let out =
    head +
    headingXml +
    applyFont(
      plainPara(run(`${d}.${mo}.${y} ${label('йил', script)}`, { bold: true }), 'right') +
        countTable(rows),
      font,
    ) +
    body +
    (sectPr ? xml.slice(sectPr.start, sectPr.end) : '') +
    tail;
  if (script === 'lotin') out = convertTextsToLatin(out);
  return { xml: out, stats };
}
