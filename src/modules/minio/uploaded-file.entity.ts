import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../common/database/base.entity';
import { District } from '../applications/districts/district.entity';
import { User } from '../users/user.entity';

@Entity('uploaded_files')
@Index('UQ_uploaded_files_file_key', ['file_key'], { unique: true })
@Index('IDX_uploaded_files_district_id', ['district_id'])
@Index('IDX_uploaded_files_uploaded_by_auth_id', ['uploaded_by_auth_id'])
export class UploadedFile extends BaseEntity {
  @Column({ name: 'file_key', type: 'varchar', length: 512, unique: true })
  file_key: string;

  @Column({ name: 'folder', type: 'varchar', length: 120, default: 'attachments' })
  folder: string;

  @Column({ name: 'original_name', type: 'varchar', length: 500, nullable: true })
  original_name: string | null;

  @Column({ name: 'mime_type', type: 'varchar', length: 150, nullable: true })
  mime_type: string | null;

  @Column({ name: 'size_bytes', type: 'bigint', nullable: true })
  size_bytes: string | null;

  @Column({ name: 'uploaded_by_user_id', type: 'uuid', nullable: true })
  uploaded_by_user_id: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'uploaded_by_user_id' })
  uploaded_by_user: User | null;

  @Column({ name: 'uploaded_by_auth_id', type: 'uuid', nullable: true })
  uploaded_by_auth_id: string | null;

  @Column({ name: 'district_id', type: 'uuid', nullable: true })
  district_id: string | null;

  @ManyToOne(() => District, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'district_id' })
  district: District | null;
}
