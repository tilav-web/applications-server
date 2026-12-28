/** Murojaatda o'tkazma va zarar yozuvi bo'lmasa, hodim nima uchun yo'qligini belgilaydi */
export const APPLICATION_DAMAGE_STATUSES = ['NONE', 'UNKNOWN'] as const;

export type ApplicationDamageStatus = (typeof APPLICATION_DAMAGE_STATUSES)[number];

export const APPLICATION_DAMAGE_STATUS_LABELS: Record<ApplicationDamageStatus, string> = {
  NONE: 'Zarar yo‘q',
  UNKNOWN: 'Summasi noma’lum',
};
