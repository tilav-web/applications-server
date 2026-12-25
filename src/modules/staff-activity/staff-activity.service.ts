import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { normalizeSection } from './activity-sections';

@Injectable()
export class StaffActivityService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Joriy daqiqani faol deb belgilaydi. Vaqtni baza belgilaydi; bir daqiqa bir necha oynadan
   * kelsa ham bir marta sanaladi (shart UPDATE ichida, shuning uchun poyga holati yo'q).
   */
  async ping(authId: string, section: unknown): Promise<void> {
    await this.dataSource.query(
      `
      INSERT INTO "user_activity_days" AS d
        ("user_id", "day", "first_active_at", "last_active_at", "active_minutes", "sections", "hours")
      SELECT u."id", (t.ts AT TIME ZONE 'Asia/Tashkent')::date, t.ts, t.ts, 1,
             jsonb_build_object($2::text, 1),
             jsonb_build_object(extract(hour FROM t.ts AT TIME ZONE 'Asia/Tashkent')::int::text, 1)
      FROM "users" u, (SELECT clock_timestamp() AS ts) t
      WHERE u."auth_id" = $1::uuid
      ON CONFLICT ("user_id", "day") DO UPDATE SET
        "last_active_at" = EXCLUDED."last_active_at",
        "active_minutes" = d."active_minutes" + 1,
        "sections" = d."sections" || jsonb_build_object(
          $2::text, COALESCE((d."sections" ->> $2::text)::int, 0) + 1),
        "hours" = d."hours" || (
          SELECT jsonb_build_object(k, COALESCE((d."hours" ->> k)::int, 0) + 1)
          FROM jsonb_object_keys(EXCLUDED."hours") k)
      WHERE date_trunc('minute', d."last_active_at") < date_trunc('minute', EXCLUDED."last_active_at")
      `,
      [authId, normalizeSection(section)],
    );
  }
}
