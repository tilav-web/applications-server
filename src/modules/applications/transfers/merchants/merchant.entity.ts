import { Column, Entity, Index, OneToMany } from 'typeorm';

import { BaseEntity } from '../../../../common/database/base.entity';
import type { Transfer } from '../transfer.entity';

/**
 * Merchant (savdo nuqtasi, Merchant ID) master jadvali.
 * Bazada faqat 1 marta saqlanadi va o'tkazmalar unga `merchant_id` FK orqali bog'lanadi (AGENTS.md 1A-9).
 */
@Entity('merchants')
@Index('UQ_merchants_code', ['code'], { unique: true })
export class Merchant extends BaseEntity {
  /** Normallashtirilgan kod: `normalizeTerminalMerchantCode()` */
  @Column({ name: 'code', type: 'varchar', length: 64 })
  code: string;

  @OneToMany('Transfer', 'merchant')
  transfers: Transfer[];
}
