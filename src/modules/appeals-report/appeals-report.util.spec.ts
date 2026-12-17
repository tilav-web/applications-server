import JSZip from 'jszip';

import {
  type AppealsReportRow,
  buildAppealsReportDocx,
  districtHeading,
  districtKey,
  eNumber,
  formatDamage,
  groupRows,
  toScript,
} from './appeals-report.util';

function row(over: Partial<AppealsReportRow> = {}): AppealsReportRow {
  return {
    id: 'a1',
    application_number: 'M0110401/2026-57001',
    date: '2026-12-16',
    description: 'фукаро картасидан 1 780 000 сум пул ечилган',
    officer_notes: 'Номалум шахслар П2П орқали ечиб кетган',
    repeat_type: 'PRIMARY',
    awareness: "IIB targ'ibot qilgan, bilmasdan bosgan yoki tashlab bergan",
    awareness_note: null,
    group_district: 'Qarshi sh.',
    citizen_name: 'Игамбирдиева Хуршида Сайфуллаевна',
    citizen_district: 'Qarshi sh.',
    neighborhood: 'Xontepa MFY',
    crime_title: "O'g'rilik",
    crime_method: 'Nomalum usul orqali',
    occupation: 'Uy bekasi',
    workplace: null,
    damage_uzs: 1780000,
    damage_other: null,
    ...over,
  };
}

async function documentText(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('word/document.xml')!.async('string');
  return [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('');
}

describe('appeals-report util', () => {
  it('derives E-number from the application number', () => {
    expect(eNumber('M0110401/2026-57001')).toBe('Е-57001');
    expect(eNumber('M0110233/2026-06639')).toBe('Е-6639');
    expect(eNumber(null)).toBe('Е-?');
  });

  it('formats damage like the sample (1,780,000.00)', () => {
    expect(formatDamage(1780000)).toBe('1,780,000.00');
    expect(formatDamage(0)).toBe('0.00');
  });

  it('builds district headings in both scripts', () => {
    expect(districtHeading('Qarshi sh.', 'krill')).toBe('ҚАРШИ ШАҲРИДА');
    expect(districtHeading("G'uzor t.", 'krill')).toBe('ҒУЗОР ТУМАНИДА');
    expect(districtHeading("Ko'kdala t.", 'lotin')).toBe("KO'KDALA TUMANIDA");
    expect(districtKey("Yakkabog' t.")).toBe('YAKKABOG T');
  });

  it('keeps E in E-numbers when converting to Latin', () => {
    expect(toScript('Е-57001. Такрорий', 'lotin')).toBe('E-57001. Takroriy');
  });

  it('converts system values to the requested script', () => {
    expect(toScript('Uy bekasi', 'krill')).toBe('Уй бекаси');
    expect(toScript('Уй бекаси', 'lotin')).toBe('Uy bekasi');
    expect(toScript('Uy bekasi', 'lotin')).toBe('Uy bekasi');
  });

  it('orders district groups like the svodka', () => {
    const groups = groupRows([
      row({ id: '1', group_district: 'Kitob t.' }),
      row({ id: '2', group_district: 'Koson t.' }),
      row({ id: '3', group_district: 'Qarshi sh.' }),
      row({ id: '4', group_district: null }),
    ]);
    expect(groups.map(([d]) => d)).toEqual(['Qarshi sh.', 'Koson t.', 'Kitob t.', null]);
  });

  it('writes the Cyrillic report with fields under each application', async () => {
    const text = await documentText(
      await buildAppealsReportDocx(
        [
          row(),
          row({
            id: 'a2',
            application_number: 'M0110229/2026-19124',
            group_district: 'Koson t.',
            crime_title: 'Boshqa',
            crime_method: "Boshqa yo'llar orqali",
            repeat_type: 'REPEAT',
            damage_uzs: 0,
            occupation: null,
            awareness: null,
            officer_notes: null,
          }),
        ],
        '2026-12-16',
        'krill',
      ),
    );
    expect(text).toContain('МУРОЖААТЛАР – 2 та.');
    expect(text).toContain('16.12.2026 йил');
    expect(text).toContain('(Ўғрилик) билан боғлиқ – 1 та');
    expect(text).toContain('жиноят ҳолати мавжуд бўлмаган – 1 та');
    expect(text).toContain('Такрорий – 1 та');
    expect(text).toContain('ҚАРШИ ШАҲРИДА – 1 та.');
    expect(text).toContain('Е-57001');
    expect(text).toContain('Қарши шаҳар Хонтепа МФЙда');
    expect(text).toContain('Моддий зарар:  1,780,000.00');
    expect(text).toContain('Содир этиш усули:  Номалум усул орқали');
    expect(text).toContain('Касби:  Уй бекаси');
    expect(text).toContain('Изоҳ:  Номалум шахслар П2П орқали ечиб кетган');
    // Namunada yo'q: jinoyat ishi qatori va paragraf oxiridagi ariza raqami
    expect(text).not.toContain('Жиноят иши');
    expect(text).not.toContain('(M0110401/2026-57001)');
    expect(text).toContain('Касби:  киритилмаган');
  });

  it('writes the Latin report', async () => {
    const text = await documentText(await buildAppealsReportDocx([row()], '2026-12-16', 'lotin'));
    expect(text).toContain('MUROJAATLAR – 1 ta.');
    expect(text).toContain('E-57001');
    expect(text).toContain('QARSHI SHAHRIDA');
    expect(text).toContain('Moddiy zarar:  1,780,000.00');
    expect(text).toContain('Kasbi:  Uy bekasi');
    expect(text).toContain('Igambirdiyeva Xurshida');
  });

  it('produces a valid document when there are no applications', async () => {
    const text = await documentText(await buildAppealsReportDocx([], '2026-12-16', 'krill'));
    expect(text).toContain('МУРОЖААТЛАР – 0 та.');
    expect(text).toContain('ариза қайд этилмаган');
  });
});
