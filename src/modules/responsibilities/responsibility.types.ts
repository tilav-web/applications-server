export const RESPONSIBILITY_ENTITY_TYPES = [
  'APPLICATION',
  'CRIMINAL_CASE',
  'DETECTED_CRIME',
] as const;
export type ResponsibilityEntityType = (typeof RESPONSIBILITY_ENTITY_TYPES)[number];

export const RESPONSIBILITY_CRITERIA = ['CRIME_METHOD', 'CRIME', 'MIN_AMOUNT', 'REPEAT'] as const;
export type ResponsibilityCriterion = (typeof RESPONSIBILITY_CRITERIA)[number];

export type ResponsibilitySource = 'ADMIN' | 'SELF';

export const ENTITY_LABELS: Record<ResponsibilityEntityType, string> = {
  APPLICATION: 'Murojaatlar',
  CRIMINAL_CASE: 'Qo‘zg‘atilgan jinoyatlar',
  DETECTED_CRIME: 'Aniqlangan jinoyatlar',
};

export interface ResponsibilityInput {
  entity_type: ResponsibilityEntityType;
  criterion: ResponsibilityCriterion;
  crime_method_id?: string | null;
  crime_id?: string | null;
  min_amount?: number | null;
}

/** Bir xil mas'uliyatni taniydigan kalit (dublikatni yo'qotish va farqni hisoblash uchun) */
export function responsibilityKey(r: ResponsibilityInput): string {
  const value =
    r.criterion === 'CRIME_METHOD'
      ? r.crime_method_id
      : r.criterion === 'CRIME'
        ? r.crime_id
        : r.criterion === 'MIN_AMOUNT'
          ? Number(r.min_amount)
          : '';
  return `${r.entity_type}|${r.criterion}|${value ?? ''}`;
}

export function formatSum(amount: number): string {
  return `${new Intl.NumberFormat('uz-UZ').format(Math.round(amount))} so‘m`;
}
