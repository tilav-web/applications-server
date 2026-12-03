import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import * as fs from 'fs';
import * as path from 'path';
import PizZip from 'pizzip';

import { TemplateScope } from '../../../../common/enums/template-scope.enum';
import { TemplateEditableField } from './document-template.entity';

export interface OfficialSeedTemplateDefinition {
  template_code: string;
  legacy_titles?: string[];
  title: string;
  title_krill: string;
  description: string;
  category: string;
  template_scope: TemplateScope;
  file_name: string;
  file_name_krill: string;
  editable_fields: TemplateEditableField[];
  buildBuffers: (baseDir: string) => Promise<{ lotinBuffer: Buffer; krillBuffer: Buffer }>;
}

export function resolveBaseTemplatesDirectory(): string {
  const candidates = [
    path.resolve(process.cwd(), 'templates'),
    path.resolve(process.cwd(), 'server/templates'),
    path.resolve(process.cwd(), 'docx_templates'),
    path.resolve(process.cwd(), '../templates'),
    path.resolve(__dirname, '../../../../../templates'),
    path.resolve(__dirname, '../../../../../../templates'),
    '/usr/src/app/templates',
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return '';
}

/**
 * Word paragrafi (<w:p>) ichida bo'linib ketgan <w:t> run'lar orasidan matnni topib,
 * xatosiz {{...}} tegga aylantiradi.
 */
export function replaceInParagraphXml(pXml: string, search: string, replacement: string): string {
  if (!search || replacement === undefined || search === replacement) return pXml;
  let currentXml = pXml;
  let searchFrom = 0;
  let safety = 0;

  while (safety++ < 50) {
    const tTagRegex = /(<w:t(?: [^>]*)?>)([\s\S]*?)(<\/w:t>)/g;
    const tNodes: Array<{
      openTag: string;
      text: string;
      closeTag: string;
      start: number;
      end: number;
      indexInXml: number;
      lengthInXml: number;
      newText?: string;
    }> = [];
    let match: RegExpExecArray | null;
    let combined = '';

    while ((match = tTagRegex.exec(currentXml)) !== null) {
      const start = combined.length;
      const text = match[2].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
      combined += text;
      tNodes.push({
        openTag: match[1],
        text,
        closeTag: match[3],
        start,
        end: combined.length,
        indexInXml: match.index,
        lengthInXml: match[0].length,
      });
    }

    const matchIdx = combined.indexOf(search, searchFrom);
    if (matchIdx === -1) break;

    const matchEnd = matchIdx + search.length;
    let firstIdx = -1;
    let lastIdx = -1;

    for (let i = 0; i < tNodes.length; i++) {
      const node = tNodes[i];
      if (firstIdx === -1 && node.end > matchIdx) firstIdx = i;
      if (node.start < matchEnd) lastIdx = i;
    }

    if (firstIdx === -1 || lastIdx === -1) break;

    for (let i = firstIdx; i <= lastIdx; i++) {
      const node = tNodes[i];
      if (i === firstIdx && i === lastIdx) {
        const before = node.text.substring(0, matchIdx - node.start);
        const after = node.text.substring(matchEnd - node.start);
        node.newText = before + replacement + after;
      } else if (i === firstIdx) {
        node.newText = node.text.substring(0, matchIdx - node.start) + replacement;
      } else if (i === lastIdx) {
        node.newText = node.text.substring(matchEnd - node.start);
      } else {
        node.newText = '';
      }
    }

    let nextXml = currentXml;
    for (let i = lastIdx; i >= firstIdx; i--) {
      const node = tNodes[i];
      const textVal = node.newText || '';
      const xmlSpace =
        textVal.startsWith(' ') || textVal.endsWith(' ') ? ' xml:space="preserve"' : '';
      const replacementXml = `<w:t${xmlSpace}>${textVal
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')}</w:t>`;
      nextXml =
        nextXml.substring(0, node.indexInXml) +
        replacementXml +
        nextXml.substring(node.indexInXml + node.lengthInXml);
    }
    currentXml = nextXml;
    searchFrom = matchIdx + replacement.length;
  }

  return currentXml;
}

function applyReplacementsToDocxBuffer(
  rawBuffer: Buffer,
  replacements: Array<{ search: string; replace: string }>,
): Buffer {
  const zip = new PizZip(rawBuffer);
  const xmlFiles = Object.keys(zip.files).filter(
    (name) =>
      name === 'word/document.xml' ||
      /^word\/header\d*\.xml$/i.test(name) ||
      /^word\/footer\d*\.xml$/i.test(name),
  );

  for (const name of xmlFiles) {
    const xml = zip.file(name)?.asText();
    if (!xml) continue;
    const updated = xml.replace(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g, (pXml) => {
      let current = pXml;
      for (const r of replacements) {
        current = replaceInParagraphXml(current, r.search, r.replace);
      }
      return current;
    });
    zip.file(name, updated);
  }

  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function p(
  text: string,
  opts?: {
    bold?: boolean;
    size?: number;
    align?: (typeof AlignmentType)[keyof typeof AlignmentType];
    after?: number;
    before?: number;
  },
): Paragraph {
  return new Paragraph({
    alignment: opts?.align ?? AlignmentType.JUSTIFIED,
    spacing: { before: opts?.before ?? 40, after: opts?.after ?? 80 },
    children: [
      new TextRun({
        text,
        bold: opts?.bold ?? false,
        font: 'Times New Roman',
        size: opts?.size ?? 24, // 12pt default
      }),
    ],
  });
}

function labelValueP(label: string, valueTag: string, size = 24): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    spacing: { before: 20, after: 40 },
    children: [
      new TextRun({ text: `${label}: `, bold: true, font: 'Times New Roman', size }),
      new TextRun({ text: valueTag, font: 'Times New Roman', size }),
    ],
  });
}

const SINGLE_BORDER = {
  top: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
  bottom: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
  left: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
  right: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
  insideVertical: { style: BorderStyle.SINGLE, size: 4, color: '000000' },
};

