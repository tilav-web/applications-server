import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { District } from '../../applications/districts/district.entity';

@Entity('investigating_organs')
@Index('IDX_investigating_organs_district_id', ['district_id'])
export class InvestigatingOrgan extends BaseEntity {
  @Column({ name: 'name', type: 'varchar', length: 255, unique: true })
  name: string;

  @Column({ name: 'short_name', type: 'varchar', length: 120, nullable: true })
  short_name: string | null;

  @Column({ name: 'district_id', type: 'uuid', nullable: true })
  district_id: string | null;

  @ManyToOne(() => District, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'district_id' })
  district: District | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  is_active: boolean;
}
