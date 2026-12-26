import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';

/**
 * Eslatmalardagi yagona iz (karta, telefon, Telegram va h.k.). `cards` / `phones` ga ATAYLAB yozilmaydi:
 * begona izlar viloyat ro'yxatlari va statistikasiga aralashmasligi kerak. Solishtirish `normalized_value` bo'yicha.
 */
@Entity('watch_objects')
@Index('UQ_watch_objects_type_value', ['type', 'normalized_value'], { unique: true })
@Index('IDX_watch_objects_value', ['normalized_value'])
export class WatchObject extends BaseEntity {
  @Column({ name: 'type', type: 'varchar', length: 60 })
  type: string;

  @Column({ name: 'normalized_value', type: 'varchar', length: 255 })
  normalized_value: string;
}