async function buildFallbackSingleTemplateDocx(
  title: string,
  bodyLines: string[],
): Promise<Buffer> {
  const doc = new Document({
    sections: [
      {
        properties: { page: { margin: { top: 1134, bottom: 1134, left: 1417, right: 850 } } },
        children: [
          p('{{head.title}}', { align: AlignmentType.RIGHT, bold: true, after: 200 }),
          p(title, { align: AlignmentType.CENTER, bold: true, size: 28, after: 180 }),
          ...bodyLines.map((line) => p(line, { size: 26, after: 100 })),
          p('{{current_date_text}}', { align: AlignmentType.LEFT, before: 200 }),
          p('{{officer.position}}   {{officer.full_name}}', {
            align: AlignmentType.RIGHT,
            bold: true,
          }),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}

async function convertDiskPairOrFallback(
  baseDir: string,
  lotinFileName: string,
  krillFileName: string,
  lotinReplacements: Array<{ search: string; replace: string }>,
  krillReplacements: Array<{ search: string; replace: string }>,
  fallbackTitleLotin: string,
  fallbackTitleKrill: string,
): Promise<{ lotinBuffer: Buffer; krillBuffer: Buffer }> {
  const lotinPath = baseDir ? path.join(baseDir, 'lotin', lotinFileName) : '';
  const krillPath = baseDir ? path.join(baseDir, 'krill', krillFileName) : '';

  const fallbackLinesLotin = [
    'Fuqaro: {{citizen.full_name}} ({{citizen.birth_date_text}}), manzili: {{citizen.address}}, tel: {{citizen.phone_number}}.',
    'Mazmuni: {{application.description}}',
    'Moddiy zarar: {{total_stolen_amount}} ({{total_stolen_amount_words}}).',
  ];
  const fallbackLinesKrill = [
    'Фуқаро: {{citizen.full_name}} ({{citizen.birth_date_text}}), манзили: {{citizen.address}}, тел: {{citizen.phone_number}}.',
    'Мазмуни: {{application.description}}',
    'Моддий зарар: {{total_stolen_amount}} ({{total_stolen_amount_words}}).',
  ];

  const lotinBuffer =
    lotinPath && fs.existsSync(lotinPath)
      ? applyReplacementsToDocxBuffer(fs.readFileSync(lotinPath), lotinReplacements)
      : await buildFallbackSingleTemplateDocx(fallbackTitleLotin, fallbackLinesLotin);

  const krillBuffer =
    krillPath && fs.existsSync(krillPath)
      ? applyReplacementsToDocxBuffer(fs.readFileSync(krillPath), krillReplacements)
      : await buildFallbackSingleTemplateDocx(fallbackTitleKrill, fallbackLinesKrill);

  return { lotinBuffer, krillBuffer };
}

/**
 * 1. DETECTED_CRIME_SINGLE rasmiy shabloni (Lotin va Kirill)
 */
async function buildDetectedCrimeSingleBuffers(): Promise<{
  lotinBuffer: Buffer;
  krillBuffer: Buffer;
}> {
  const makeDoc = async (isKrill: boolean): Promise<Buffer> => {
    const doc = new Document({
      sections: [
        {
          properties: { page: { margin: { top: 1134, bottom: 1134, left: 1417, right: 850 } } },
          children: [
            p('{{head.title}}', { align: AlignmentType.RIGHT, bold: true, size: 26, after: 220 }),
            p(
              isKrill
                ? 'АНИҚЛАНГАН КИБЕРЖИНОЯТ БЎЙИЧА МАЪЛУМОТНОМА (БИЛДИРГИ)'
                : 'ANIQLANGAN KIBERJINOYAT BO‘YICHA MA’LUMOTNOMA (BILDIRGI)',
              { align: AlignmentType.CENTER, bold: true, size: 28, after: 160 },
            ),
            labelValueP(
              isKrill ? 'ЖК / МЖТК малакаси' : 'JK / MJTK malakasi',
              '{{crime.full_article}} ({{detected_crime.qualification_type}})',
              26,
            ),
            labelValueP(
              isKrill ? 'Иш / КУСП рақами' : 'Ish / KUSP raqami',
              '{{detected_crime.case_number}} / {{detected_crime.kusp_number}}',
              26,
            ),
            labelValueP(
              isKrill ? 'Ҳудуд ва маҳалла' : 'Hudud va mahalla',
              '{{district.name}}, {{neighborhood.name}}',
              26,
            ),
            labelValueP(
              isKrill ? 'Аниқланган сана ва манба' : 'Aniqlangan sana va manba',
              '{{detected_crime.detected_at}} ({{detection_source.name}})',
              26,
            ),
            labelValueP(
              isKrill ? 'Содир этиш усули ва платформа' : 'Sodir etish usuli va platforma',
              '{{crime.method}} ({{detected_crime.platform}} {{detected_crime.channel_or_source_url}})',
              26,
            ),
            labelValueP(
              isKrill ? 'Моддий зарар миқдори' : 'Moddiy zarar miqdori',
              '{{detected_crime.estimated_damage}} ({{detected_crime.estimated_damage_words}})',
              26,
            ),
            p(isKrill ? 'Ҳолат фабуласи:' : 'Holat fabulasi:', {
              bold: true,
              size: 26,
              before: 120,
              after: 60,
            }),
            p('{{detected_crime.fabula}}', { size: 26, after: 120 }),
            p(isKrill ? 'Гумонланувчи шахслар:' : 'Gumonlanuvchi shaxslar:', {
              bold: true,
              size: 26,
              before: 80,
              after: 40,
            }),
            p(
              '{{#suspects}}{{index}}. {{full_name}} ({{birth_date_short}} — {{address}}) — {{role_in_crime}}, {{detention_status}}\n{{/suspects}}',
              { size: 24, after: 80 },
            ),
            p(isKrill ? 'Олинган ашёвий далиллар:' : 'Olingan ashyoviy dalillar:', {
              bold: true,
              size: 26,
              before: 80,
              after: 40,
            }),
            p(
              '{{#evidences}}{{index}}. {{evidence_type}}: {{title}} ({{identifier_value}})\n{{/evidences}}',
              { size: 24, after: 140 },
            ),
            labelValueP(
              isKrill ? 'Тергов органи ва масъул' : 'Tergov organi va mas’ul',
              '{{investigating_organ.name}} — {{investigator.position_and_rank}} {{investigator.full_name}}',
              26,
            ),
            p('{{current_date_text}}', { align: AlignmentType.LEFT, size: 26, before: 200 }),
            p('{{officer.position}}   {{officer.full_name}}', {
              align: AlignmentType.RIGHT,
              bold: true,
              size: 26,
            }),
          ],
        },
      ],
    });
    return Packer.toBuffer(doc);
  };

  return {
    lotinBuffer: await makeDoc(false),
    krillBuffer: await makeDoc(true),
  };
}

/**
 * 2. UNIVERSAL_SINGLE rasmiy shabloni (Ariza + Aniqlangan jinoyat uchun umumiy)
 */
async function buildUniversalSingleBuffers(): Promise<{
  lotinBuffer: Buffer;
  krillBuffer: Buffer;
}> {
  const makeDoc = async (isKrill: boolean): Promise<Buffer> => {
    const doc = new Document({
      sections: [
        {
          properties: { page: { margin: { top: 1134, bottom: 1134, left: 1417, right: 850 } } },
          children: [
            p('{{head.title}}', { align: AlignmentType.RIGHT, bold: true, size: 26, after: 200 }),
            p(isKrill ? 'ТЕЗКОР МАЪЛУМОТНОМА' : 'TEZKOR MA’LUMOTNOMA', {
              align: AlignmentType.CENTER,
              bold: true,
              size: 28,
              after: 160,
            }),
            labelValueP(isKrill ? 'Қайд рақами' : 'Qayd raqami', '{{record.number}}', 26),
            labelValueP(isKrill ? 'Сана' : 'Sana', '{{record.date}}', 26),
            labelValueP(
              isKrill ? 'Ҳудуд ва маҳалла' : 'Hudud va mahalla',
              '{{record.district_name}}, {{record.neighborhood_name}}',
              26,
            ),
            labelValueP(
              isKrill ? 'Асосий шахс Ф.И.Ш.' : 'Asosiy shaxs F.I.Sh.',
              '{{record.person_name}} ({{record.person_phone}})',
              26,
            ),
            labelValueP(
              isKrill ? 'Яшаш манзили' : 'Yashash manzili',
              '{{record.person_address}}',
              26,
            ),
            labelValueP(
              isKrill ? 'ЖК моддаси ва усули' : 'JK moddasi va usuli',
              '{{record.crime_article}} — {{record.crime_method}}',
              26,
            ),
            labelValueP(
              isKrill ? 'Моддий зарар миқдори' : 'Moddiy zarar miqdori',
              '{{record.damage_amount}} ({{record.damage_amount_words}})',
              26,
            ),
            labelValueP(isKrill ? 'Жорий ҳолати' : 'Joriy holati', '{{record.status}}', 26),
            p(isKrill ? 'Ҳолат мазмуни (Фабула):' : 'Holat mazmuni (Fabula):', {
              bold: true,
              size: 26,
              before: 120,
              after: 60,
            }),
            p('{{record.description}}', { size: 26, after: 100 }),
            labelValueP(
              isKrill ? 'Рақамли излар / Гумондор' : 'Raqamli izlar / Gumondor',
              '{{suspect.details}}',
              24,
            ),
            labelValueP(isKrill ? 'Изоҳ' : 'Izoh', '{{record.notes}}', 24),
            p('{{current_date_text}}', { align: AlignmentType.LEFT, size: 26, before: 200 }),
            p('{{officer.position}}   {{officer.full_name}}', {
              align: AlignmentType.RIGHT,
              bold: true,
              size: 26,
            }),
          ],
        },
      ],
    });
    return Packer.toBuffer(doc);
  };

  return {
    lotinBuffer: await makeDoc(false),
    krillBuffer: await makeDoc(true),
  };
}

/**
 * 3. APPLICATION_BULK rasmiy shabloni (reports/28.11.2026 Мурожаатлар.docx qolipida!)
 */
async function buildApplicationsBulkBuffers(): Promise<{
  lotinBuffer: Buffer;
  krillBuffer: Buffer;
}> {
  const makeDoc = async (isKrill: boolean): Promise<Buffer> => {
    const unit = isKrill ? 'та' : 'ta';
    const yearWord = isKrill ? 'йил' : 'yil';

    const summaryTable = new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: SINGLE_BORDER,
      rows: [
        new TableRow({
          children: [
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              children: [
                p(
                  isKrill
                    ? `Банк пластик картасидан пулларни ўзлаштирилиши (168-м., 169-м.) билан боғлиқ – {{summary.criminal_count}} ${unit}`
                    : `Bank plastik kartasidan pullarni o‘zlashtirilishi (168-m., 169-m.) bilan bog‘liq – {{summary.criminal_count}} ${unit}`,
                  { bold: true, align: AlignmentType.LEFT, size: 22 },
                ),
              ],
            }),
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              children: [
                p('{{summary.methods_breakdown_text}}', { align: AlignmentType.LEFT, size: 22 }),
              ],
            }),
          ],
        }),
        new TableRow({
          children: [
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              children: [
                p(
                  isKrill
                    ? `Банк пластик картасидан пулларни ўзлаштирилишида жиноят ҳолати мавжуд бўлмаган – {{summary.non_criminal_count}} ${unit}`
                    : `Bank plastik kartasidan pullarni o‘zlashtirilishida jinoyat holati mavjud bo‘lmagan – {{summary.non_criminal_count}} ${unit}`,
                  { bold: true, align: AlignmentType.LEFT, size: 22 },
                ),
              ],
            }),
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              children: [
                p('{{summary.non_criminal_breakdown_text}}', {
                  align: AlignmentType.LEFT,
                  size: 22,
                }),
              ],
            }),
          ],
        }),
      ],
    });

    const doc = new Document({
      sections: [
        {
          properties: { page: { margin: { top: 900, bottom: 900, left: 1000, right: 800 } } },
          children: [
            p(`{{report_title}} – {{summary.total_count}} ${unit}.`, {
              align: AlignmentType.CENTER,
              bold: true,
              size: 26,
              after: 60,
            }),
            p(`{{report_date}} ${yearWord}`, {
              align: AlignmentType.CENTER,
              bold: true,
              size: 24,
              after: 160,
            }),
            summaryTable,
            p('{{#by_district}}', { size: 18, before: 80, after: 0 }),
            p(`{{district_name_upper}} – {{count}} ${unit}.`, {
              align: AlignmentType.CENTER,
              bold: true,
              size: 24,
              before: 140,
              after: 80,
            }),
            p('{{#items}}', { size: 18, before: 0, after: 0 }),
            new Paragraph({
              alignment: AlignmentType.JUSTIFIED,
              spacing: { before: 80, after: 40 },
              children: [
                new TextRun({
                  text: '{{application_number}}. ',
                  bold: true,
                  font: 'Times New Roman',
                  size: 24,
                }),
                new TextRun({
                  text: '{{description}}',
                  font: 'Times New Roman',
                  size: 24,
                }),
              ],
            }),
            labelValueP(isKrill ? 'Моддий зарар' : 'Moddiy zarar', '{{damage_display}}', 24),
            labelValueP(isKrill ? 'Содир этиш усули' : 'Sodir etish usuli', '{{crime_method}}', 24),
            labelValueP(isKrill ? 'Касби' : 'Kasbi', '{{occupation}}', 24),
            labelValueP(isKrill ? 'Иш жойи' : 'Ish joyi', '{{workplace}}', 24),
            labelValueP(isKrill ? 'Изоҳ' : 'Izoh', '{{officer_notes}}', 24),
            labelValueP(isKrill ? 'Тарғибот' : 'Targ‘ibot', '{{awareness_status}}', 24),
            p('{{/items}}', { size: 18, before: 0, after: 0 }),
            p('{{/by_district}}', { size: 18, before: 0, after: 120 }),
            p(isKrill ? 'Вилоят ИИБ КҚКБ' : 'Viloyat IIB KQKB', {
              align: AlignmentType.RIGHT,
              bold: true,
              size: 24,
              before: 200,
            }),
          ],
        },
      ],
    });
    return Packer.toBuffer(doc);
  };

  return {
    lotinBuffer: await makeDoc(false),
    krillBuffer: await makeDoc(true),
  };
}

