import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { Card } from '../../applications/transfers/cards/card.entity';
import { CriminalCase } from './criminal-case.entity';

export type CriminalCaseEntityRole = 'VICTIM' | 'SUSPECT' | 'TRANSIT' | 'UNKNOWN';
export type CriminalCaseEntitySource = 'FABULA' | 'MANUAL';

@Entity('criminal_case_cards')
@Index('UQ_criminal_case_cards_pair', ['criminal_case_id', 'card_id'], { unique: true })
@Index('IDX_criminal_case_cards_card_id', ['card_id'])
export class CriminalCaseCard extends BaseEntity {
  @Column({ name: 'criminal_case_id', type: 'uuid' })
  criminal_case_id: string;

  @ManyToOne(() => CriminalCase, (cc) => cc.case_cards, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'criminal_case_id' })
  criminal_case: CriminalCase;

  @Column({ name: 'card_id', type: 'uuid' })
  card_id: string;

  @ManyToOne(() => Card, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'card_id' })
  card: Card;

  @Column({ name: 'role', type: 'varchar', length: 20, default: 'UNKNOWN' })
  role: CriminalCaseEntityRole;

  @Column({ name: 'source', type: 'varchar', length: 20, default: 'FABULA' })
  source: CriminalCaseEntitySource;
}
