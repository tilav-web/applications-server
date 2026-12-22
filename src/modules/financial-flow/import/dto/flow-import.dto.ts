import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import type { FlowEdgeEdit } from '../flow-import.types';

const EDIT_FIELDS: Array<FlowEdgeEdit['field']> = [
  'fromCard',
  'toCard',
  'amount',
  'at',
  'terminal',
  'merchantId',
  'description',
  'provider',
  'targetKind',
  'targetLabel',
];

export class FlowEdgeEditDto {
  @IsString()
  @MaxLength(40)
  edgeId: string;

  @IsIn(EDIT_FIELDS)
  field: FlowEdgeEdit['field'];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  value: string | null;
}

export class FlowImportInputDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => FlowEdgeEditDto)
  edits?: FlowEdgeEditDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @IsString({ each: true })
  excludedEdgeIds?: string[];

  /** edgeId → `SAME:<transferId>` | `SEPARATE` */
  @IsOptional()
  @IsObject()
  decisions?: Record<string, string>;

  /** root karta → ariza id (null — arizasiz) */
  @IsOptional()
  @IsObject()
  rootAssignments?: Record<string, string | null>;

  @IsOptional()
  @IsUUID()
  criminalCaseId?: string | null;
}

export class FlowImportActionDto extends FlowImportInputDto {
  @IsUUID()
  previewId: string;
}
