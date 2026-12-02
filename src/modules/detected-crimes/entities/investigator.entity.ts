import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { District } from '../../applications/districts/district.entity';
import { InvestigatingOrgan } from './investigating-organ.entity';

@Entity('investigators')
@Index('IDX_investigators_organ_id', ['investigating_organ_id'])
@Index('IDX_investigators_district_id', ['district_id'])
@Index('IDX_investigators_full_name', ['full_name'])
export class Investigator extends BaseEntity {
  @Column({ name: 'full_name', type: 'varchar', length: 200 })
  full_name: string;

  @Column({ name: 'position', type: 'varchar', length: 120, nullable: true })
  position: string | null;

  @Column({ name: 'rank', type: 'varchar', length: 100, nullable: true })
  rank: string | null;

  @Column({ name: 'phone_number', type: 'varchar', length: 30, nullable: true })
  phone_number: string | null;

  @Column({ name: 'investigating_organ_id', type: 'uuid', nullable: true })
  investigating_organ_id: string | null;

  @ManyToOne(() => InvestigatingOrgan, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'investigating_organ_id' })
  investigating_organ: InvestigatingOrgan | null;

  @Column({ name: 'district_id', type: 'uuid', nullable: true })
  district_id: string | null;

  @ManyToOne(() => District, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'district_id' })
  district: District | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  is_active: boolean;
}