/**
 * 4. DETECTED_CRIME_BULK rasmiy shabloni (reports/02.12.2026 Жиноят таҳлили.docx qolipida!)
 */
async function buildDetectedCrimesBulkBuffers(): Promise<{
  lotinBuffer: Buffer;
  krillBuffer: Buffer;
}> {
  const makeDoc = async (isKrill: boolean): Promise<Buffer> => {
    const unit = isKrill ? 'та' : 'ta';

    const headerCells = (
      isKrill
        ? ['Т/р', 'Ҳудуд номи', 'ЖК моддаси', 'Жиноят фабуласи', 'Изоҳ']
        : ['T/r', 'Hudud nomi', 'JK moddasi', 'Jinoyat fabulasi', 'Izoh']
    ).map((label, idx) => {
      const widths = [6, 16, 16, 44, 18];
      return new TableCell({
        width: { size: widths[idx], type: WidthType.PERCENTAGE },
        children: [p(label, { bold: true, align: AlignmentType.CENTER, size: 22 })],
      });
    });

    const dataRowCells = [
      { tag: '{{#items}}{{index}}', align: AlignmentType.CENTER, width: 6 },
      { tag: '{{district_name}}', align: AlignmentType.CENTER, width: 16 },
      { tag: '{{full_article}}', align: AlignmentType.CENTER, width: 16 },
      { tag: '{{fabula}}', align: AlignmentType.JUSTIFIED, width: 44 },
      { tag: '{{note_column}}{{/items}}', align: AlignmentType.LEFT, width: 18 },
    ].map(
      (col) =>
        new TableCell({
          width: { size: col.width, type: WidthType.PERCENTAGE },
          children: [p(col.tag, { align: col.align, size: 20 })],
        }),
    );

    const crimesTable = new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: SINGLE_BORDER,
      rows: [
        new TableRow({ tableHeader: true, children: headerCells }),
        new TableRow({ children: dataRowCells }),
      ],
    });

    const doc = new Document({
      sections: [
        {
          properties: { page: { margin: { top: 850, bottom: 850, left: 900, right: 750 } } },
          children: [
            p(`{{report_title}} – {{summary.total_count}} ${unit}`, {
              align: AlignmentType.CENTER,
              bold: true,
              size: 26,
              after: 100,
            }),
            p(
              isKrill
                ? `Жами жиноятлар – {{summary.total_count}} ${unit}, Шундан:`
                : `Jami jinoyatlar – {{summary.total_count}} ${unit}, Shundan:`,
              { bold: true, align: AlignmentType.LEFT, size: 24, after: 60 },
            ),
            p('{{#summary.by_crime_group}}', { size: 18, before: 0, after: 0 }),
            p(`{{title}} – {{count}} ${unit} ({{districts_inline}})`, {
              bold: true,
              align: AlignmentType.LEFT,
              size: 22,
              after: 20,
            }),
            p(isKrill ? 'Усуллари: {{methods_inline}}.' : 'Usullari: {{methods_inline}}.', {
              align: AlignmentType.LEFT,
              size: 22,
              after: 60,
            }),
            p('{{/summary.by_crime_group}}', { size: 18, before: 0, after: 120 }),
            crimesTable,
            p(isKrill ? 'Вилоят ИИБ КҚКБ' : 'Viloyat IIB KQKB', {
              align: AlignmentType.RIGHT,
              bold: true,
              size: 24,
              before: 200,
            }),
          ],
        },
      ],
    });
    return Packer.toBuffer(doc);
  };

  return {
    lotinBuffer: await makeDoc(false),
    krillBuffer: await makeDoc(true),
  };
}

