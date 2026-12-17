import {
  bodyBlocks,
  convertTextsToLatin,
  districtKeyFromName,
  type EnrichCandidate,
  enrichDocumentXml,
  extractCards,
  matchNumber,
  nameAppearsIn,
  parseItSection,
} from './svodka-enrich.util';

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const ENTRY_1 =
  'Е-56816. 2026 йил 15 декабрь куни соат 14:30да тушган хабарга кўра, Қарши шаҳар Каманди МФЙда яшовчи Шарипова Маржона мурожаатида, 9860 6067 5719 2038 картасига 20.000.000 сўм ташлаб алданган.';
const ENTRY_2 =
  'Е-56845. Е-56846. 2026 йил 15 декабрь куни, Қарши шаҳар Мустақиллик МФЙда яшовчи Очилова Хуршида мурожаатида, 240.000 сўм ташлаб алданган.';
const ENTRY_3 =
  'E-19058. 15.12.2026 йил, Косон тумани Обод МФЙда яшовчи Тўраева Жангул мурожаатида, 9.000.000 сўм кредит олинган.';

const BEFORE = p('ҚАШҚАДАРЁ ВИЛОЯТИ ИЧКИ ИШЛАР БОШҚАРМАСИ') + p('Е-18351. Очилган');
const AFTER =
  p('Ўр. Дўстматов Р.Х.') +
  p('ЙЎЛ ТРАНСПОРТ ҲОДИСАЛАРИ БИЛАН') +
  p('БОҒЛИҚ МУРОЖААТЛАР –  32  та.');

const XML =
  '<?xml version="1.0"?><w:document xmlns:w="w"><w:body>' +
  BEFORE +
  p('АХБОРОТ ТЕХНОЛОГИЯЛАРИ ОРҚАЛИ СОДИР ЭТИЛГАН ЖИНОЯТ БЎЙИЧА МУРОЖААТЛАР – 4   та.') +
  p('ҚАРШИ ШАҲРИДА –  3  та.') +
  p(ENTRY_1) +
  p(ENTRY_2) +
  p('КОСОН ТУМАНИ –  1  та.') +
  p(ENTRY_3) +
  AFTER +
  '<w:sectPr><w:pgSz w:w="11906"/></w:sectPr></w:body></w:document>';

function cand(over: Partial<EnrichCandidate>): EnrichCandidate {
  return {
    application_number: 'M0110401/2026-56816',
    prefix: 'M0110401',
    number: '56816',
    citizen_name: 'Шарипова Маржона Толибкизи',
    cards: [],
    crime_method: "Pul ko'paytirish",
    occupation: 'Uy bekasi',
    workplace: null,
    officer_notes: 'Telegram orqali tanishgan',
    awareness: 'Qilinmagan',
    awareness_note: null,
    damage_uzs: 20000000,
    damage_other: null,
    ...over,
  };
}

const QARSHI_SH = new Set(['M0110401']);
const KOSON = new Set(['M0110229']);

