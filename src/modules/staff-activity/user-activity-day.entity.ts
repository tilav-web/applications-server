import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';

import { User } from '../users/user.entity';

/** Hodimning bir kunlik faol vaqti (Toshkent kuni). Yozish: StaffActivityService.ping */
@Entity('user_activity_days')
@Index('IDX_user_activity_days_day', ['day'])
export class UserActivityDay {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  user_id!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @PrimaryColumn({ name: 'day', type: 'date' })
  day!: string;

  @Column({ name: 'first_active_at', type: 'timestamp with time zone' })
  first_active_at!: Date;

  @Column({ name: 'last_active_at', type: 'timestamp with time zone' })
  last_active_at!: Date;

  /** Harakat bo'lgan turli daqiqalar soni */
  @Column({ name: 'active_minutes', type: 'int', default: 1 })
  active_minutes!: number;

  /** Bo'lim -> daqiqa: {"applications": 34} */
  @Column({ name: 'sections', type: 'jsonb', default: () => "'{}'" })
  sections!: Record<string, number>;

  /** Soat (Toshkent, 0-23) -> daqiqa: {"14": 22} */
  @Column({ name: 'hours', type: 'jsonb', default: () => "'{}'" })
  hours!: Record<string, number>;
}
