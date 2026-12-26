import type { ResponsibilityEntityType } from './responsibility.types';

/**
 * YAGONA moslik qoidasi: "bu yozuv kimga tegishli" (xabar, svodka) ham, "Menga tegishli" filtri ham
 * shu yerdagi SQL bo'laklaridan foydalanadi — xabar bilan ro'yxat bir-biridan farq qilmasligi uchun.
 * Mezonlar "yoki" bilan ishlaydi. `a` — yozuv jadvalining aliasi.
 */

export const RECORD_TABLES: Record<ResponsibilityEntityType, string> = {
  APPLICATION: 'applications',
  CRIMINAL_CASE: 'criminal_cases',
  // Modda, hudud va zarar ishdan olinadi: ko'rinish ikkala jadvalni birlashtiradi
  DETECTED_CRIME: 'detected_crime_details',
};

/** Yozuvning zarar summasi (so'm) */
export function amountSql(kind: ResponsibilityEntityType, a: string): string {
  if (kind === 'CRIMINAL_CASE') {
    return `(CASE WHEN ${a}.damage_currency IS NULL OR UPPER(${a}.damage_currency) = 'UZS' THEN COALESCE(${a}.damage_amount, 0) ELSE 0 END)`;
  }
  if (kind === 'DETECTED_CRIME') return `COALESCE(${a}.estimated_damage, 0)`;
  return `((SELECT COALESCE(SUM(t.amount), 0) FROM transfers t WHERE (t.id = ${a}.transfer_id OR t.application_id = ${a}.id) AND COALESCE(t.is_transit, false) = false AND (t.currency IS NULL OR UPPER(t.currency) = 'UZS')) + (SELECT COALESCE(SUM(d.amount), 0) FROM application_damages d WHERE d.application_id = ${a}.id AND (d.currency IS NULL OR UPPER(d.currency) = 'UZS')))`;
}

/**
 * Takroriy: murojaatning o'zi takroriy deb belgilangan yoki qabul qiluvchi karta BOSHQA voqeada ham bor.
 * Murojaat va undan qo'zg'atilgan jinoyat ishi bitta voqea — o'zaro takroriy hisoblanmaydi.
 */
export function repeatSql(kind: ResponsibilityEntityType, a: string): string {
  // Jinoyat ishi (aniqlangani ham shu ish): har qator uchun emas, bir marta hisoblanadigan IN
  const isApp = kind === 'APPLICATION';
  const otherApp = isApp
    ? `AND oa.id <> ${a}.id`
    : 'AND oa.criminal_case_id IS DISTINCT FROM t.criminal_case_id';
  const otherCase = isApp
    ? `AND oc.id IS DISTINCT FROM ${a}.criminal_case_id`
    : 'AND oc.id <> t.criminal_case_id';
  const from = `FROM transfers t
    JOIN transfers t2 ON t2.receiver_card_id = t.receiver_card_id AND t2.id <> t.id`;
  const elsewhere = `(
      EXISTS (SELECT 1 FROM applications oa WHERE oa.is_deleted = false AND (oa.id = t2.application_id OR oa.transfer_id = t2.id) ${otherApp})
      OR EXISTS (SELECT 1 FROM criminal_cases oc WHERE oc.is_deleted = false AND oc.id = t2.criminal_case_id ${otherCase})
    )`;
  if (!isApp) {
    const caseId = kind === 'CRIMINAL_CASE' ? `${a}.id` : `${a}.criminal_case_id`;
    return `(${caseId} IN (SELECT t.criminal_case_id ${from} WHERE t.criminal_case_id IS NOT NULL AND ${elsewhere}))`;
  }
  return `(COALESCE(${a}.repeat_type::text, 'PRIMARY') <> 'PRIMARY' OR EXISTS (
    SELECT 1 ${from} WHERE (t.id = ${a}.transfer_id OR t.application_id = ${a}.id) AND ${elsewhere}
  ))`;
}

/** Yozuv tegishli bo'lgan tumanlar (jinoyat ishida kiber hudud ham hisoblanadi) */
export function districtColumns(kind: ResponsibilityEntityType, a: string): string[] {
  return kind === 'APPLICATION'
    ? [`${a}.district_id`]
    : [`${a}.district_id`, `${a}.cyber_district_id`];
}

/** So'rov parametri: `mine=1` */
export function isMineFlag(value?: unknown): boolean {
  return value === '1' || value === 'true';
}
