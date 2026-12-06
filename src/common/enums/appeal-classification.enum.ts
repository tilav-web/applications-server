/**
 * O'zbekiston Respublikasi "Jismoniy va yuridik shaxslarning murojaatlari to'g'risida"gi Qonuni
 * (O'RQ-445) asosida murojaat takroriylik darajalari.
 */
export enum ApplicationRepeatType {
  /** Birlamchi — holat bo'yicha ilk murojaat */
  PRIMARY = 'PRIMARY',
  /** Takroriy — avvalgi qarordan norozilik / muddatida ko'rilmaganlik bo'yicha qayta murojaat */
  REPEAT = 'REPEAT',
  /** Dublikat — ayni bir murojaatning ko'chirma nusxasi (102 + portal + prokuratura) */
  DUPLICATE = 'DUPLICATE',
  /** Qo'shimcha — avvalgi arizaga yangi fakt, karta, o'tkazma yoki dalil qo'shish */
  SUPPLEMENTAL = 'SUPPLEMENTAL',
}

export const REPEAT_TYPE_LABELS: Record<ApplicationRepeatType, string> = {
  [ApplicationRepeatType.PRIMARY]: 'Birlamchi',
  [ApplicationRepeatType.REPEAT]: 'Takroriy',
  [ApplicationRepeatType.DUPLICATE]: 'Dublikat',
  [ApplicationRepeatType.SUPPLEMENTAL]: "Qo'shimcha",
};
