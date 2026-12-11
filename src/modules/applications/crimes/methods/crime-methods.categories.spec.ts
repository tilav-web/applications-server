import { CrimeMethodsService } from './crime-methods.service';

describe('CrimeMethodsService.resolveCrimeCategories', () => {
  it('uses the linked crimes with the same rule as statistics counters', () => {
    expect(
      CrimeMethodsService.resolveCrimeCategories({
        name: 'Telegram orqali',
        group_name: 'Internet',
        crimes: [
          { article: '168-modda', title: 'Firibgarlik' },
          { article: '169-modda', title: "O'g'rilik" },
        ] as never,
      }).sort(),
    ).toEqual(['fraud', 'theft']);
  });

  it('falls back to the method name / group when no crime is linked', () => {
    expect(
      CrimeMethodsService.resolveCrimeCategories({
        name: 'Kartadan o‘g‘irlash',
        group_name: '',
        crimes: [],
      }),
    ).toEqual(['theft']);
  });

  it('shows a generic method (no crime, neutral name) in every category', () => {
    expect(
      CrimeMethodsService.resolveCrimeCategories({
        name: 'Boshqa usul',
        group_name: 'Umumiy',
        crimes: [],
      }),
    ).toEqual(['fraud', 'theft', 'other']);
  });
});
