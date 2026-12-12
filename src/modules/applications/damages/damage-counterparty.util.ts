import { ApplicationDamageType } from '../../../common/enums/damage-type.enum';

/**
 * Zarar yozuvi bitta kontragentga (bank YOKI to'lov provayderi) bog'lanadi — ikkalasi bir vaqtda emas.
 * Ikkalasi ham mavjud bo'lsa (masalan, tashkilot nomi ikkala jadvalda topilsa):
 * nasiya / tovar-xizmat zararlari uchun provayder, qolganlari (kredit, naqd va b.) uchun bank tanlanadi.
 */
export function pickDamageCounterparty(
  damageType: ApplicationDamageType,
  bankId: string | null,
  providerId: string | null,
): { bank_id: string | null; payment_provider_id: string | null } {
  if (bankId && providerId) {
    const preferProvider =
      damageType === ApplicationDamageType.INSTALLMENT ||
      damageType === ApplicationDamageType.GOODS_SERVICE;
    return preferProvider
      ? { bank_id: null, payment_provider_id: providerId }
      : { bank_id: bankId, payment_provider_id: null };
  }
  return { bank_id: bankId, payment_provider_id: providerId };
}
