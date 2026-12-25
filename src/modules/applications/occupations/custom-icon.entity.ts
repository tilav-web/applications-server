import { Column, Entity } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';

/** Hodim yuklagan SVG ikonka. Kasb / toifaning `icon` ustuniga `svg:<id>` bo'lib yoziladi. */
@Entity('custom_icons')
export class CustomIcon extends BaseEntity {
  @Column({ name: 'name', type: 'varchar', length: 100 })
  name: string;

  @Column({ name: 'svg', type: 'text' })
  svg: string;

  /** SVG matnining SHA-256 xeshi — bir xil ikonka ikki marta saqlanmaydi */
  @Column({ name: 'sha256', type: 'varchar', length: 64, unique: true, select: false })
  sha256: string;
}
