import { luhnValid } from './parsers/flow-value.util';

/** Luhn bo'yicha to'g'ri sintetik karta raqami (testlarda haqiqiy shaxsiy ma'lumot ishlatilmaydi) */
export function syntheticCard(prefix15: string): string {
  for (let d = 0; d <= 9; d++) {
    const c = `${prefix15}${d}`;
    if (luhnValid(c)) return c;
  }
  throw new Error('unreachable');
}
