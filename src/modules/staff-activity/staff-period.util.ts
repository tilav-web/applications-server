import { BadRequestException } from '@nestjs/common';

import {
  resolveTashkentRange,
  tashkentDayEnd,
  toTashkentYmd,
} from '../../common/utils/tashkent-date.util';
import type { StaffPeriodDto } from './dto/staff-activity-query.dto';

export interface ResolvedPeriod {
  start: Date;
  end: Date;
  start_day: string;
  end_day: string;
}

export function resolvePeriod(q: StaffPeriodDto, now = new Date()): ResolvedPeriod {
  const range = resolveTashkentRange(q.period ?? 'today', q.startDate, q.endDate, now);
  if (!range) throw new BadRequestException('Davr noto‘g‘ri ko‘rsatilgan');
  // Oy tanlanganda kelajak kunlar ko'rsatilmaydi
  const today = tashkentDayEnd(toTashkentYmd(now));
  const end = range.end > today && range.start <= today ? today : range.end;
  return {
    start: range.start,
    end,
    start_day: toTashkentYmd(range.start),
    end_day: toTashkentYmd(end),
  };
}
