/**
 * Moliyaviy oqimni fayldan yuklash — oraliq format (Excel va keyinchalik PDF o'quvchilari
 * shu formatga o'giradi). Hamma qiymat ikki ko'rinishda saqlanadi: fayldagi asl matn (`raw`)
 * va normallashtirilgan qiymat — hodim ikkalasini yonma-yon ko'radi.
 */

export type FlowSourceKind = 'xlsx' | 'pdf';

/** Fayldagi bitta katak havolasi */
export interface FlowCellRef {
  /** Qaysi maydon uchun o'qildi: card_from, amount, at, terminal, merchant_id, description, target */
  field: FlowEdgeField | 'card_from' | 'note';
  /** Excel manzili (masalan `C3`) yoki PDF blok identifikatori */
  cell: string;
  /** Fayldagi asl ko'rinish */
  raw: string;
  /** Katak birlashtirilgan (merged) blokdan meros olinganmi */
  merged?: boolean;
  /** PDF: rasm ichidagi joy [sahifa, x, y, kenglik, balandlik] (piksel) */
  rect?: [number, number, number, number, number];
  /** PDF: OCR ishonchi (0–100) */
  confidence?: number;
}

export interface FlowSourceRef {
  sheet: string;
  row: number;
  cells: FlowCellRef[];
}

export type FlowTargetKind = 'CARD' | 'CASH' | 'PLATFORM' | 'CRYPTO' | 'OTHER';

export type FlowEdgeField =
  'amount' | 'at' | 'terminal' | 'merchant_id' | 'description' | 'target' | 'provider';

export interface FlowEdgeDraft {
  /** Barqaror id (`r3g1`): qator + guruh. Tahrir/qaror shu id ga bog'lanadi */
  id: string;
  /** 0 — jabrlanuvchi (boshlang'ich) kartadan chiqim */
  depth: number;
  parentId: string | null;
  fromCard: string | null;
  fromCardRaw: string | null;
  targetKind: FlowTargetKind;
  /** targetKind = CARD bo'lsa 16 raqamli karta */
  toCard: string | null;
  /** Kanal nomi (bankomat / merchant / izoh) */
  targetLabel: string | null;
  targetRaw: string | null;
  amount: number | null;
  amountRaw: string | null;
  currency: string;
  /** ISO 8601, Toshkent vaqti (+05:00) */
  at: string | null;
  atRaw: string | null;
  atPrecision: 'second' | 'minute' | null;
  terminal: string | null;
  merchantId: string | null;
  description: string | null;
  /** To'lov ilovasi / provayder (Excel'da tavsifdan taxmin qilinadi) */
  provider: string | null;
  providerGuessed: boolean;
  note: string | null;
  /** Faylda necha marta takrorlangan (aniq bir xil qatorlar birlashtiriladi) */
  occurrences: number;
  duplicateRows: number[];
  sourceRef: FlowSourceRef;
}

/** Karta egasi haqidagi ma'lumot (Anketa varag'i, reyestrdagi egalar ro'yxati) */
export interface FlowOwnerDraft {
  card: string;
  fullName: string | null;
  pinfl: string | null;
  phone: string | null;
  bank: string | null;
  sources: FlowSourceRef[];
}

/** Pastki reyestrdagi jabrlanuvchi o'tkazmasi — faqat solishtirish uchun */
export interface FlowRegistryRow {
  index: number | null;
  fromCard: string | null;
  amount: number | null;
  at: string | null;
  bank: string | null;
  sourceRef: FlowSourceRef;
  /** Asosiy jadvaldagi mos o'tkazma */
  matchedEdgeId: string | null;
}

/** Karta tuguni (bank — Anketadan yoki fayldan) */
export interface FlowCardNode {
  card: string;
  bank: string | null;
  isRoot: boolean;
  note: string | null;
}

export type FlowIssueSeverity = 'error' | 'warning' | 'info';

export interface FlowIssue {
  id: string;
  severity: FlowIssueSeverity;
  code: FlowIssueCode;
  message: string;
  edgeId?: string;
  card?: string;
  cell?: string;
  /** Hodim qarori talab qilinadimi (o'xshash dublikat, ziddiyat) */
  decision?: FlowDecisionRequest;
}

