import { formatShortDateDots } from '../templates/template-data.builder';
import { formatDateUzbek } from './transliterate.util';

describe('DOCX date formatters are Tashkent-based (process TZ independent)', () => {
  it('formatShortDateDots uses the Tashkent day', () => {
    expect(formatShortDateDots('2026-11-30T19:00:00.000Z')).toBe('01.12.2026');
    expect(formatShortDateDots('2026-11-30T18:59:00.000Z')).toBe('30.11.2026');
    expect(formatShortDateDots('2026-12-12T00:00:00.000Z')).toBe('12.12.2026');
  });

  it('formatDateUzbek uses the Tashkent day and month', () => {
    expect(formatDateUzbek('2026-11-30T19:00:00.000Z', 'lotin')).toContain('«01» ');
    expect(formatDateUzbek('2026-11-30T19:00:00.000Z', 'lotin')).toContain('2026 yil');
    expect(formatDateUzbek('2026-11-30T19:00:00.000Z', 'krill')).toContain('2026 йил');
  });
});
