import { Column, Entity } from 'typeorm';

import { BaseEntity } from '../../common/database/base.entity';
import { Role } from '../../common/enums/role.enum';

export type ExtensionKind = 'local_bridge' | 'server_tool' | 'ui_helper';

export interface ExtensionConfigOption {
  value: string;
  label: string;
}

export interface ExtensionConfigField {
  key: string;
  label: string;
  type: 'select' | 'number' | 'boolean' | 'string';
  description?: string;
  options?: ExtensionConfigOption[];
  min?: number;
  max?: number;
  placeholder?: string;
}

@Entity('extensions')
export class Extension extends BaseEntity {
  @Column({ type: 'varchar', length: 80, unique: true })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'varchar', length: 40, default: 'local_bridge' })
  kind: ExtensionKind;

  @Column({ type: 'varchar', length: 32, default: '0.1.0' })
  version: string;

  @Column({ name: 'download_url', type: 'varchar', length: 500, nullable: true })
  download_url: string | null;

  @Column({ name: 'is_globally_enabled', type: 'boolean', default: true })
  is_globally_enabled: boolean;

  @Column({ name: 'allowed_roles', type: 'jsonb', default: () => "'[]'" })
  allowed_roles: Role[];

  @Column({ name: 'default_config', type: 'jsonb', default: () => "'{}'" })
  default_config: Record<string, unknown>;

  @Column({ name: 'config_schema', type: 'jsonb', default: () => "'[]'" })
  config_schema: ExtensionConfigField[];

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sort_order: number;
}