export type FlowIssueCode =
  | 'CARD_INVALID'
  | 'CARD_LUHN'
  | 'FROM_CARD_MISSING'
  | 'AMOUNT_MISSING'
  | 'AMOUNT_INVALID'
  | 'DATE_MISSING'
  | 'DATE_FUTURE'
  | 'SELF_TRANSFER'
  | 'COLUMNS_SHIFTED'
  | 'CARD_INHERITED'
  | 'TARGET_CHANNEL_ONLY'
  | 'TARGET_SERVICE_GUESSED'
  | 'CHILD_BEFORE_PARENT'
  | 'CHILDREN_EXCEED_PARENT'
  | 'DUP_IN_FILE'
  | 'DUP_EXACT_DB'
  | 'DUP_SIMILAR_DB'
  | 'FILE_ALREADY_IMPORTED'
  | 'REGISTRY_MISSING_IN_CHAIN'
  | 'REGISTRY_AMOUNT_DIFF'
  | 'REGISTRY_TIME_DIFF'
  | 'OWNER_CONFLICT_IN_FILE'
  | 'OWNER_CONFLICT_DB'
  | 'PINFL_INVALID'
  | 'BANK_NEW'
  | 'ROOT_NOT_IN_APPLICATION'
  | 'APPLICATION_FORBIDDEN'
  | 'NO_CHAIN_TABLE'
  | 'CARD_IN_OTHER_CHAINS'
  | 'OCR_LOW_CONFIDENCE'
  | 'PDF_BLOCK_UNREAD'
  | 'NO_PDF_BLOCKS';

export interface FlowDecisionRequest {
  kind: 'SIMILAR_TRANSFER' | 'OWNER_CONFLICT';
  options: Array<{ value: string; label: string }>;
}

/** Excel varag'ining chap panel uchun nusxasi */
export interface FlowSheetSnapshot {
  name: string;
  rowCount: number;
  colCount: number;
  /** [row, col, displayText] — faqat bo'sh bo'lmagan kataklar (1-indeksli) */
  cells: Array<[number, number, string]>;
  merges: string[];
  /** Zanjir jadvali qatorlari oralig'i */
  chainRows: [number, number] | null;
}

/** PDF (rasm-daraxt) ko'rinishi: chap panelda rasm ustiga bloklar chiziladi */
export interface FlowPdfBlock {
  /** 1 dan boshlab, rasmda yuqoridan pastga */
  index: number;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: 'header' | 'root' | 'transfer';
  depth: number;
  edgeId: string | null;
  card: string | null;
}

export interface FlowPdfSnapshot {
  pages: Array<{ index: number; width: number; height: number }>;
  blocks: FlowPdfBlock[];
}

export interface FlowDraft {
  source: { kind: FlowSourceKind; fileName: string; sha256: string; size: number };
  /** Faqat PDF uchun */
  pdf?: FlowPdfSnapshot;
  roots: string[];
  nodes: FlowCardNode[];
  edges: FlowEdgeDraft[];
  owners: FlowOwnerDraft[];
  registry: FlowRegistryRow[];
  issues: FlowIssue[];
  sheets: FlowSheetSnapshot[];
}

/** Hodim tahriri: bitta o'tkazma maydonini o'zgartirish (asl qiymat draft'da qoladi) */
export interface FlowEdgeEdit {
  edgeId: string;
  field:
    | 'fromCard'
    | 'toCard'
    | 'amount'
    | 'at'
    | 'terminal'
    | 'merchantId'
    | 'description'
    | 'provider'
    | 'targetKind'
    | 'targetLabel';
  value: string | null;
}

export interface FlowImportUserInput {
  edits?: FlowEdgeEdit[];
  excludedEdgeIds?: string[];
  /** issueId → tanlangan variant (masalan `SAME:<transferId>` yoki `SEPARATE`) */
  decisions?: Record<string, string>;
  /** root karta → ariza id (null — arizasiz) */
  rootAssignments?: Record<string, string | null>;
  criminalCaseId?: string | null;
}
