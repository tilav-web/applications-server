import { Column, Entity } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';

/**
 * Arizalar jadvalida qatorlarni belgilash uchun ranglar va ularning ma'nolari master-jadvali.
 * Ma'lumotnomalar sahifasidan boshqariladi.
 */
@Entity('application_row_colors')
export class ApplicationRowColorItem extends BaseEntity {
  @Column({ name: 'code', type: 'varchar', length: 40, unique: true })
  code: string;

  @Column({ name: 'name', type: 'varchar', length: 120 })
  name: string;

  @Column({ name: 'meaning', type: 'varchar', length: 255 })
  meaning: string;

  @Column({ name: 'hex_color', type: 'varchar', length: 20, default: '#F59E0B' })
  hex_color: string;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sort_order: number;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  is_active: boolean;
}