export const OFFICIAL_SEED_TEMPLATES: OfficialSeedTemplateDefinition[] = [
  // 1. Tushuntirish xati (Telegram)
  {
    template_code: 'official-tushuntirish-telegram',
    legacy_titles: ['Tushuntirish xati (Telegram orqali firibgarlik)'],
    title: 'Tushuntirish xati (Telegram orqali firibgarlik)',
    title_krill: 'Тушунтириш хати (Телеграм орқали фирибгарлик)',
    description:
      'Fuqaroning Telegram akkaunti buzilishi yoki uning nomidan tanishlaridan pul so‘rash holati bo‘yicha 2 betlik tushuntirish xati',
    category: 'Tushuntirish xati',
    template_scope: TemplateScope.APPLICATION_SINGLE,
    file_name: 'tushuntirish_xati_telegram_lotin.docx',
    file_name_krill: 'tushuntirish_xati_telegram_krill.docx',
    editable_fields: [
      { key: 'phoneModel', label: 'Telefon apparati rusumi', placeholder: 'iPhone 16 Pro Max' },
      {
        key: 'compromiseDate',
        label: 'Telegram buzib olingan sana',
        placeholder: '01 iyul',
        defaultValue: '01 iyul',
      },
      {
        key: 'friendInfo',
        label: 'Aldangan tanishi F.I.Sh. / manzili',
        placeholder: 'Samarqand viloyatida yashovchi Lochin ismli tanishim',
      },
    ],
    buildBuffers: (baseDir) =>
      convertDiskPairOrFallback(
        baseDir,
        '1. TUSHUNTIRISH XATI NAMUNA LOTINDA.docx',
        '1. TUSHUNTIRISH XATI NAMUNA KRILLDA.docx',
        [
          { search: 'Qashqadaryo viloyati IIB boshlig‘i   polkovnik', replace: '' },
          { search: 'Qashqadaryo viloyati IIB boshlig‘i polkovnik', replace: '' },
          { search: 'A.S.Ismoilovga', replace: '{{head.title}}' },
          { search: 'Ergashev Sanjar Togaymurodovich', replace: '{{citizen.full_name}}' },
          { search: 'S.Ergashev', replace: '{{citizen.short_name}}' },
          {
            search:
              'Qashqadaryo viloyati, Qarshi tumani, Fayzobod MFY, O‘zbekiston mustaqilligi ko‘chasi 15-uy',
            replace: '{{citizen.address}}',
          },
          { search: '+99897 222 25 25', replace: '{{citizen.phone_number}}' },
          { search: '«09» iyun 1978 yil, Qarshi tumani', replace: '{{citizen.birth_date_text}}' },
          { search: 'Oilaliman, 3 nafar farzandim bor', replace: '{{citizen.marital_status}}' },
          {
            search:
              'Oliy, Qarshi muhandislik iqtisodiyot institui 2001 yilda bakalavriat, Janubiy Koreyada 2003 yilda magistraturani',
            replace: '{{citizen.education}}',
          },
          { search: 'sudlanmaganman', replace: '{{citizen.criminal_record}}' },
          { search: 'tadbirkor', replace: '{{citizen.workplace}}' },
          { search: 'Iphone 16 Pro max', replace: '{{phoneModel}}' },
          { search: '01 iyul', replace: '{{compromiseDate}}' },
          {
            search: 'Samarqand viloyatida yashovchi Lochin ismli tanishim',
            replace: '{{friendInfo}}',
          },
          { search: '2 500 000', replace: '{{total_stolen_amount}}' },
          { search: '2\u00a0500\u00a0000', replace: '{{total_stolen_amount}}' },
          { search: 'D.Umarov', replace: '{{officer.full_name}}' },
          { search: 'katta serjant', replace: '{{officer.position}}' },
        ],
        [
          { search: 'Қашқадарё вилояти ИИБ бошлиғи   полковник', replace: '' },
          { search: 'Қашқадарё вилояти ИИБ бошлиғи полковник', replace: '' },
          { search: 'А.С.Исмоиловга', replace: '{{head.title}}' },
          { search: 'Эргашев Санжар Тогаймуродович', replace: '{{citizen.full_name}}' },
          { search: 'С.Эргашев', replace: '{{citizen.short_name}}' },
          {
            search:
              'Қашқадарё вилояти, Қарши тумани, Файзобод МФЙ, Ўзбекистон мустақиллиги кўчаси 15-уй',
            replace: '{{citizen.address}}',
          },
          { search: '+99897 222 25 25', replace: '{{citizen.phone_number}}' },
          { search: '«09» июнь 1978 йил, Қарши тумани', replace: '{{citizen.birth_date_text}}' },
          { search: '«09» июн 1978 йил, Қарши тумани', replace: '{{citizen.birth_date_text}}' },
          { search: 'Оилалиман, 3 нафар фарзандим бор', replace: '{{citizen.marital_status}}' },
          {
            search:
              'Олий, Қарши муҳандислик иқтисодиёт институи 2001 йилда бакалавриат, Жанубий Кореяда 2003 йилда магистратурани',
            replace: '{{citizen.education}}',
          },
          { search: 'судланмаганман', replace: '{{citizen.criminal_record}}' },
          { search: 'тадбиркор', replace: '{{citizen.workplace}}' },
          { search: 'Iphone 16 Pro max', replace: '{{phoneModel}}' },
          { search: '01 июль', replace: '{{compromiseDate}}' },
          { search: '01 июл', replace: '{{compromiseDate}}' },
          {
            search: 'Самарқанд вилоятида яшовчи Лочин исмли танишим',
            replace: '{{friendInfo}}',
          },
          { search: '2 500 000', replace: '{{total_stolen_amount}}' },
          { search: '2\u00a0500\u00a0000', replace: '{{total_stolen_amount}}' },
          { search: 'Д.Умаров', replace: '{{officer.full_name}}' },
          { search: 'катта сержант', replace: '{{officer.position}}' },
        ],
        'TUSHUNTIRISH XATI',
        'ТУШУНТИРИШ ХАТИ',
      ),
  },

  // 2. Tushuntirish xati (APK)
  {
    template_code: 'official-tushuntirish-apk',
    legacy_titles: [
      'Tushuntirish xati (Zararli APK ilova)',
      'Tushuntirish xati (Zararli ilova / APK orqali o‘g‘irlik)',
    ],
    title: 'Tushuntirish xati (Zararli APK ilova)',
    title_krill: 'Тушунтириш хати (Зарарли АПК илова)',
    description:
      'Soxta reklama yoki zararli APK ilova o‘rnatilgach bank kartasidan pul mablag‘lari yechilishi holati bo‘yicha 2 betlik tushuntirish xati',
    category: 'Tushuntirish xati',
    template_scope: TemplateScope.APPLICATION_SINGLE,
    file_name: 'tushuntirish_xati_apk_lotin.docx',
    file_name_krill: 'tushuntirish_xati_apk_krill.docx',
    editable_fields: [
      { key: 'phoneModel', label: 'Telefon apparati rusumi', placeholder: 'Samsung A54' },
      {
        key: 'fakeAppName',
        label: 'Zararli ilova nomi',
        placeholder: 'Road 24',
        defaultValue: 'Road 24',
      },
      {
        key: 'deductionService',
        label: 'Pul yechilgan xizmat nomi',
        placeholder: 'LUMO 5',
        defaultValue: 'LUMO 5',
      },
      { key: 'deductionTime', label: 'Pul yechilgan vaqt', placeholder: 'soat 23:14 da' },
    ],
    buildBuffers: (baseDir) =>
      convertDiskPairOrFallback(
        baseDir,
        '2. TUSHUNTIRISH XATI NAMUNA LOTINDA.docx',
        '2. TUSHUNTIRISH XATI NAMUNA KRILLDA.docx',
        [
          { search: 'Qashqadaryo viloyati IIB boshlig‘i   polkovnik', replace: '' },
          { search: 'Qashqadaryo viloyati IIB boshlig‘i polkovnik', replace: '' },
          { search: 'A.S.Ismoilovga', replace: '{{head.title}}' },
          { search: 'Xamroev Latifjon Azamat o‘g‘li', replace: '{{citizen.full_name}}' },
          {
            search: 'Qashqadaryo viloyati, Qarshi tumani, Potron MFY, Vatanparvar ko‘chasi 38-uy',
            replace: '{{citizen.address}}',
          },
          { search: '+99888 042 50 42', replace: '{{citizen.phone_number}}' },
          { search: '+99850-501-50-42', replace: '{{citizen.phone_number}}' },
          { search: '«20» iyun 2000 yil, Qarshi tumani', replace: '{{citizen.birth_date_text}}' },
          { search: 'Oilaliman', replace: '{{citizen.marital_status}}' },
          {
            search: 'Oliy, Chirchiq Davlat Pedagogika universitetini 2024-yilda tugallaganman',
            replace: '{{citizen.education}}',
          },
          { search: 'sudlanmaganman', replace: '{{citizen.criminal_record}}' },
          { search: 'vaqtincha ishsiz', replace: '{{citizen.workplace}}' },
          {
            search: 'onam Farmonova Gulshod Turdiqulovnaga tegishli bo‘lgan',
            replace: '{{victim_card.owner_relation}}',
          },
          { search: 'Farmonova Gulshod Turdiqulovna', replace: '{{victim_card.full_name}}' },
          { search: '9860.0825.1953.1774', replace: '{{victim_card.card_number}}' },
          { search: '9860 0825 1953 1774', replace: '{{victim_card.card_number}}' },
          { search: 'Road 24', replace: '{{fakeAppName}}' },
          { search: 'Poso S40', replace: '{{phoneModel}}' },
          { search: 'LUMO 5', replace: '{{deductionService}}' },
          { search: 'soat 23:14 da', replace: '{{deductionTime}}' },
          { search: '3 350 000', replace: '{{total_stolen_amount}}' },
          { search: '3\u00a0350\u00a0000', replace: '{{total_stolen_amount}}' },
          { search: 'D.Umarov', replace: '{{officer.full_name}}' },
        ],
        [
          { search: 'Қашқадарё вилояти ИИБ бошлиғи   полковник', replace: '' },
          { search: 'Қашқадарё вилояти ИИБ бошлиғи полковник', replace: '' },
          { search: 'А.С.Исмоиловга', replace: '{{head.title}}' },
          { search: 'Хамроев Латифжон Азамат ўғли', replace: '{{citizen.full_name}}' },
          {
            search: 'Қашқадарё вилояти, Қарши тумани, Потрон МФЙ, Ватанпарвар кўчаси 38-уй',
            replace: '{{citizen.address}}',
          },
          { search: '+99888 042 50 42', replace: '{{citizen.phone_number}}' },
          { search: '+99850-501-50-42', replace: '{{citizen.phone_number}}' },
          { search: '«20» июнь 2000 йил, Қарши тумани', replace: '{{citizen.birth_date_text}}' },
          { search: '«20» июн 2000 йил, Қарши тумани', replace: '{{citizen.birth_date_text}}' },
          { search: 'Оилалиман', replace: '{{citizen.marital_status}}' },
          {
            search: 'Олий, Чирчиқ Давлат Педагогика университетини 2024-йилда тугаллаганман',
            replace: '{{citizen.education}}',
          },
          { search: 'судланмаганман', replace: '{{citizen.criminal_record}}' },
          { search: 'вақтинча ишсиз', replace: '{{citizen.workplace}}' },
          {
            search: 'онам Фармонова Гулшод Турдиқуловнага тегишли бўлган',
            replace: '{{victim_card.owner_relation}}',
          },
          { search: 'Фармонова Гулшод Турдиқуловна', replace: '{{victim_card.full_name}}' },
          { search: '9860.0825.1953.1774', replace: '{{victim_card.card_number}}' },
          { search: '9860 0825 1953 1774', replace: '{{victim_card.card_number}}' },
          { search: 'Road 24', replace: '{{fakeAppName}}' },
          { search: 'Poso S40', replace: '{{phoneModel}}' },
          { search: 'LUMO 5', replace: '{{deductionService}}' },
          { search: 'соат 23:14 да', replace: '{{deductionTime}}' },
          { search: '3 350 000', replace: '{{total_stolen_amount}}' },
          { search: '3\u00a0350\u00a0000', replace: '{{total_stolen_amount}}' },
          { search: 'Д.Умаров', replace: '{{officer.full_name}}' },
        ],
        'TUSHUNTIRISH XATI',
        'ТУШУНТИРИШ ХАТИ',
      ),
  },

  // 3. Bayonnoma (1-bet)
  {
    template_code: 'official-bayonnoma-1-bet',
    legacy_titles: [
      'Murojaat bayonnomasi (1-betlik)',
      'Murojaatni qabul qilish bayonnomasi (1 betlik)',
    ],
    title: 'Ko‘zdan kechirish va olish bayonnomasi (1-betlik)',
    title_krill: 'Кўздан кечириш ва олиш баённомаси (1-бетлик)',
    description:
      'Narsa yoki buyumni (telefon apparati, plastik karta) ko‘zdan kechirish va olish to‘g‘risida rasmiy 1 betlik bayonnoma',
    category: 'Bayonnoma',
    template_scope: TemplateScope.APPLICATION_SINGLE,
    file_name: 'bayonnoma_1_bet_lotin.docx',
    file_name_krill: 'bayonnoma_1_bet_krill.docx',
    editable_fields: [
      { key: 'startTime', label: 'Boshlanish vaqti', placeholder: '10:00', defaultValue: '10:00' },
      { key: 'endTime', label: 'Tugallanish vaqti', placeholder: '10:45', defaultValue: '10:45' },
      { key: 'witness1', label: '1-xolis F.I.Sh. va manzili', placeholder: '1-xolis ma’lumotlari' },
      { key: 'witness2', label: '2-xolis F.I.Sh. va manzili', placeholder: '2-xolis ma’lumotlari' },
      {
        key: 'inspectionDescription',
        label: 'Ko‘zdan kechirilgan va olingan ashyo bayoni',
        placeholder:
          'Fuqaroning telefon apparati va bank kartasi xolislar ishtirokida ko‘zdan kechirildi...',
      },
    ],
    buildBuffers: (baseDir) =>
      convertDiskPairOrFallback(
        baseDir,
        '4. BAYONNOMA 1 BET LOTINDA.docx',
        '4. BAYONNOMA 1 BET.docx',
        [
          { search: '«___» _________ 2026 yil', replace: '{{current_date_text}}' },
          { search: '_____________', replace: '{{district.name}}' },
          { search: 'Boshlandi: soat          da', replace: 'Boshlandi: soat {{startTime}} da' },
          { search: 'Tugallandi: soat          da', replace: 'Tugallandi: soat {{endTime}} da' },
          {
            search:
              '1.___________________________________________________________________________________________________________________________________',
            replace: '1. {{witness1}}',
          },
          {
            search:
              '2.___________________________________________________________________________________________________________________________________',
            replace: '2. {{witness2}}',
          },
          {
            search:
              '_____________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________',
            replace: '{{inspectionDescription}}',
          },
          {
            search: '______         __________________',
            replace: '______   {{citizen.full_name}}',
          },
          {
            search: '_________  \t      __________________',
            replace: '______   {{officer.full_name}}',
          },
          {
            search: '_________        __________________',
            replace: '______   {{officer.full_name}}',
          },
        ],
        [
          { search: '«___» _________ 2026 йил', replace: '{{current_date_text}}' },
          { search: '_____________', replace: '{{district.name}}' },
          { search: 'Бошланди: соат          да', replace: 'Бошланди: соат {{startTime}} да' },
          { search: 'Тугалланди: соат          да', replace: 'Тугалланди: соат {{endTime}} да' },
          {
            search:
              '1.___________________________________________________________________________________________________________________________________',
            replace: '1. {{witness1}}',
          },
          {
            search:
              '2.___________________________________________________________________________________________________________________________________',
            replace: '2. {{witness2}}',
          },
          {
            search:
              '_____________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________________',
            replace: '{{inspectionDescription}}',
          },
          {
            search: '______         __________________',
            replace: '______   {{citizen.full_name}}',
          },
          {
            search: '_________  \t      __________________',
            replace: '______   {{officer.full_name}}',
          },
          {
            search: '_________        __________________',
            replace: '______   {{officer.full_name}}',
          },
        ],
        'BAYONNOMA',
        'БАЁННОМА',
      ),
  },

  // 4. Sanksiya (O'g'rilik - JK 169)
  {
    template_code: 'official-sanksiya-ogrilik',
    legacy_titles: [
      'Sanksiya iltimosnomasi (O‘g‘rilik)',
      'Sanksiya qarori (O‘g‘rilik - JK 169-modda)',
    ],
    title: 'Sanksiya qarori (O‘g‘rilik — JK 169-modda)',
    title_krill: 'Санкция қарори (Ўғрилик — ЖК 169-модда)',
    description:
      'Bank sirini tashkil etuvchi ma’lumotlarni to‘plash va hisob raqamlarni muzlatish (HOLD) to‘g‘risida prokuror sanksiyasi qarori',
    category: 'Sanksiya',
    template_scope: TemplateScope.APPLICATION_SINGLE,
    file_name: 'sanksiya_ogrilik_lotin.docx',
    file_name_krill: 'sanksiya_ogrilik_krill.docx',
    editable_fields: [
      {
        key: 'prosecutorInfo',
        label: 'Prokuror unvoni va F.I.Sh.',
        placeholder: 'Qarshi shahar prokurori adliya maslahatchisi U.N.Elmurodov',
      },
    ],
    buildBuffers: (baseDir) =>
      convertDiskPairOrFallback(
        baseDir,
        'Sanksiya O‘G‘RILIK NAMUNA LOTINDA.docx',
        'Санкция ЎҒРИЛИК НАМУНА.docx',
        [
          {
            search: 'Qarshi shahar prokurori  adliya maslahatchisi   U.N.Elmurodov',
            replace: '{{prosecutorInfo}}',
          },
          { search: 'Haqberdiyev Sardor Azim o‘g‘li', replace: '{{citizen.full_name}}' },
          { search: 'S.Haqberdiyev', replace: '{{citizen.short_name}}' },
          {
            search: 'Qashqadaryo viloyati, Qarshi tumani Chaman MFY',
            replace: '{{citizen.address}}',
          },
          { search: '9860.1901.1022.9597', replace: '{{victim_card.card_number}}' },
          { search: 'Jo‘rayeva Navro‘za', replace: '{{victim_card.full_name}}' },
          { search: 'Aloqa banki', replace: '{{victim_card.bank.name}}' },
          { search: 'Aloqabank', replace: '{{victim_card.bank.name}}' },
          { search: '1.474.650', replace: '{{total_stolen_amount}}' },
          { search: '1 474 650', replace: '{{total_stolen_amount}}' },
          { search: 'Qarshi shahri', replace: '{{district.name}}' },
          { search: 'D.Y.Umarov', replace: '{{officer.full_name}}' },
          { search: 'D.Umarov', replace: '{{officer.full_name}}' },
          { search: 'katta tezkor vakili leytenant', replace: '{{officer.position}}' },
        ],
        [
          {
            search: 'Қарши шаҳар прокурори  адлия маслаҳатчиси   У.Н.Элмуродов',
            replace: '{{prosecutorInfo}}',
          },
          { search: 'Ҳақбердиев Сардор Азим ўғли', replace: '{{citizen.full_name}}' },
          { search: 'С.Ҳақбердиев', replace: '{{citizen.short_name}}' },
          {
            search: 'Қашқадарё вилояти, Қарши тумани Чаман МФЙ',
            replace: '{{citizen.address}}',
          },
          { search: '9860.1901.1022.9597', replace: '{{victim_card.card_number}}' },
          { search: 'Жўраева Наврўза', replace: '{{victim_card.full_name}}' },
          { search: 'Алоқа банки', replace: '{{victim_card.bank.name}}' },
          { search: 'Алоқабанк', replace: '{{victim_card.bank.name}}' },
          { search: '1.474.650', replace: '{{total_stolen_amount}}' },
          { search: '1 474 650', replace: '{{total_stolen_amount}}' },
          { search: 'Қарши шаҳри', replace: '{{district.name}}' },
          { search: 'Д.Й.Умаров', replace: '{{officer.full_name}}' },
          { search: 'Д.Умаров', replace: '{{officer.full_name}}' },
          { search: 'катта тезкор вакили лейтенaнт', replace: '{{officer.position}}' },
          { search: 'катта тезкор вакили лейтенант', replace: '{{officer.position}}' },
        ],
        'SANKSIYA QARORI (O‘G‘RILIK)',
        'САНКЦИЯ ҚАРОРИ (ЎҒРИЛИК)',
      ),
  },

  // 5. Sanksiya (Firibgarlik - JK 168)
  {
    template_code: 'official-sanksiya-firibgarlik',
    legacy_titles: [
      'Sanksiya iltimosnomasi (Firibgarlik)',
      'Sanksiya qarori (Firibgarlik - JK 168-modda)',
    ],
    title: 'Sanksiya qarori (Firibgarlik — JK 168-modda)',
    title_krill: 'Санкция қарори (Фирибгарлик — ЖК 168-модда)',
    description:
      'Bank sirini tashkil etuvchi ma’lumotlarni to‘plash, firibgar kartalarini aniqlash va HOLD qilish to‘g‘risida prokuror sanksiyasi qarori',
    category: 'Sanksiya',
    template_scope: TemplateScope.APPLICATION_SINGLE,
    file_name: 'sanksiya_firibgarlik_lotin.docx',
    file_name_krill: 'sanksiya_firibgarlik_krill.docx',
    editable_fields: [
      {
        key: 'prosecutorInfo',
        label: 'Prokuror unvoni va F.I.Sh.',
        placeholder: 'Qarshi tumani prokurori adliya katta maslahatchisi T.J.Murodov',
      },
    ],
    buildBuffers: (baseDir) =>
      convertDiskPairOrFallback(
        baseDir,
        'Sanksiya firibgarlik NAMUNA LOTINDA.docx',
        'Санкция фирибгарлик НАМУНА.docx',
        [
          {
            search: 'Qarshi tumani prokurori  adliya katta maslahatchisi   T.J.Murodov',
            replace: '{{prosecutorInfo}}',
          },
          { search: 'Xusinova Shoxista Ambiyaqulovna', replace: '{{citizen.full_name}}' },
          { search: 'Sh.Xusinova', replace: '{{citizen.short_name}}' },
          {
            search: 'Qashqadaryo viloyati, Qarshi tumani Paxtakor MFY, Jayxun ko‘chasi 31-uy',
            replace: '{{citizen.address}}',
          },
          { search: '9860.1801.1076.0402', replace: '{{fraud_card.card_number}}' },
          { search: 'Tolipov Ziyodbek', replace: '{{fraud_card.full_name}}' },
          { search: 'Trastbank', replace: '{{fraud_card.bank.name}}' },
          { search: '12 600 000', replace: '{{total_stolen_amount}}' },
          { search: '12\u00a0600\u00a0000', replace: '{{total_stolen_amount}}' },
          { search: 'Qarshi tumani', replace: '{{district.name}}' },
          { search: 'D.Y.Umarov', replace: '{{officer.full_name}}' },
          { search: 'D.Umarov', replace: '{{officer.full_name}}' },
        ],
        [
          {
            search: 'Қарши тумани прокурори  адлия катта маслаҳатчиси   Т.Ж.Муродов',
            replace: '{{prosecutorInfo}}',
          },
          { search: 'Хусинова Шохиста Амбияқуловна', replace: '{{citizen.full_name}}' },
          { search: 'Ш.Хусинова', replace: '{{citizen.short_name}}' },
          {
            search: 'Қашқадарё вилояти, Қарши тумани Пахтакор МФЙ, Жайхун кўчаси 31-уй',
            replace: '{{citizen.address}}',
          },
          { search: '9860.1801.1076.0402', replace: '{{fraud_card.card_number}}' },
          { search: 'Толипов Зиёдбек', replace: '{{fraud_card.full_name}}' },
          { search: 'Трастбанк', replace: '{{fraud_card.bank.name}}' },
          { search: '12 600 000', replace: '{{total_stolen_amount}}' },
          { search: '12\u00a0600\u00a0000', replace: '{{total_stolen_amount}}' },
          { search: 'Қарши тумани', replace: '{{district.name}}' },
          { search: 'Д.Й.Умаров', replace: '{{officer.full_name}}' },
          { search: 'Д.Умаров', replace: '{{officer.full_name}}' },
        ],
        'SANKSIYA QARORI (FIRIBGARLIK)',
        'САНКЦИЯ ҚАРОРИ (ФИРИБГАРЛИК)',
      ),
  },

  // 6. DETECTED_CRIME_SINGLE (Aniqlangan jinoyat uchun bildigi / ma'lumotnoma)
  {
    template_code: 'official-detected-crime-raport',
    title: 'Aniqlangan kiberjinoyat ma’lumotnomasi (Bildirgi)',
    title_krill: 'Аниқланган кибержиноят маълумотномаси (Билдирги)',
    description:
      'Tezkor monitoring yoki tadbirda fosh etilgan kiberjinoyat bo‘yicha gumondorlar va ashyoviy dalillar kiritilgan rasmiy ma’lumotnoma',
    category: 'Bildirgi',
    template_scope: TemplateScope.DETECTED_CRIME_SINGLE,
    file_name: 'aniqlangan_jinoyat_bildirgi_lotin.docx',
    file_name_krill: 'aniqlangan_jinoyat_bildirgi_krill.docx',
    editable_fields: [],
    buildBuffers: () => buildDetectedCrimeSingleBuffers(),
  },

  // 7. UNIVERSAL_SINGLE (Ariza va Aniqlangan jinoyat uchun umumiy)
  {
    template_code: 'official-universal-malumotnoma',
    title: 'Tezkor ma’lumotnoma (Umumiy — Ariza va Jinoyat uchun)',
    title_krill: 'Тезкор маълумотнома (Умумий — Ариза ва Жиноят учун)',
    description:
      'Ham fuqaro arizasi, ham aniqlangan kiberjinoyat kartochkasidan bir xil shaklda chiqariladigan universal tezkor ma’lumotnoma',
    category: 'Ma’lumotnoma',
    template_scope: TemplateScope.UNIVERSAL_SINGLE,
    file_name: 'universal_tezkor_malumotnoma_lotin.docx',
    file_name_krill: 'universal_tezkor_malumotnoma_krill.docx',
    editable_fields: [],
    buildBuffers: () => buildUniversalSingleBuffers(),
  },

  // 8. APPLICATION_BULK (reports/28.11.2026 Мурожаатлар.docx qolipida!)
  {
    template_code: 'official-applications-daily-report',
    title: 'Kunlik murojaatlar tahlili (Tumanlar kesimida yig‘ma hisobot)',
    title_krill: 'Кунлик мурожаатлар таҳлили (Туманлар кесимида йиғма ҳисобот)',
    description:
      'Tanlangan bir nechta arizalar (10–500 ta) bo‘yicha yuqorida usullar statistikasi jadvali va pastda tumanlar kesimida guruhlangan to‘liq ma’lumotnoma',
    category: 'Tahliliy hisobot',
    template_scope: TemplateScope.APPLICATION_BULK,
    file_name: 'murojaatlar_tahlili_yigma_lotin.docx',
    file_name_krill: 'murojaatlar_tahlili_yigma_krill.docx',
    editable_fields: [],
    buildBuffers: () => buildApplicationsBulkBuffers(),
  },

  // 9. DETECTED_CRIME_BULK (reports/02.12.2026 Жиноят таҳлили.docx qolipida!)
  {
    template_code: 'official-detected-crimes-analysis',
    title: 'Jinoyat tahlili jadvali (Moddalar va hududlar kesimida)',
    title_krill: 'Жиноят таҳлили жадвали (Моддалар ва ҳудудлар кесимида)',
    description:
      'Tanlangan bir nechta aniqlangan jinoyatlar (10–500 ta) bo‘yicha o‘g‘rilik/firibgarlik statistikasi va 5 ustunli (T/r, Hudud, JK moddasi, Fabula, Izoh) rasmiy tahliliy jadval',
    category: 'Tahliliy hisobot',
    template_scope: TemplateScope.DETECTED_CRIME_BULK,
    file_name: 'jinoyat_tahlili_jadval_lotin.docx',
    file_name_krill: 'jinoyat_tahlili_jadval_krill.docx',
    editable_fields: [],
    buildBuffers: () => buildDetectedCrimesBulkBuffers(),
  },
];

export interface BuiltOfficialSeedTemplateArtifact {
  template_code: string;
  title: string;
  title_krill: string;
  description: string;
  category: string;
  template_scope: TemplateScope;
  lotinFileName: string;
  krillFileName: string;
  lotinBuffer: Buffer;
  krillBuffer: Buffer;
  editable_fields: TemplateEditableField[];
}

export async function buildOfficialSeedTemplates(
  baseDir?: string,
): Promise<BuiltOfficialSeedTemplateArtifact[]> {
  const resolvedDir = baseDir ?? resolveBaseTemplatesDirectory();
  const artifacts: BuiltOfficialSeedTemplateArtifact[] = [];
  for (const def of OFFICIAL_SEED_TEMPLATES) {
    const { lotinBuffer, krillBuffer } = await def.buildBuffers(resolvedDir);
    artifacts.push({
      template_code: def.template_code,
      title: def.title,
      title_krill: def.title_krill,
      description: def.description,
      category: def.category,
      template_scope: def.template_scope,
      lotinFileName: def.file_name,
      krillFileName: def.file_name_krill,
      lotinBuffer,
      krillBuffer,
      editable_fields: def.editable_fields,
    });
  }
  return artifacts;
}
