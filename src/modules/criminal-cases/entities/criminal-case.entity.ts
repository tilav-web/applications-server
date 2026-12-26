import { Column, Entity, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import type { Application, SuspectTreeNode } from '../../applications/application.entity';
import { Citizen } from '../../applications/citizens/citizen.entity';
import { Crime } from '../../applications/crimes/crime.entity';
import { CrimeMethod } from '../../applications/crimes/methods/crime-method.entity';
import type { ApplicationDamage } from '../../applications/damages/application-damage.entity';
import { District } from '../../applications/districts/district.entity';
import { Neighborhood } from '../../applications/neighborhoods/neighborhood.entity';
import type { Transfer } from '../../applications/transfers/transfer.entity';
import type { DetectedCrime } from '../../detected-crimes/entities/detected-crime.entity';
import { InvestigatingOrgan } from '../../detected-crimes/entities/investigating-organ.entity';
import { Investigator } from '../../detected-crimes/entities/investigator.entity';
import { User } from '../../users/user.entity';
import type { CriminalCaseCard } from './criminal-case-card.entity';
import type { CriminalCasePhone } from './criminal-case-phone.entity';

export type CriminalCaseProceduralStage =
  'SENT_TO_COURT' | 'TERMINATED' | 'WANTED' | 'IN_INVESTIGATION' | 'SUSPENDED_UNKNOWN';

export type CriminalCasePlatform =
  'TELEGRAM' | 'INSTAGRAM' | 'OLX' | 'BANK_APP' | 'SMS_CALL' | 'GAME' | 'WEBSITE' | 'OTHER';

export interface PreviousCaseNumberEntry {
  number: string;
  replaced_by: string;
  replaced_at: string;
}

export interface CriminalCaseStatFlags {
  in_mahalla?: string | null;
  public_place?: string | null;
  special_flag?: string | null;
  ng_area_type?: string | null;
  ng_area_name?: string | null;
  special_object_jiem?: string | null;
  iib_flag?: string | null;
  cyber_flag?: string | null;
  market_area?: string | null;
  iio_flag?: string | null;
}

@Entity('criminal_cases')
@Index('UQ_criminal_cases_active_external_stat_id', ['external_stat_id'], {
  unique: true,
  where: '"is_deleted" = false AND "external_stat_id" IS NOT NULL',
})
@Index('IDX_criminal_cases_case_number', ['case_number'])
@Index('IDX_criminal_cases_district_id', ['district_id'])
@Index('IDX_criminal_cases_cyber_district_id', ['cyber_district_id'])
@Index('IDX_criminal_cases_crime_id', ['crime_id'])
@Index('IDX_criminal_cases_initiated_at', ['initiated_at'])
@Index('IDX_criminal_cases_is_solved', ['is_solved'])
@Index('IDX_criminal_cases_procedural_stage', ['procedural_stage'])
@Index('IDX_criminal_cases_crime_method_id', ['crime_method_id'])
@Index('IDX_criminal_cases_platform', ['platform'])
@Index('IDX_criminal_cases_damage_amount', ['damage_amount'])
@Index('IDX_criminal_cases_has_dq_warning', ['has_data_quality_warning'])
@Index('IDX_criminal_cases_created_by_id', ['created_by_id'])
@Index('IDX_criminal_cases_victim_citizen_id', ['victim_citizen_id'])
@Index('IDX_criminal_cases_is_deleted_initiated_at', ['is_deleted', 'initiated_at'])
export class CriminalCase extends BaseEntity {
  /** 1-Shakl A ustuni (`id`, masalan 5877663) — asosiy o'zgarmas deduplikatsiya kaliti */
  @Column({ name: 'external_stat_id', type: 'varchar', length: 64, nullable: true })
  external_stat_id: string | null;

  /** B ustuni: Ҳисоб (masalan, Асосий) */
  @Column({ name: 'account_type', type: 'varchar', length: 80, nullable: true })
  account_type: string | null;

  /** C ustuni: ЖИ рақами (ID998740 -> keyinchalik M0011/2026-232) */
  @Column({ name: 'case_number', type: 'varchar', length: 120, nullable: true })
  case_number: string | null;

  /** ЖИ рақами o'zgarganda avvalgi vaqtinchalik/eski raqamlar tarixi */
  @Column({ name: 'previous_case_numbers', type: 'jsonb', default: () => "'[]'" })
  previous_case_numbers: PreviousCaseNumberEntry[];

  /** e-cyber ishni yangi stat ID bilan qayta bergan bo'lsa — avvalgi `external_stat_id` lar */
  @Column({ name: 'previous_external_stat_ids', type: 'text', array: true, default: () => "'{}'" })
  previous_external_stat_ids: string[];

  /** D ustuni: ЖК 25 м. (suiqasd belgisi) */
  @Column({ name: 'is_attempt_jk25', type: 'varchar', length: 60, nullable: true })
  is_attempt_jk25: string | null;

  /** E ustuni: ЖК моддаси (master `crimes` jadvaliga FK) */
  @Column({ name: 'crime_id', type: 'uuid', nullable: true })
  crime_id: string | null;

  @ManyToOne(() => Crime, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'crime_id' })
  crime: Crime | null;

  @Column({ name: 'crime_article_raw', type: 'varchar', length: 120, nullable: true })
  crime_article_raw: string | null;

  /** F ustuni: қисми */
  @Column({ name: 'crime_part', type: 'varchar', length: 60, nullable: true })
  crime_part: string | null;

  /** G ustuni: банди */
  @Column({ name: 'crime_band', type: 'varchar', length: 60, nullable: true })
  crime_band: string | null;

  /** H ustuni: Содир этилган вақти */
  @Column({ name: 'committed_at', type: 'timestamp with time zone', nullable: true })
  committed_at: Date | null;

  /** AI ustuni: Содир этилган соати (masalan, Тунда) */
  @Column({ name: 'committed_time_note', type: 'varchar', length: 80, nullable: true })
  committed_time_note: string | null;

  /** I ustuni: Қўзғатиш ёки рад этиш (б/в) */
  @Column({ name: 'decision_label', type: 'varchar', length: 160, nullable: true })
  decision_label: string | null;

  /** J ustuni: Қўзғатилган вақти */
  @Column({ name: 'initiated_at', type: 'timestamp with time zone', nullable: true })
  initiated_at: Date | null;

  /** K ustuni: Рўйхатга олинган сана */
  @Column({ name: 'registered_at', type: 'timestamp with time zone', nullable: true })
  registered_at: Date | null;

  /** L ustuni: Вилоят */
  @Column({ name: 'region_name', type: 'varchar', length: 120, nullable: true })
  region_name: string | null;

  /** M ustuni: туман (master `districts` jadvaliga FK) */
  @Column({ name: 'district_id', type: 'uuid', nullable: true })
  district_id: string | null;

  @ManyToOne(() => District, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'district_id' })
  district: District | null;

  /** N ustuni: махалла (master `neighborhoods` jadvaliga FK) */
  @Column({ name: 'neighborhood_id', type: 'uuid', nullable: true })
  neighborhood_id: string | null;

  @ManyToOne(() => Neighborhood, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'neighborhood_id' })
  neighborhood: Neighborhood | null;

  /** AF ustuni: Кибер жиноят тумани (master `districts` jadvaliga FK) */
  @Column({ name: 'cyber_district_id', type: 'uuid', nullable: true })
  cyber_district_id: string | null;

  @ManyToOne(() => District, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'cyber_district_id' })
  cyber_district: District | null;

  /** V ustuni: Сектор */
  @Column({ name: 'sector', type: 'varchar', length: 40, nullable: true })
  sector: string | null;

  /** O ustuni: Карточка статуси */
  @Column({ name: 'card_approval_status', type: 'varchar', length: 120, nullable: true })
  card_approval_status: string | null;

  /** P ustuni: Тергов натижаси */
  @Column({ name: 'investigation_result', type: 'varchar', length: 255, nullable: true })
  investigation_result: string | null;

  /** Q ustuni: Тавсифи (og'irlik darajasi) */
  @Column({ name: 'crime_gravity', type: 'varchar', length: 120, nullable: true })
  crime_gravity: string | null;

  /** R ustuni: Таснифи */
  @Column({ name: 'classification', type: 'varchar', length: 255, nullable: true })
  classification: string | null;

  /** S ustuni: Орган (master `investigating_organs` jadvaliga FK) */
  @Column({ name: 'investigating_organ_id', type: 'uuid', nullable: true })
  investigating_organ_id: string | null;

  @ManyToOne(() => InvestigatingOrgan, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'investigating_organ_id' })
  investigating_organ: InvestigatingOrgan | null;

  /** T ustuni: Кимнинг иш юритувида ФИШ (master `investigators` jadvaliga FK) */
  @Column({ name: 'investigator_id', type: 'uuid', nullable: true })
  investigator_id: string | null;

  @ManyToOne(() => Investigator, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'investigator_id' })
  investigator: Investigator | null;

  @Column({ name: 'investigator_raw', type: 'varchar', length: 255, nullable: true })
  investigator_raw: string | null;

  /** U ustuni: Жиноят матни — asl yozuvda (Kirill/Lotin) o'zgartirishsiz saqlanadi */
  @Column({ name: 'fabula', type: 'text', nullable: true })
  fabula: string | null;

  /** Ikki alifboli (Kirill <-> Lotin) qidiruv va aqlli ariza tavsiyalari uchun normallashtirilgan lotin matni */
  @Column({ name: 'fabula_search_latin', type: 'text', nullable: true })
  fabula_search_latin: string | null;

  /** Fabuladan ajratib olingan 16 xonali karta raqamlari (tezkor qidiruv va tavsiya uchun) */
  @Column({ name: 'extracted_card_numbers', type: 'jsonb', default: () => "'[]'" })
  extracted_card_numbers: string[];

  /** Fabuladan ajratib olingan telefon raqamlari (998XXXXXXXXX) */
  @Column({ name: 'extracted_phone_numbers', type: 'jsonb', default: () => "'[]'" })
  extracted_phone_numbers: string[];

  /** 1-Shakl qo'shimcha statistik bayroqlari (W..AE, AG) */
  @Column({ name: 'stat_flags', type: 'jsonb', default: () => "'{}'" })
  stat_flags: CriminalCaseStatFlags;

  /** AH ustuni: Қўзғатишни рад қилган орган */
  @Column({ name: 'refusal_organ', type: 'varchar', length: 255, nullable: true })
  refusal_organ: string | null;

  /** AJ ustuni + tergov natijasidan aniqlangan fosh etilganlik holati */
  @Column({ name: 'is_solved', type: 'boolean', default: false })
  is_solved: boolean;

  @Column({ name: 'solved_raw', type: 'varchar', length: 40, nullable: true })
  solved_raw: string | null;

  /** Tergov natijasi va kartochka statusidan aniqlangan aniq protsessual bosqich */
  @Column({ name: 'procedural_stage', type: 'varchar', length: 40, nullable: true })
  procedural_stage: CriminalCaseProceduralStage | null;

  /** Fabuladan ajratilgan (yoki qo'lda kiritilgan) zarar summasi */
  @Column({ name: 'damage_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  damage_amount: string | null;

  /** Zarar valyutasi (UZS, USD, EUR, RUB) */
  @Column({ name: 'damage_currency', type: 'varchar', length: 10, nullable: true, default: 'UZS' })
  damage_currency: string | null;

  /** Yagona `crime_methods` master jadvaliga FK (Arizalar bilan bir xil tasniflagich) */
  @Column({ name: 'crime_method_id', type: 'uuid', nullable: true })
  crime_method_id: string | null;

  @ManyToOne(() => CrimeMethod, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'crime_method_id' })
  crime_method: CrimeMethod | null;

  /** Kiber-jinoyat sodir etilgan asosiy platforma (TELEGRAM, INSTAGRAM, BANK_APP, ...) */
  @Column({ name: 'platform', type: 'varchar', length: 60, nullable: true })
  platform: CriminalCasePlatform | null;

  /** Murojaat kanali (102, 112, ...) */
  @Column({ name: 'appeal_channel', type: 'varchar', length: 30, nullable: true })
  appeal_channel: string | null;

  /** Fabulada qayd etilgan murojaat raqami (masalan E№-37390) */
  @Column({ name: 'appeal_number_raw', type: 'varchar', length: 80, nullable: true })
  appeal_number_raw: string | null;

  /** Fabuladan ajratilgan jabrlanuvchi F.I.O */
  @Column({ name: 'victim_full_name', type: 'varchar', length: 255, nullable: true })
  victim_full_name: string | null;

  /** Fabuladan ajratilgan jabrlanuvchi tug'ilgan sanasi */
  @Column({ name: 'victim_birth_date', type: 'date', nullable: true })
  victim_birth_date: string | null;

  /**
   * Jabrlanuvchining master `citizens` yozuvi (AGENTS §1.A.4). Faqat ishonchli moslashda
   * (F.I.SH. + tug'ilgan sana teng, yagona nomzod) to'ldiriladi, aks holda NULL.
   */
  @Column({ name: 'victim_citizen_id', type: 'uuid', nullable: true })
  victim_citizen_id: string | null;

  @ManyToOne(() => Citizen, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'victim_citizen_id' })
  victim_citizen: Citizen | null;

  /** Ma'lumot sifati / nusxa-ko'chirish (copy-paste) ogohlantirishi */
  @Column({ name: 'has_data_quality_warning', type: 'boolean', default: false })
  has_data_quality_warning: boolean;

  @Column({ name: 'data_quality_notes', type: 'varchar', length: 255, nullable: true })
  data_quality_notes: string | null;

  @Column({ name: 'suspect_tree', type: 'jsonb', nullable: true, default: () => "'[]'::jsonb" })
  suspect_tree: SuspectTreeNode[] | null;

  @OneToMany('Transfer', 'criminal_case')
  transfers: Transfer[];

  @OneToMany('ApplicationDamage', 'criminal_case')
  damages: ApplicationDamage[];

  /** Hodimning qo'shimcha izohi (qayta importda saqlab qolinadi) */
  @Column({ name: 'officer_notes', type: 'text', nullable: true })
  officer_notes: string | null;

  // Audit / Mualliflik
  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  created_by_id: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'created_by_id' })
  created_by: User | null;

  @Column({ name: 'updated_by_id', type: 'uuid', nullable: true })
  updated_by_id: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'updated_by_id' })
  updated_by: User | null;

  @Column({ name: 'last_imported_at', type: 'timestamp with time zone', nullable: true })
  last_imported_at: Date | null;

  // Soft delete
  @Column({ name: 'is_deleted', type: 'boolean', default: false })
  is_deleted: boolean;

  @Column({ name: 'deleted_at', type: 'timestamp with time zone', nullable: true })
  deleted_at: Date | null;

  @Column({ name: 'deleted_by_id', type: 'uuid', nullable: true })
  deleted_by_id: string | null;

  // 1 : N bog'langan arizalar
  @OneToMany('Application', 'criminal_case')
  applications: Application[];

  // M : N bog'langan master plastik kartalar va telefonlar
  @OneToMany('CriminalCaseCard', 'criminal_case')
  case_cards: CriminalCaseCard[];

  @OneToMany('CriminalCasePhone', 'criminal_case')
  case_phones: CriminalCasePhone[];

  /** Faqat detal javobida: «Aniqlangan jinoyatlar»dagi bog'langan yozuv */
  detected_crime?: Pick<DetectedCrime, 'id' | 'case_number' | 'detected_at' | 'link_source'> | null;

  /** Ro'yxatda tezkor ko'rsatish uchun virtual maydon */
  linked_applications_count?: number;

  /** Faqat ro'yxat javobida: fabulaning dastlabki 200 belgisi (to'liq matn faqat detailda) */
  fabula_preview?: string | null;
}
