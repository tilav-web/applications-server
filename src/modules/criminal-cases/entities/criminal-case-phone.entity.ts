import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { PhoneEntity } from '../../intelligence/entities/phone.entity';
import { CriminalCase } from './criminal-case.entity';
import type { CriminalCaseEntityRole, CriminalCaseEntitySource } from './criminal-case-card.entity';

@Entity('criminal_case_phones')
@Index('UQ_criminal_case_phones_pair', ['criminal_case_id', 'phone_id'], { unique: true })
@Index('IDX_criminal_case_phones_phone_id', ['phone_id'])
export class CriminalCasePhone extends BaseEntity {
  @Column({ name: 'criminal_case_id', type: 'uuid' })
  criminal_case_id: string;

  @ManyToOne(() => CriminalCase, (cc) => cc.case_phones, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'criminal_case_id' })
  criminal_case: CriminalCase;

  @Column({ name: 'phone_id', type: 'uuid' })
  phone_id: string;

  @ManyToOne(() => PhoneEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'phone_id' })
  phone: PhoneEntity;

  @Column({ name: 'role', type: 'varchar', length: 20, default: 'UNKNOWN' })
  role: CriminalCaseEntityRole;

  @Column({ name: 'source', type: 'varchar', length: 20, default: 'FABULA' })
  source: CriminalCaseEntitySource;
}
