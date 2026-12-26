import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

import type { ResponsibilityEntityType } from '../../responsibilities/responsibility.types';
import { MAX_WATCH_ITEMS, WATCH_MATCH_STATUSES, type WatchMatchStatus } from '../watch-note.types';

export class CheckWatchQueryDto {
  @IsString()
  @MaxLength(60)
  type: string;

  @IsString()
  @MaxLength(1000)
  value: string;
}

export class RecordMatchesQueryDto {
  @IsIn(['APPLICATION', 'CRIMINAL_CASE', 'DETECTED_CRIME'])
  kind: ResponsibilityEntityType;

  @IsUUID()
  record_id: string;
}

export class DecideMatchesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_WATCH_ITEMS)
  @IsUUID('all', { each: true })
  ids: string[];

  /** NEW — qarorni bekor qilish */
  @IsIn(WATCH_MATCH_STATUSES)
  status: WatchMatchStatus;
}
