import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../common/database/base.entity';
import { numericTransformer } from '../../../common/database/numeric.transformer';
import type { DetectedCrime } from '../../detected-crimes/entities/detected-crime.entity';
import type { Application } from '../application.entity';

@Entity('application_documents')
@Index('IDX_application_documents_application_id', ['application_id'])
@Index('IDX_application_documents_detected_crime_id', ['detected_crime_id'])
export class ApplicationDocument extends BaseEntity {
  @Column({ name: 'application_id', type: 'uuid', nullable: true })
  application_id: string | null;

  @ManyToOne('Application', 'documents', { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'application_id' })
  application: Application | null;

  @Column({ name: 'detected_crime_id', type: 'uuid', nullable: true })
  detected_crime_id: string | null;

  @ManyToOne('DetectedCrime', { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'detected_crime_id' })
  detected_crime: DetectedCrime | null;

  @Column({ name: 'title', type: 'varchar', length: 255 })
  title: string;

  @Column({ name: 'file_name', type: 'varchar', length: 255 })
  file_name: string;

  @Column({ name: 'file_key', type: 'varchar', length: 500 })
  file_key: string;

  @Column({ name: 'file_url', type: 'varchar', length: 1000 })
  file_url: string;

  @Column({ name: 'file_type', type: 'varchar', length: 20, default: 'docx' })
  file_type: string;

  @Column({ name: 'size', type: 'bigint', default: 0, transformer: numericTransformer })
  size: number;

  @Column({ name: 'version', type: 'int', default: 1 })
  version: number;

  @Column({ name: 'doc_key', type: 'varchar', length: 100, nullable: true })
  doc_key: string | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  created_by_id: string | null;
}
