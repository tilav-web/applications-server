import { BadRequestException } from '@nestjs/common';

import { resolvePeriod } from './staff-overview.service';
import { workTitle } from './staff-timeline.service';

describe('resolvePeriod', () => {
  const now = new Date('2026-12-24T19:30:00Z'); // Toshkentda 25-dekabr 00:30
  const days = (q: object) => {
    const p = resolvePeriod(q, now);
    return [p.start_day, p.end_day];
  };

  it('standart — bugun, oy kelajak kunlarsiz', () => {
    expect(days({})).toEqual(['2026-12-25', '2026-12-25']);
    expect(days({ period: 'week' })).toEqual(['2026-12-19', '2026-12-25']);
    expect(days({ period: 'month' })).toEqual(['2026-12-01', '2026-12-25']);
  });

  it('noto‘g‘ri oraliq rad etiladi', () => {
    expect(() => resolvePeriod({ period: 'custom', startDate: 'x' }, now)).toThrow(
      BadRequestException,
    );
  });
});

describe('workTitle', () => {
  const title = (path: string, details: Record<string, unknown> | null = null) =>
    workTitle({ path, details, entity_type: null });

  it('eksport nomi manzildan olinadi', () => {
    expect(title('/applications/export/excel?x=1')).toBe('Murojaatlar ro‘yxati (Excel)');
    expect(title('/applications/export/cybercontrol-template')).toBe(
      'Kiber nazorat shabloni (Excel)',
    );
    expect(title('/intelligence/dossier/card/1/export/docx')).toBe('Dosye (Word)');
    expect(title('/noma-lum/export')).toBe('Fayl yuklab olindi');
  });

  it('import: nima, fayl va sonlar', () => {
    expect(
      title('/jobs/excel_import:CRIMINAL_CASES', { file_name: 'a.xlsx', created: 2, updated: 0 }),
    ).toBe('Excel import: jinoyat ishlari · a.xlsx · 2 ta yangi');
    expect(title('/import-jobs/upload')).toBe('Excel import');
  });
});
