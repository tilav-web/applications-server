import { classifyCrimeCategory, createEmptyCrimeBreakdown } from './crime-category.util';

describe('crime-category.util', () => {
  it('classifies Firibgarlik and 168-modda variants as fraud', () => {
    expect(classifyCrimeCategory('Firibgarlik', null)).toBe('fraud');
    expect(classifyCrimeCategory('JK 168-modda', 'Firibgarlik')).toBe('fraud');
    expect(classifyCrimeCategory('168-modda 3-qism', null)).toBe('fraud');
    expect(classifyCrimeCategory('Фирибгарлик', null)).toBe('fraud');
  });

  it("classifies O'g'rilik and 169-modda variants as theft", () => {
    expect(classifyCrimeCategory("O'g'rilik", null)).toBe('theft');
    expect(classifyCrimeCategory('O‘g‘irlik', null)).toBe('theft');
    expect(classifyCrimeCategory('JK 169-modda', null)).toBe('theft');
    expect(classifyCrimeCategory('Ўғирлик', null)).toBe('theft');
  });

  it('classifies other or empty crime articles as other', () => {
    expect(classifyCrimeCategory('165-modda', 'Tovlamachilik')).toBe('other');
    expect(classifyCrimeCategory('278-modda', 'Axborotlashtirish qoidalarini buzish')).toBe(
      'other',
    );
    expect(classifyCrimeCategory(null, null)).toBe('other');
    expect(createEmptyCrimeBreakdown()).toEqual({ fraud: 0, theft: 0, other: 0 });
  });
});
