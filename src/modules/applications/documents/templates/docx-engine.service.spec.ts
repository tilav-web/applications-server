import PizZip from 'pizzip';

import { DocxEngineService } from './docx-engine.service';

function buildMinimalDocxBuffer(
  documentBodyXml: string,
  extraEntries?: Record<string, string>,
): Buffer {
  const zip = new PizZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${documentBodyXml}</w:body>
</w:document>`,
  );
  if (extraEntries) {
    for (const [k, v] of Object.entries(extraEntries)) {
      zip.file(k, v);
    }
  }
  return zip.generate({ type: 'nodebuffer' });
}

function readDocxXml(buffer: Buffer): string {
  const zip = new PizZip(buffer);
  return zip.file('word/document.xml')?.asText() || '';
}

function readDocxText(buffer: Buffer): string {
  return readDocxXml(buffer)
    .replace(/<[^>]+>/g, '')
    .trim();
}

describe('DocxEngineService', () => {
  let service: DocxEngineService;

  beforeEach(() => {
    service = new DocxEngineService();
  });

  describe('renderTemplate', () => {
    it('renders flat keys, nested paths, loops, and replaces missing values with empty strings', () => {
      const tpl = buildMinimalDocxBuffer(
        `<w:p><w:r><w:t>Ariza: {{app_num}}, Fuqaro: {{citizen.full_name}}, Tuman: {{citizen.district.name}}, Yoq: {{missing.tag}}</w:t></w:r></w:p>
         <w:p><w:r><w:t>{{#items}}{{name}}-{{sum}}; {{/items}}</w:t></w:r></w:p>`,
      );

      const out = service.renderTemplate(tpl, {
        app_num: '2026-0001',
        citizen: { full_name: 'Ali Valiyev', district: { name: 'Qarshi sh.' } },
        items: [
          { name: 'Click', sum: 100 },
          { name: 'Payme', sum: 200 },
        ],
      });

      const text = readDocxText(out);
      expect(text).toContain('Ariza: 2026-0001, Fuqaro: Ali Valiyev, Tuman: Qarshi sh., Yoq: ');
      expect(text).toContain('Click-100; Payme-200;');
      expect(text).not.toContain('undefined');
    });

    it('resolves nested loops with parent scopeList lookup (e.g. {{#by_district}}{{#items}})', () => {
      const tpl = buildMinimalDocxBuffer(
        `<w:p><w:r><w:t>{{#by_district}}[{{district_name_upper}}:{{#items}} {{district_item_index}}){{citizen_name}}({{report_date}});{{/items}}] {{/by_district}}</w:t></w:r></w:p>`,
      );

      const out = service.renderTemplate(tpl, {
        report_date: '03.12.2026',
        by_district: [
          {
            district_name_upper: 'QARSHI SHAHRI',
            items: [
              { district_item_index: '1', citizen_name: 'Karimov A.' },
              { district_item_index: '2', citizen_name: 'Tursunov B.' },
            ],
          },
          {
            district_name_upper: 'KOSON TUMANI',
            items: [{ district_item_index: '1', citizen_name: 'Ergashev D.' }],
          },
        ],
      });

      const text = readDocxText(out);
      expect(text).toContain(
        '[QARSHI SHAHRI: 1)Karimov A.(03.12.2026); 2)Tursunov B.(03.12.2026);]',
      );
      expect(text).toContain('[KOSON TUMANI: 1)Ergashev D.(03.12.2026);]');
    });

    it('expands Word table rows (<w:tr>) for multi-record bulk tables', () => {
      const tpl = buildMinimalDocxBuffer(
        `<w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>T/r</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Modda</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>{{#items}}{{index}}</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>{{full_article}}{{/items}}</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>`,
      );

      const out = service.renderTemplate(tpl, {
        items: [
          { index: '1', full_article: '168-modda 3-qismi' },
          { index: '2', full_article: '169-modda 3-qismi' },
          { index: '3', full_article: 'JK 25, 168-modda' },
        ],
      });

      const xml = readDocxXml(out);
      const rowMatches = xml.match(/<w:tr\b/g) || [];
      expect(rowMatches.length).toBe(4); // 1 header + 3 data rows
      const normalized = readDocxText(out).replace(/\s+/g, ' ');
      expect(normalized).toContain('1 168-modda 3-qismi');
      expect(normalized).toContain('2 169-modda 3-qismi');
      expect(normalized).toContain('3 JK 25, 168-modda');
    });

    it('auto-transliterates static XML <w:t> text between Lotin and Kirill while preserving split {{...}} tags', () => {
      const lotinOnlyTpl = buildMinimalDocxBuffer(
        `<w:p>
          <w:r><w:t>TUSHUNTIRISH XATI: Fuqaro </w:t></w:r>
          <w:r><w:t>{{citizen.</w:t></w:r>
          <w:r><w:t>full_name}}</w:t></w:r>
          <w:r><w:t> tomonidan o‘tkazilgan mablag‘: {{total_amount}} so‘m.</w:t></w:r>
        </w:p>`,
      );

      const krillRendered = service.renderTemplate(
        lotinOnlyTpl,
        {
          citizen: { full_name: 'Алиев Вали' },
          total_amount: '5 000 000',
        },
        {
          sourceScript: 'lotin',
          targetScript: 'krill',
        },
      );

      const krillText = readDocxText(krillRendered);
      expect(krillText).toContain('ТУШУНТИРИШ ХАТИ');
      expect(krillText).toContain('Фуқаро');
      expect(krillText).toContain('Алиев Вали');
      expect(krillText).toContain('5 000 000 сўм.');
      expect(krillText).not.toContain('{{');

      const krillOnlyTpl = buildMinimalDocxBuffer(
        `<w:p><w:r><w:t>ЖАМИ МУРОЖААТЛАР СОНИ: {{total_count}} та</w:t></w:r></w:p>`,
      );
      const lotinRendered = service.renderTemplate(
        krillOnlyTpl,
        { total_count: 42 },
        { sourceScript: 'krill', targetScript: 'lotin' },
      );
      const lotinText = readDocxText(lotinRendered);
      expect(lotinText).toContain('JAMI MUROJAATLAR SONI: 42 ta');
    });

    it('blocks prototype pollution tag segments (__proto__, constructor, prototype)', () => {
      const tpl = buildMinimalDocxBuffer(
        `<w:p><w:r><w:t>A={{__proto__}}|B={{constructor.name}}|C={{citizen.prototype}}</w:t></w:r></w:p>`,
      );

      const out = service.renderTemplate(tpl, { citizen: { name: 'Test' } });
      expect(readDocxText(out)).toBe('A=|B=|C=');
    });

    it('rejects ZIP-bomb / excessive-entry archives (> 500 entries)', () => {
      const extra: Record<string, string> = {};
      for (let i = 0; i < 505; i++) {
        extra[`word/dummy_${i}.xml`] = '<x/>';
      }
      const hugeEntriesDocx = buildMinimalDocxBuffer('<w:p><w:r><w:t>Hi</w:t></w:r></w:p>', extra);

      expect(() => service.renderTemplate(hugeEntriesDocx, {})).toThrow(
        /ichki elementlar sonidan oshib ketdi/,
      );
    });
  });

  describe('extractTags & validateTemplate', () => {
    it('extracts tags split across multiple Word XML runs AND tags inside header/footer XML parts', () => {
      const tpl = buildMinimalDocxBuffer(
        `<w:p><w:r><w:t>{{citizen.</w:t></w:r><w:r><w:t>full_name}}</w:t></w:r><w:r><w:t> {{#transfers}}{{amount}}{{/transfers}}</w:t></w:r></w:p>`,
        {
          'word/header1.xml':
            '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{{header.date}}</w:t></w:r></w:p></w:hdr>',
          'word/footer1.xml':
            '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{{footer.officer}}</w:t></w:r></w:p></w:ftr>',
        },
      );

      const tags = service.extractTags(tpl);
      expect(tags).toEqual(
        expect.arrayContaining([
          'citizen.full_name',
          'transfers',
          'amount',
          'header.date',
          'footer.officer',
        ]),
      );

      const validation = service.validateTemplate(tpl);
      expect(validation.valid).toBe(true);
      expect(validation.errors).toEqual([]);
      expect(validation.tags).toContain('citizen.full_name');
    });

    it('reports validation errors for broken template syntax or corrupted buffers', () => {
      const brokenTpl = buildMinimalDocxBuffer(
        '<w:p><w:r><w:t>Unclosed {{citizen.name</w:t></w:r></w:p>',
      );
      const resBroken = service.validateTemplate(brokenTpl);
      expect(resBroken.valid).toBe(false);
      expect(resBroken.errors.length).toBeGreaterThan(0);

      const resCorrupt = service.validateTemplate(Buffer.from('not-a-zip-file'));
      expect(resCorrupt.valid).toBe(false);
      expect(resCorrupt.errors.length).toBeGreaterThan(0);
    });
  });
});
