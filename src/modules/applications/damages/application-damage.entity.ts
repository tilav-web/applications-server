import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { numericTransformer } from '../../../common/database/numeric.transformer';
import { ApplicationDamageType } from '../../../common/enums/damage-type.enum';
import type { Application } from '../application.entity';
import type { CriminalCase } from '../../criminal-cases/entities/criminal-case.entity';
import type { DetectedCrime } from '../../detected-crimes/entities/detected-crime.entity';
import { Bank } from '../transfers/banks/bank.entity';
import { PaymentProvider } from '../transfers/payment_providers/payment_provider.entity';

/**
 * Bank kartasidan pul yechilmasdan yetkazilgan moddiy zarar bandlari
 * (masalan: fuqaro nomiga onlayn kredit, Uzum Nasiya, Alif Nasiya, tovar/xizmat aldovi).
 * Bitta arizada 0, 1 yoki bir nechta band bo'lishi mumkin.
 */
@Entity('application_damages')
@Index('IDX_application_damages_application_id', ['application_id'])
@Index('IDX_application_damages_criminal_case_id', ['criminal_case_id'])
@Index('IDX_application_damages_detected_crime_id', ['detected_crime_id'])
@Index('IDX_application_damages_damage_type', ['damage_type'])
@Index('IDX_application_damages_bank_id', ['bank_id'])
@Index('IDX_application_damages_payment_provider_id', ['payment_provider_id'])
export class ApplicationDamage extends BaseEntity {
  @Column({ name: 'application_id', type: 'uuid', nullable: true })
  application_id: string | null;

  @ManyToOne('Application', 'damages', {
    nullable: true,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'application_id' })
  application: Application | null;

  @Column({ name: 'criminal_case_id', type: 'uuid', nullable: true })
  criminal_case_id: string | null;

  @ManyToOne('CriminalCase', {
    nullable: true,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'criminal_case_id' })
  criminal_case: CriminalCase | null;

  @Column({ name: 'detected_crime_id', type: 'uuid', nullable: true })
  detected_crime_id: string | null;

  @ManyToOne('DetectedCrime', {
    nullable: true,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'detected_crime_id' })
  detected_crime: DetectedCrime | null;

  @Column({
    name: 'damage_type',
    type: 'varchar',
    length: 40,
    default: ApplicationDamageType.ONLINE_CREDIT,
  })
  damage_type: ApplicationDamageType;

  /** Kredit/nasiya rasmiylashtirilgan bank, platforma yoki tashkilot nomi (masalan: Uzum Nasiya, TBC Bank) */
  @Column({ name: 'organization_name', type: 'varchar', length: 255, nullable: true })
  organization_name: string | null;

  @Column({ name: 'bank_id', type: 'uuid', nullable: true })
  bank_id: string | null;

  @ManyToOne(() => Bank, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'bank_id' })
  bank: Bank | null;

  @Column({ name: 'payment_provider_id', type: 'uuid', nullable: true })
  payment_provider_id: string | null;

  @ManyToOne(() => PaymentProvider, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'payment_provider_id' })
  payment_provider: PaymentProvider | null;

  @Column({
    name: 'amount',
    type: 'decimal',
    precision: 18,
    scale: 2,
    transformer: numericTransformer,
  })
  amount: number;

  @Column({
    name: 'currency',
    type: 'varchar',
    length: 10,
    default: 'UZS',
  })
  currency: string;

  /** Shartnoma raqami, buyurtma ID yoki kredit raqami */
  @Column({ name: 'contract_number', type: 'varchar', length: 120, nullable: true })
  contract_number: string | null;

  /** Zarar yetkazilgan / kredit rasmiylashtirilgan sana (YYYY-MM-DD) */
  @Column({ name: 'damage_date', type: 'varchar', length: 20, nullable: true })
  damage_date: string | null;

  /** Nima xarid qilingani yoki qo'shimcha tafsilot (masalan: iPhone 15 Pro, 12 oylik nasiya) */
  @Column({ name: 'description', type: 'text', nullable: true })
  description: string | null;

  /** Zarar oluvchi do'kon / merchant / telefon / rekvizit (ixtiyoriy, firibgarni aniqlash uchun) */
  @Column({ name: 'recipient_info', type: 'varchar', length: 255, nullable: true })
  recipient_info: string | null;

  @Column({ name: 'order', type: 'int', default: 0 })
  order: number;
}