describe('svodka-enrich util', () => {
  it('parses the IT appeals section with districts and multi-number paragraphs', () => {
    const section = parseItSection(bodyBlocks(XML))!;
    expect(section.declared).toBe(4);
    expect(section.entries.map((e) => [e.districtKey, e.numbers])).toEqual([
      ['QARSHI SH', ['56816']],
      ['QARSHI SH', ['56845', '56846']],
      ['KOSON T', ['19058']],
    ]);
  });

  it('stops at the next counted section heading', () => {
    const section = parseItSection(bodyBlocks(XML))!;
    expect(section.entries.every((e) => !e.text.includes('БОҒЛИҚ'))).toBe(true);
  });

  it('maps system district names to heading keys', () => {
    expect(districtKeyFromName('Qarshi sh.')).toBe('QARSHI SH');
    expect(districtKeyFromName("G'uzor t.")).toBe('GUZOR T');
    expect(districtKeyFromName("Ko'kdala t.")).toBe('KOKDALA T');
  });

  it('matches names despite spelling differences', () => {
    expect(nameAppearsIn('Тураева Жангул Абдусодиковна', ENTRY_3)).toBe(true);
    expect(nameAppearsIn('Ахадова Сарвиноз', ENTRY_2)).toBe(false);
    expect(nameAppearsIn('Turaeva Jangul', ENTRY_3)).toBe(true);
  });

  it('extracts card numbers with or without spaces', () => {
    expect(extractCards(ENTRY_1)).toEqual(['9860606757192038']);
    expect(extractCards('5614.6838.8087.0639 ва 5414681816124634')).toEqual([
      '5614683880870639',
      '5414681816124634',
    ]);
  });

  it('picks the application of the heading district when the number repeats', () => {
    const guzor = cand({
      application_number: 'M0110207/2026-19058',
      prefix: 'M0110207',
      number: '19058',
      citizen_name: 'Каримов Алишер',
    });
    const koson = cand({
      application_number: 'M0110229/2026-19058',
      prefix: 'M0110229',
      number: '19058',
      citizen_name: 'Тураева Жангул',
    });
    const m = matchNumber('19058', ENTRY_3, [guzor, koson], KOSON);
    expect(m.status).toBe('MATCHED');
    expect(m.application?.application_number).toBe('M0110229/2026-19058');
  });

  it('flags a number whose application belongs to another citizen', () => {
    const other = cand({
      application_number: 'M0110401/2026-56846',
      number: '56846',
      citizen_name: 'Ахадова Сарвиноз',
    });
    expect(matchNumber('56846', ENTRY_2, [other], QARSHI_SH).status).toBe('NAME_MISMATCH');
    expect(matchNumber('99999', ENTRY_2, [other], QARSHI_SH).status).toBe('NOT_FOUND');
  });

  it('inserts fields after each entry and leaves the rest of the document unchanged', () => {
    const section = parseItSection(bodyBlocks(XML))!;
    const [e1, e2, e3] = section.entries;
    const c1 = cand({});
    const c2 = cand({
      application_number: 'M0110401/2026-56845',
      number: '56845',
      citizen_name: 'Очилова Хуршида',
      damage_uzs: 240000,
    });
    const matches = new Map([
      [e1, [matchNumber('56816', e1.text, [c1], QARSHI_SH)]],
      [
        e2,
        [
          matchNumber('56845', e2.text, [c2], QARSHI_SH),
          matchNumber('56846', e2.text, [], QARSHI_SH),
        ],
      ],
      [e3, [matchNumber('19058', e3.text, [], KOSON)]],
    ]);
    const { xml, stats } = enrichDocumentXml(XML, section, matches, 'krill');

    expect(stats).toEqual({ total: 4, matched: 2, nameMismatch: 0, notFound: 2 });
    expect(xml.startsWith('<?xml version="1.0"?><w:document xmlns:w="w"><w:body>' + BEFORE)).toBe(
      true,
    );
    expect(xml).toContain(AFTER + '<w:sectPr>');

    const text = bodyBlocks(xml).map((b) => b.text);
    const i1 = text.indexOf(ENTRY_1);
    expect(text.slice(i1 + 1, i1 + 6)).toEqual([
      'Моддий зарар:  20,000,000.00',
      'Содир этиш усули:  Пул кўпайтириш',
      'Касби:  Уй бекаси',
      'Изоҳ:  Телеграм орқали танишган',
      'Тарғибот:  Қилинмаган',
    ]);
    const i2 = text.indexOf(ENTRY_2);
    expect(text[i2 + 1]).toBe('Е-56845 → M0110401/2026-56845');
    expect(text[i2 + 2]).toBe('Моддий зарар:  240,000.00');
    expect(text).toContain('Е-56846: Тизимда ариза топилмади');
    expect(text[text.indexOf(ENTRY_3) + 1]).toBe('Тизимда ариза топилмади');
  });

  it('converts the whole document to Latin keeping run spacing', () => {
    const xml =
      '<w:p><w:r><w:t xml:space="preserve">Е-56816. Қарши </w:t></w:r><w:r><w:t>шаҳар</w:t></w:r></w:p>';
    expect(bodyBlocks(`<w:body>${convertTextsToLatin(xml)}</w:body>`)[0].text).toBe(
      'E-56816. Qarshi shahar',
    );
  });
});
