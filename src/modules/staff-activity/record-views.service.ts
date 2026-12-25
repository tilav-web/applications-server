import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { loadStaffDirectory } from '../../common/utils/staff-identity.util';
import { roleLabel } from '../audit/audit-labels';

export interface RecordViewer {
  user_id: string | null;
  name: string;
  role: string;
  views: number;
  first_at: Date;
  last_at: Date;
}

/** Yozuv sahifasini kim ochgani (`audit_logs` VIEW_* qatorlaridan) */
@Injectable()
export class RecordViewsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Bir hodimning 10 daqiqa ichidagi takror ochishi bitta hisoblanadi. Yozuv sahifalarida buni
   * jurnalning o'zi ta'minlaydi, dosyeda esa har ochilish yoziladi — shu yerda birlashtiriladi.
   */
  async getViewers(entityType: string, entityId: string): Promise<RecordViewer[]> {
    const id = entityId.toLowerCase();
    const [rows, staff] = await Promise.all([
      this.dataSource.query<
        Array<{
          auth_id: string;
          username: string | null;
          role: string | null;
          n: number;
          f: Date;
          l: Date;
        }>
      >(
        `SELECT user_id::text AS auth_id, max(username) AS username, max(role::text) AS role,
                (count(*) FILTER (WHERE prev IS NULL OR created_at - prev >= interval '10 minutes'))::int AS n,
                min(created_at) AS f, max(created_at) AS l
         FROM (
           SELECT user_id, username, role, created_at,
                  lag(created_at) OVER (PARTITION BY user_id ORDER BY created_at) AS prev
           FROM audit_logs
           WHERE entity_id = $1 AND is_success AND user_id IS NOT NULL
             AND ((entity_type = $2 AND action = 'VIEW_' || upper($2::text))
               OR ($2 = 'citizen' AND entity_type = 'intelligence' AND action = 'VIEW_DOSSIER'
                   AND path LIKE '%/dossier/citizen/%'))
         ) v
         GROUP BY user_id
         ORDER BY max(created_at) DESC`,
        [id, entityType],
      ),
      loadStaffDirectory(this.dataSource),
    ]);
    return rows.map((r) => {
      const who = staff.fromLog(r.auth_id);
      return {
        user_id: who?.user_id ?? null,
        name: staff.displayName(r.auth_id, r.username),
        role: roleLabel(who?.role ?? r.role),
        views: r.n,
        first_at: r.f,
        last_at: r.l,
      };
    });
  }
}
