import { Column, Entity, Index, OneToMany } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { CrimeGravity } from '../../../common/enums/crime-gravity.enum';
import type { Application } from '../application.entity';

export type CrimeScope = 'APPLICATION' | 'CRIMINAL_CODE';

@Entity('crimes')
@Index('UQ_crimes_article_scope_not_null', ['article', 'scope'], {
  unique: true,
  where: '"article" IS NOT NULL AND "article" <> \'\'',
})
@Index('IDX_crimes_scope', ['scope'])
export class Crime extends BaseEntity {
  @Column({
    name: 'article',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  article: string | null;

  @Column({
    name: 'title',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  title: string | null;

  @Column({
    name: 'category',
    type: 'varchar',
    length: 150,
    nullable: true,
  })
  category: string | null;

  @Column({
    type: 'enum',
    enum: CrimeGravity,
    default: CrimeGravity.ORTA_OGIR,
    nullable: true,
    name: 'gravity',
  })
  gravity: CrimeGravity | null;

  @Column({
    name: 'description',
    type: 'text',
    nullable: true,
  })
  description: string | null;

  @Column({
    name: 'sort_order',
    type: 'int',
    default: 0,
  })
  sort_order: number;

  /**
   * 'APPLICATION'   — 1-bosqich: Arizalar tezkor jinoyat turlari (Firibgarlik, O'g'rilik, Boshqa...)
   * 'CRIMINAL_CODE' — 2-bosqich: Qo'zg'atilgan / Aniqlangan jinoyatlar JK moddalari (168-modda, 169-modda...)
   */
  @Column({
    name: 'scope',
    type: 'varchar',
    length: 30,
    default: 'APPLICATION',
  })
  scope: CrimeScope;

  @OneToMany('Application', 'crime')
  applications: Application[];
}
