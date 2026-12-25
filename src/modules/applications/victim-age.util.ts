import { toTashkentYmd } from '../../common/utils/tashkent-date.util';

/** Jabrlanuvchi yosh guruhlari: 15 yoshgacha (15 ham), 16–17, 18–29, 30–59, 60 va undan katta */
export type VictimAgeGroup = '0-15' | '16-17' | '18-29' | '30-59' | '60+';

/** Murojaat kunidagi to'liq yosh bo'yicha guruh; sana yo'q yoki noto'g'ri bo'lsa — null */
export function victimAgeGroup(
  birthDate: string | null | undefined,
  at: Date,
): VictimAgeGroup | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthDate ?? '');
  if (!m || Number.isNaN(at.getTime())) return null;
  const today = toTashkentYmd(at);
  const hadBirthday = today.slice(5) >= `${m[2]}-${m[3]}`;
  const age = Number(today.slice(0, 4)) - Number(m[1]) - (hadBirthday ? 0 : 1);
  if (age < 0 || age > 120) return null;
  if (age <= 15) return '0-15';
  if (age <= 17) return '16-17';
  if (age <= 29) return '18-29';
  if (age <= 59) return '30-59';
  return '60+';
}
