import { Column, Entity, Index, OneToMany } from 'typeorm';

import { BaseEntity } from '../../../../common/database/base.entity';
import type { Transfer } from '../transfer.entity';

/**
 * POS-terminal (Terminal ID) master jadvali.
 * Bitta terminal bir nechta firibgarlik o'tkazmalarida uchrashi mumkin — bazada faqat 1 marta saqlanadi
 * va o'tkazmalar unga `payment_terminal_id` FK orqali bog'lanadi (AGENTS.md 1A-9).
 */
@Entity('payment_terminals')
@Index('UQ_payment_terminals_code', ['code'], { unique: true })
export class PaymentTerminal extends BaseEntity {
  /** Normallashtirilgan kod: `normalizeTerminalMerchantCode()` */
  @Column({ name: 'code', type: 'varchar', length: 64 })
  code: string;

  @OneToMany('Transfer', 'payment_terminal')
  transfers: Transfer[];
}
