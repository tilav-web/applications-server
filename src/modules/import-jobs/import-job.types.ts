export type ImportJobEntityType = 'CRIMINAL_CASES' | 'APPLICATIONS' | 'DETECTED_CRIMES';

export type ImportJobStatus = 'QUEUED' | 'PARSING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface ImportProgressUpdate {
  phaseLabel?: string;
  totalRows: number;
  processedRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  caseNumberChangedCount?: number;
}

export type ImportProgressCallback = (update: ImportProgressUpdate) => void;

export interface ImportJobChangedCaseItem {
  id: string;
  external_stat_id?: string | null;
  old_case_number: string | null;
  new_case_number: string;
  synced_applications_count?: number;
}

export interface ImportJobErrorItem {
  rowNumber: number;
  ref?: string | null;
  message: string;
}

export interface ImportJobDetails {
  detectedHeaderRow?: number;
  /** Jinoyat ishlari faylidan «Aniqlangan jinoyatlar»ga yozilgan qatorlar */
  detectedCrimes?: { created: number; updated: number };
  /** Boshqa bo'limda avvaldan borligi uchun o'tkazib yuborilgan qatorlar */
  crossTableConflicts?: number;
  changedCases?: ImportJobChangedCaseItem[];
  errors?: ImportJobErrorItem[];
  errorReportBase64?: string | null;
  errorReportFileName?: string | null;
}

export interface ImportJobState {
  jobId: string;
  entityType: ImportJobEntityType;
  fileName: string;
  fileSize: number;
  userId: string | null;
  authSub: string;
  status: ImportJobStatus;
  phaseLabel: string;
  totalRows: number;
  processedRows: number;
  percent: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  caseNumberChangedCount: number;
  startedAt: string;
  finishedAt: string | null;
  elapsedMs: number;
  estimatedRemainingSec: number | null;
  errorMessage?: string | null;
  linkUrl: string;
  details?: ImportJobDetails;
}
