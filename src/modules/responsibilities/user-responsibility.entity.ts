import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../common/database/base.entity';
import { nullableNumericTransformer } from '../../common/database/numeric.transformer';
import { Crime } from '../applications/crimes/crime.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { User } from '../users/user.entity';
import type {
  ResponsibilityCriterion,
  ResponsibilityEntityType,
  ResponsibilitySource,
} from './responsibility.types';

/** Hodimning bitta mas'uliyati: qaysi turdagi yozuvlar qaysi mezon bo'yicha unga tegishli. */
@Entity('user_responsibilities')
@Index('IDX_user_resp_entity', ['entity_type', 'criterion'])
export class UserResponsibility extends BaseEntity {
  @Column({ name: 'user_id', type: 'uuid' })
  user_id: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;

  @Column({ name: 'entity_type', type: 'varchar', length: 20 })
  entity_type: ResponsibilityEntityType;

  @Column({ name: 'criterion', type: 'varchar', length: 20 })
  criterion: ResponsibilityCriterion;

  @Column({ name: 'crime_method_id', type: 'uuid', nullable: true })
  crime_method_id: string | null;

  @ManyToOne(() => CrimeMethod, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'crime_method_id' })
  crime_method?: CrimeMethod | null;

  @Column({ name: 'crime_id', type: 'uuid', nullable: true })
  crime_id: string | null;

  @ManyToOne(() => Crime, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'crime_id' })
  crime?: Crime | null;

  @Column({
    name: 'min_amount',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
    transformer: nullableNumericTransformer,
  })
  min_amount: number | null;

  /** ADMIN — admin belgilagan (hodim o'zgartirsa ogohlantirish chiqadi), SELF — hodimning o'zi */
  @Column({ name: 'source', type: 'varchar', length: 10, default: 'SELF' })
  source: ResponsibilitySource;

  @Column({ name: 'assigned_by_id', type: 'uuid', nullable: true })
  assigned_by_id: string | null;
}
