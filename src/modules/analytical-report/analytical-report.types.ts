/**
 * "Таҳлилий маълумот" hisoboti uchun ma'lumotlar. Server `summary` da hisoblab beradi,
 * xodim dialogda tahrirlaydi (bazada yo'q ko'rsatkichlarni qo'lda kiritadi) va shu shaklda
 * DOCX generatsiyasi uchun qaytarib yuboradi.
 */
export interface AnalyticalReportCountItem {
  label: string;
  count: number;
}

export interface AnalyticalReportAgeGroups {
  under18: number;
  from18to30: number;
  from31to40: number;
  from41to50: number;
  from51to60: number;
  over60: number;
}

export interface AnalyticalReportData {
  startDate: string;
  endDate: string;
  applications: {
    total: number;
    prevTotal: number;
    repeat: number;
    topDistricts: AnalyticalReportCountItem[];
  };
  crimes: {
    total: number;
    prevTotal: number;
    theft: number;
    fraud: number;
    otherArticles: AnalyticalReportCountItem[];
    otherRest: number;
  };
  methods: AnalyticalReportCountItem[];
  methodsOther: number;
  solved: {
    operative: number;
    /** ИЦ ҳисоботи бўйича фош этилганлар (bazada yo'q — qo'lda). */
    ic: number | null;
  };
  damage: {
    /** So'mda. */
    total: number;
    /** Qoplangan zarar, so'mda (bazada yo'q — qo'lda). */
    recovered: number | null;
  };
  victimsAge: AnalyticalReportAgeGroups;
  /** Erkin matnli bo'limlar (har qator — alohida xatboshi). Bo'sh bo'lsa bo'lim chiqmaydi. */
  investigationText: string;
  apkText: string;
  closingText: string;
}
