import { Column, Entity, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import type { SuspectTreeNode } from '../../applications/application.entity';
import type { Crime } from '../../applications/crimes/crime.entity';
import type { CrimeMethod } from '../../applications/crimes/methods/crime-method.entity';
import type { District } from '../../applications/districts/district.entity';
import { ApplicationDocument } from '../../applications/documents/application-document.entity';
import type { Neighborhood } from '../../applications/neighborhoods/neighborhood.entity';
import { ApplicationStatus } from '../../applications/statuses/application-status.entity';
import {
  cleanCrimeBand,
  cleanCrimePart,
  parseGravity,
  parseJk25Flag,
} from '../../criminal-cases/case-field.util';
import type {
  CriminalCase,
  PreviousCaseNumberEntry,
} from '../../criminal-cases/entities/criminal-case.entity';
import { User } from '../../users/user.entity';
import { DetectedCrimeEvidence } from './detected-crime-evidence.entity';
import { DetectedCrimeStatus } from './detected-crime-status.entity';
import { DetectedCrimeSuspect } from './detected-crime-suspect.entity';
import { DetectionSource } from './detection-source.entity';
import type { InvestigatingOrgan } from './investigating-organ.entity';
import type { Investigator } from './investigator.entity';

export type DetectedCrimeMeasureType =
  | 'CARD_BLOCKED'
  | 'CHANNEL_BLOCKED'
  | 'DEVICE_SEIZED'
  | 'EXPERTISE_ORDERED'
  | 'SUSPECT_DETAINED'
  | 'SENT_TO_INVESTIGATION'
  | 'SENT_TO_COURT'
  | 'DAMAGE_RECOVERED'
  | 'TRANSFERRED_AGENCY'
  | 'OTHER';

export interface DetectedCrimeMeasure {
  id: string;
  measure_type: DetectedCrimeMeasureType;
  title: string;
  date?: string | null;
  reference_number?: string | null;
  notes?: string | null;
}

/**
 * Ish nega «Aniqlangan»da turibdi: hisobotda fosh etilgan (REPORT), importda moddasi tanlangan
 * (ARTICLE) yoki hodim belgilagan (STAFF). Hisobotdagi «yo'q» faqat REPORT bog'lanishni uzadi.
 */
export type DetectedLinkSource = 'REPORT' | 'ARTICLE' | 'STAFF';

export enum DetectedCrimeQualification {
  PRE_INVESTIGATION = 'PRE_INVESTIGATION',
  CRIMINAL = 'CRIMINAL',
  ADMINISTRATIVE = 'ADMINISTRATIVE',
}

/**
 * Aniqlangan jinoyat — jinoyat ishining keyingi bosqichi. Modda, hudud, fabula, zarar kabi umumiy
 * ma'lumotlar faqat ishda turadi (pastdagi getterlar), bu jadvalda faqat aniqlanganga xos maydonlar.
 * Bog'lanish `criminal_cases.is_solved` bilan doim bir xil: `syncDetectedLinks` orqali o'zgaradi.
 */
@Entity('detected_crimes')
@Index('IDX_detected_crimes_is_deleted_date', ['is_deleted', 'detected_at'])
@Index('IDX_detected_crimes_status_id', ['status_id'])
@Index('IDX_detected_crimes_deadline_at', ['deadline_at'])
@Index('UQ_detected_crimes_criminal_case_id', ['criminal_case_id'], { unique: true })
@Index('UQ_detected_crimes_active_case_number', ['case_number'], {
  unique: true,
  where: '"is_deleted" = false AND "case_number" IS NOT NULL',
})
export class DetectedCrime extends BaseEntity {
  /** Ichki kod (AJ-YYYY-NNNN). J.I. raqami — ishda. */
  @Column({ name: 'case_number', type: 'varchar', length: 60, nullable: true })
  case_number: string | null;

  @Column({ name: 'criminal_case_id', type: 'uuid' })
  criminal_case_id: string;

  @ManyToOne('CriminalCase', { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'criminal_case_id' })
  criminal_case: CriminalCase;

  @Column({ name: 'link_source', type: 'varchar', length: 10, default: 'REPORT' })
  link_source: DetectedLinkSource;

  // Bildirgi (Raport) va KUSP / E-material rekvizitlari (JPK 322-m. 4-b.)
  @Column({ name: 'report_number', type: 'varchar', length: 120, nullable: true })
  report_number: string | null;

  @Column({ name: 'report_date', type: 'timestamp with time zone', nullable: true })
  report_date: Date | null;

  @Column({ name: 'kusp_number', type: 'varchar', length: 120, nullable: true })
  kusp_number: string | null;

  @Column({
    name: 'detected_at',
    type: 'timestamp with time zone',
    default: () => 'CURRENT_TIMESTAMP',
  })
  detected_at: Date;

  // Huquqiy malaka (Tekshiruvda / JK / MJTK)
  @Column({
    name: 'qualification_type',
    type: 'varchar',
    length: 30,
    default: DetectedCrimeQualification.CRIMINAL,
  })
  qualification_type: DetectedCrimeQualification;

  @Column({ name: 'mjtk_article', type: 'varchar', length: 150, nullable: true })
  mjtk_article: string | null;

  // Aniqlash usuli / manbasi
  @Column({ name: 'detection_source_id', type: 'uuid', nullable: true })
  detection_source_id: string | null;

  @ManyToOne(() => DetectionSource, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'detection_source_id' })
  detection_source: DetectionSource | null;

  @Column({ name: 'channel_or_source_url', type: 'varchar', length: 500, nullable: true })
  channel_or_source_url: string | null;

  // Aniqlangan jinoyatning o'z alohida statusi va ko'rilgan choralar
  @Column({ name: 'crime_status_id', type: 'uuid', nullable: true })
  crime_status_id: string | null;

  @ManyToOne(() => DetectedCrimeStatus, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'crime_status_id' })
  crime_status: DetectedCrimeStatus | null;

  @Column({ name: 'measures', type: 'jsonb', default: () => "'[]'" })
  measures: DetectedCrimeMeasure[];

  // Eski legacy ustunlar (orqaga moslik uchun saqlanadi)
  @Column({ name: 'status_id', type: 'uuid', nullable: true })
  status_id: string | null;

  @ManyToOne(() => ApplicationStatus, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'status_id' })
  application_status: ApplicationStatus | null;

  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decision_note: string | null;

  @Column({ name: 'deadline_at', type: 'timestamp with time zone', nullable: true })
  deadline_at: Date | null;

  @Column({ name: 'sla_days', type: 'int', nullable: true })
  sla_days: number | null;

  @Column({ name: 'extended_until', type: 'timestamp with time zone', nullable: true })
  extended_until: Date | null;

  @Column({ name: 'extension_reason', type: 'text', nullable: true })
  extension_reason: string | null;

  @Column({ name: 'prosecutor_approval_number', type: 'varchar', length: 120, nullable: true })
  prosecutor_approval_number: string | null;

  @Column({ name: 'closed_at', type: 'timestamp with time zone', nullable: true })
  closed_at: Date | null;

  // Aniqlagan va kiritgan xodimlar
  @Column({ name: 'detected_by_id', type: 'uuid', nullable: true })
  detected_by_id: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'detected_by_id' })
  detected_by: User | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  created_by_id: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'created_by_id' })
  created_by: User | null;

  @Column({ name: 'is_deleted', type: 'boolean', default: false })
  is_deleted: boolean;

  @Column({ name: 'deleted_at', type: 'timestamp with time zone', nullable: true })
  deleted_at: Date | null;

  @Column({ name: 'deleted_by_id', type: 'uuid', nullable: true })
  deleted_by_id: string | null;

  // Bog'langan gumonlanuvchilar va ashyoviy dalillar
  @OneToMany(() => DetectedCrimeSuspect, (s) => s.detected_crime, { cascade: true })
  suspects: DetectedCrimeSuspect[];

  @OneToMany(() => DetectedCrimeEvidence, (e) => e.detected_crime, { cascade: true })
  evidences: DetectedCrimeEvidence[];

  @OneToMany(() => ApplicationDocument, (doc) => doc.detected_crime)
  documents: ApplicationDocument[];

  // ===== Jinoyat ishidan o'qiladigan umumiy maydonlar (criminal_case yuklangan bo'lishi kerak) =====

  /** Ro'yxat va xabarlarda ko'rinadigan nom */
  get title(): string {
    const number = this.criminal_case?.case_number || this.criminal_case?.external_stat_id;
    return number ? `J.I. № ${number}` : this.case_number || 'Raqamsiz';
  }
  get decision_number(): string | null {
    return this.criminal_case?.case_number ?? null;
  }
  get previous_decision_numbers(): PreviousCaseNumberEntry[] {
    return this.criminal_case?.previous_case_numbers ?? [];
  }
  get decision_date(): Date | null {
    return this.criminal_case?.initiated_at ?? null;
  }
  get external_stat_id(): string | null {
    return this.criminal_case?.external_stat_id ?? null;
  }
  get account_type(): string | null {
    return this.criminal_case?.account_type ?? null;
  }
  get description(): string | null {
    return this.criminal_case?.fabula ?? null;
  }
  get committed_at(): Date | null {
    return this.criminal_case?.committed_at ?? null;
  }
  get committed_time_note(): string | null {
    return this.criminal_case?.committed_time_note ?? null;
  }
  get registered_at(): Date | null {
    return this.criminal_case?.registered_at ?? null;
  }
  get crime_id(): string | null {
    return this.criminal_case?.crime_id ?? null;
  }
  get crime(): Crime | null {
    return this.criminal_case?.crime ?? null;
  }
  get crime_part(): string | null {
    return cleanCrimePart(this.criminal_case?.crime_part ?? null);
  }
  get crime_band(): string | null {
    return cleanCrimeBand(this.criminal_case?.crime_band ?? null);
  }
  get is_attempt_jk25(): boolean {
    return parseJk25Flag(this.criminal_case?.is_attempt_jk25 ?? null);
  }
  /** Tanilsa — `CrimeGravity` kodi, aks holda ishdagi matn */
  get crime_gravity(): string | null {
    const raw = this.criminal_case?.crime_gravity ?? null;
    return parseGravity(raw) ?? raw;
  }
  get crime_category_label(): string | null {
    return this.criminal_case?.classification ?? null;
  }
  get crime_method_id(): string | null {
    return this.criminal_case?.crime_method_id ?? null;
  }
  get crime_method(): CrimeMethod | null {
    return this.criminal_case?.crime_method ?? null;
  }
  get district_id(): string | null {
    return this.criminal_case?.district_id ?? null;
  }
  get district(): District | null {
    return this.criminal_case?.district ?? null;
  }
  get cyber_district_id(): string | null {
    return this.criminal_case?.cyber_district_id ?? null;
  }
  get cyber_district(): District | null {
    return this.criminal_case?.cyber_district ?? null;
  }
  get neighborhood_id(): string | null {
    return this.criminal_case?.neighborhood_id ?? null;
  }
  get neighborhood(): Neighborhood | null {
    return this.criminal_case?.neighborhood ?? null;
  }
  get sector(): number | null {
    const n = Number(this.criminal_case?.sector);
    return n >= 1 && n <= 4 ? n : (this.neighborhood?.sector ?? null);
  }
  get investigating_organ_id(): string | null {
    return this.criminal_case?.investigating_organ_id ?? null;
  }
  get investigating_organ(): InvestigatingOrgan | null {
    return this.criminal_case?.investigating_organ ?? null;
  }
  get investigator_id(): string | null {
    return this.criminal_case?.investigator_id ?? null;
  }
  get investigator(): Investigator | null {
    return this.criminal_case?.investigator ?? null;
  }
  get card_approval_status(): string | null {
    return this.criminal_case?.card_approval_status ?? null;
  }
  get investigation_result(): string | null {
    return this.criminal_case?.investigation_result ?? null;
  }
  get platform(): string | null {
    return this.criminal_case?.platform ?? null;
  }
  get suspect_tree(): SuspectTreeNode[] {
    return this.criminal_case?.suspect_tree ?? [];
  }
  get officer_notes(): string | null {
    return this.criminal_case?.officer_notes ?? null;
  }
  /** Faqat so'mdagi zarar: jami summalarga boshqa valyuta aralashmaydi */
  get estimated_damage(): number | null {
    const cc = this.criminal_case;
    if (cc?.damage_amount == null) return null;
    return (cc.damage_currency ?? 'UZS').toUpperCase() === 'UZS' ? Number(cc.damage_amount) : null;
  }
}
