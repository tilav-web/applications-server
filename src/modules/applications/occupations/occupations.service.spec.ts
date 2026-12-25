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
    const custom = 'svg:3f2b8c1e-0a4d-4e6f-9b7a-1c2d3e4f5a6b';
    expect(cleanIcon(custom)).toBe(custom);
    expect(cleanIcon('svg:../x')).toBeNull();
  });
});
