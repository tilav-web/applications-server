import { Column, Entity, JoinColumn, ManyToOne, Unique } from 'typeorm';

import { BaseEntity } from '../../common/database/base.entity';
import { User } from '../users/user.entity';
import { Extension } from './extension.entity';

@Entity('user_extensions')
@Unique(['user_id', 'extension_id'])
export class UserExtension extends BaseEntity {
  @Column({ name: 'user_id', type: 'uuid' })
  user_id: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ name: 'extension_id', type: 'uuid' })
  extension_id: string;

  @ManyToOne(() => Extension, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'extension_id' })
  extension: Extension;

  @Column({ name: 'is_enabled', type: 'boolean', default: false })
  is_enabled: boolean;

  @Column({ name: 'user_config', type: 'jsonb', default: () => "'{}'" })
  user_config: Record<string, unknown>;
}
