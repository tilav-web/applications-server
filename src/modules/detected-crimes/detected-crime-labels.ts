import { CrimeGravity } from '../../common/enums/crime-gravity.enum';
import {
  type DetectedCrimeMeasureType,
  DetectedCrimeQualification,
} from './entities/detected-crime.entity';
import type { EvidenceType } from './entities/detected-crime-evidence.entity';
import type { DetentionStatus, SuspectCrimeRole } from './entities/detected-crime-suspect.entity';

export const DC_QUALIFICATION_LABELS: Record<DetectedCrimeQualification, string> = {
  [DetectedCrimeQualification.CRIMINAL]: 'Jinoyat (JK)',
  [DetectedCrimeQualification.PRE_INVESTIGATION]: 'Tekshiruvda',
  [DetectedCrimeQualification.ADMINISTRATIVE]: "Ma'muriy (MJTK)",
};

export const DC_GRAVITY_LABELS: Record<CrimeGravity, string> = {
  [CrimeGravity.UNCHA_OGIR_BOLMAGAN]: "Uncha og'ir bo'lmagan",
  [CrimeGravity.ORTA_OGIR]: "O'rta og'ir",
  [CrimeGravity.OGIR]: "Og'ir",
  [CrimeGravity.JUDA_OGIR]: "O'ta og'ir",
};

export const DC_SUSPECT_ROLE_LABELS: Record<SuspectCrimeRole, string> = {
  TASHKILOTCHI: 'Tashkilotchi',
  ADMIN: 'Admin / Operator',
  IJROCHI: 'Ijrochi',
  VOSITACHI: 'Vositachi (Drop)',
  KARTA_EGASI: 'Karta egasi (Dropper)',
  BOSHQA: 'Boshqa',
};

export const DC_DETENTION_STATUS_LABELS: Record<DetentionStatus, string> = {
  USHLANGAN: 'Ushlangan (Qamoqda)',
  QIDIRUVDA: 'Qidiruvda',
  TILXATDA: 'Munosib xulq-atvor tilxatida',
  OZODLIKDA: 'Ozodlikda',
  ANIQLANMOQDA: 'Aniqlanmoqda',
};

export const DC_MEASURE_TYPE_LABELS: Record<DetectedCrimeMeasureType, string> = {
  CARD_BLOCKED: 'Chora: Karta / bank hisobi bloklandi',
  CHANNEL_BLOCKED: 'Chora: Telegram kanal / bot / sayt bloklashga yuborildi',
  DEVICE_SEIZED: "Chora: Telefon / kompyuter olib qo'yildi",
  EXPERTISE_ORDERED: 'Chora: Ekspertiza tayinlandi',
  SUSPECT_DETAINED: 'Chora: Gumonlanuvchi ushlandi',
  SENT_TO_INVESTIGATION: "Chora: Tergovga yuborildi (JI qo'zg'atildi)",
  SENT_TO_COURT: 'Chora: Sudga yuborildi (MJTK / JK)',
  DAMAGE_RECOVERED: 'Chora: Zarar qoplandi',
  TRANSFERRED_AGENCY: "Chora: Boshqa organga o'tkazildi",
  OTHER: 'Chora: Boshqa operativ chora',
};

export const DC_EVIDENCE_TYPE_LABELS: Record<EvidenceType, string> = {
  PHONE: 'Dalil: Mobil telefon (IMEI)',
  LAPTOP_PC: 'Dalil: Noutbuk / Kompyuter',
  SIM_CARD: 'Dalil: SIM-karta',
  STORAGE_MEDIA: 'Dalil: Fleshka / Qattiq disk',
  CRYPTO_WALLET: 'Dalil: Kripto-hamyon / Birja akkaunti',
  BANK_CARD: 'Dalil: Plastik karta',
  SCREENSHOT_VIDEO: 'Dalil: Skrinshot / Video / Kanal yozuvi',
  DOCUMENT: 'Dalil: Hujjat / Bayonnoma',
  CASH: "Dalil: Naqd pul mablag'i",
  OTHER: 'Dalil: Boshqa ashyoviy dalil',
};
