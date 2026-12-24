import { cleanIcon } from './occupations.service';

describe('cleanIcon', () => {
  it('keeps lucide icon names and drops anything else', () => {
    expect(cleanIcon(' Landmark ')).toBe('Landmark');
    expect(cleanIcon('GraduationCap')).toBe('GraduationCap');
    expect(cleanIcon('')).toBeNull();
    expect(cleanIcon(null)).toBeNull();
    expect(cleanIcon('<script>')).toBeNull();
    expect(cleanIcon('landmark')).toBeNull();
    expect(cleanIcon('A'.repeat(65))).toBeNull();
  });
});
