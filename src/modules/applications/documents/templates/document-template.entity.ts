import { Column, Entity, Index } from 'typeorm';

import { BaseEntity } from '../../../../common/database/base.entity';
import { numericTransformer } from '../../../../common/database/numeric.transformer';
import { TemplateScope } from '../../../../common/enums/template-scope.enum';

export interface TemplateEditableField {
  key: string;
  label: string;
  label_krill?: string;
  placeholder?: string;
  placeholder_krill?: string;
  type?: 'text' | 'number' | 'date';
  required?: boolean;
  category?: 'citizen' | 'incident' | 'card' | 'officer';
  defaultValue?: string;
  defaultValueKrill?: string;
}

@Entity('document_templates')
@Index('IDX_document_templates_scope_active', ['template_scope', 'is_active'])
@Index('UQ_document_templates_code', ['template_code'], {
  unique: true,
  where: '"template_code" IS NOT NULL',
})
export class DocumentTemplate extends BaseEntity {
  @Column({ name: 'title', type: 'varchar', length: 255 })
  title: string;

  @Column({ name: 'title_krill', type: 'varchar', length: 255, nullable: true })
  title_krill: string | null;

  @Column({ name: 'description', type: 'text', nullable: true })
  description: string | null;

  @Column({
    name: 'category',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  category: string | null;

  @Column({
    name: 'template_scope',
    type: 'varchar',
    length: 40,
    default: TemplateScope.APPLICATION_SINGLE,
  })
  template_scope: TemplateScope;

  @Column({
    name: 'template_code',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  template_code: string | null;

  @Column({ name: 'file_key', type: 'varchar', length: 500 })
  file_key: string;

  @Column({ name: 'file_key_krill', type: 'varchar', length: 500, nullable: true })
  file_key_krill: string | null;

  @Column({ name: 'file_name', type: 'varchar', length: 255 })
  file_name: string;

  @Column({ name: 'file_name_krill', type: 'varchar', length: 255, nullable: true })
  file_name_krill: string | null;

  @Column({ name: 'file_size', type: 'bigint', default: 0, transformer: numericTransformer })
  file_size: number;

  @Column({ name: 'file_size_krill', type: 'bigint', default: 0, transformer: numericTransformer })
  file_size_krill: number;

  @Column({ name: 'version', type: 'int', default: 1 })
  version: number;

  @Column({ name: 'doc_key', type: 'varchar', length: 100, nullable: true })
  doc_key: string | null;

  @Column({ name: 'doc_key_krill', type: 'varchar', length: 100, nullable: true })
  doc_key_krill: string | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  is_active: boolean;

  @Column({
    name: 'available_tags',
    type: 'jsonb',
    default: () => "'[]'",
  })
  available_tags: string[];

  @Column({
    name: 'available_tags_krill',
    type: 'jsonb',
    default: () => "'[]'",
  })
  available_tags_krill: string[];

  @Column({
    name: 'editable_fields',
    type: 'jsonb',
    default: () => "'[]'",
  })
  editable_fields: TemplateEditableField[];

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  created_by_id: string | null;
}
