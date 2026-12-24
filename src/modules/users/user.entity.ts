import { Column, Entity, JoinColumn, JoinTable, ManyToMany, OneToOne } from 'typeorm';

import { BaseEntity } from '../../common/database/base.entity';
import { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import { District } from '../applications/districts/district.entity';
import { Auth } from '../auth/auth.entity';

@Entity('users')
export class User extends BaseEntity {
  @Column({ name: 'first_name', type: 'varchar', length: 100, nullable: true })
  first_name: string | null;

  @Column({ name: 'last_name', type: 'varchar', length: 100, nullable: true })
  last_name: string | null;

  @Column({ name: 'phone_number', type: 'varchar', length: 30, nullable: true })
  phone_number: string | null;

  @Column({ name: 'auth_id', type: 'uuid', unique: true })
  auth_id: string;

  @OneToOne(() => Auth, (auth: Auth) => auth.user, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'auth_id' })
  auth: Auth;

  @ManyToMany(() => District, { cascade: false })
  @JoinTable({
    name: 'user_assigned_districts',
    joinColumn: { name: 'user_id', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'district_id', referencedColumnName: 'id' },
  })
  assigned_districts: District[];

  @ManyToMany(() => CrimeMethod, { cascade: false })
  @JoinTable({
    name: 'user_assigned_crime_methods',
    joinColumn: { name: 'user_id', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'crime_method_id', referencedColumnName: 'id' },
  })
  assigned_crime_methods: CrimeMethod[];

  @Column({ name: 'telegram_chat_id', type: 'varchar', length: 64, nullable: true })
  telegram_chat_id: string | null;

  @Column({ name: 'telegram_username', type: 'varchar', length: 100, nullable: true })
  telegram_username: string | null;

  @Column({ name: 'telegram_first_name', type: 'varchar', length: 120, nullable: true })
  telegram_first_name: string | null;

  @Column({ name: 'telegram_link_token', type: 'varchar', length: 64, nullable: true })
  telegram_link_token: string | null;

  @Column({
    name: 'telegram_link_expires_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  telegram_link_expires_at: Date | null;

  @Column({ name: 'notification_prefs', type: 'jsonb', default: () => "'{}'" })
  notification_prefs: Record<string, unknown>;

  /** Interfeys ko'rinishi: rejim, asosiy rang, sirt uslubi (UpdateUiPreferencesDto). */
  @Column({ name: 'ui_prefs', type: 'jsonb', default: () => "'{}'" })
  ui_prefs: Record<string, unknown>;
}
