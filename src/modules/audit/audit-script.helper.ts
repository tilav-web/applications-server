import type { DataSource } from 'typeorm';

import { AuditChangeSubscriber } from './audit-change.subscriber';
import { runAsScript } from './audit-context';

/**
 * `server/scripts/*` (Nest'siz, o'z DataSource'i bilan ishlaydigan skriptlar) uchun:
 *  - AuditChangeSubscriber ni DataSource'ga ulaydi (repo.save() o'zgarishlari yoziladi);
 *  - butun ishni source = 'SCRIPT' kontekstida bajaradi (username = "script:<nom>").
 *
 * Xom SQL (`manager.query`) subscriberni chetlab o'tadi: bunday yo'llarda `recordEntityChange` ishlating.
 */
export function withScriptAudit<T>(
  scriptName: string,
  dataSource: DataSource,
  fn: () => Promise<T>,
): Promise<T> {
  if (!dataSource.subscribers.some((s) => s instanceof AuditChangeSubscriber)) {
    // konstruktor o'zini dataSource.subscribers ga qo'shadi
    new AuditChangeSubscriber(dataSource);
  }
  return runAsScript(scriptName, fn);
}
