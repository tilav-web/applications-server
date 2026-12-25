import type { DataSource, EntityManager } from 'typeorm';

/**
 * Audit jurnallari hodimni `auth.id` bilan, biznes jadvallari (`created_by_id`, `changed_by_id`)
 * `users.id` bilan saqlaydi. Ikkisini solishtiradigan har qanday kod shu yordamchidan o'tadi.
 */
export interface StaffIdentity {
  auth_id: string;
  user_id: string;
  username: string;
  role: string;
  /** Familiya Ism; kiritilmagan bo'lsa login */
  name: string;
}

export const SYSTEM_ACTOR_NAME = 'Tizim';

export class StaffDirectory {
  private readonly byAuth = new Map<string, StaffIdentity>();
  private readonly byUser = new Map<string, StaffIdentity>();
  private readonly byLogin = new Map<string, StaffIdentity>();

  constructor(readonly all: readonly StaffIdentity[]) {
    for (const s of all) {
      this.byAuth.set(s.auth_id, s);
      this.byUser.set(s.user_id, s);
      this.byLogin.set(s.username.toLowerCase(), s);
    }
  }

  fromUserId(userId: string | null | undefined): StaffIdentity | null {
    return (userId && this.byUser.get(userId)) || null;
  }

  /**
   * Jurnal qatoridagi hodim. ID bo'lsa faqat ID bo'yicha: login keyin boshqa hodimga berilgan
   * bo'lishi mumkin. Eski LOGIN_SUCCESS qatorlarida ID yo'q — login bo'yicha qidiriladi.
   */
  fromLog(authId: string | null | undefined, username?: string | null): StaffIdentity | null {
    if (authId) return this.byAuth.get(authId) ?? null;
    return (username && this.byLogin.get(username.trim().toLowerCase())) || null;
  }

  /** Ekranda ko'rinadigan ism: hodim / o'chirilgan hodim / tizim */
  displayName(authId: string | null | undefined, username?: string | null): string {
    const found = this.fromLog(authId, username);
    if (found) return found.name;
    if (!authId) return SYSTEM_ACTOR_NAME;
    return `${username || 'Hodim'} (o‘chirilgan)`;
  }
}

export async function loadStaffDirectory(
  db: Pick<DataSource | EntityManager, 'query'>,
): Promise<StaffDirectory> {
  const rows: StaffIdentity[] = await db.query(`
    SELECT a."id" AS auth_id, u."id" AS user_id, a."username", a."role"::text AS role,
           COALESCE(NULLIF(TRIM(CONCAT_WS(' ', TRIM(u."last_name"), TRIM(u."first_name"))), ''),
                    a."username") AS name
    FROM "auth" a JOIN "users" u ON u."auth_id" = a."id"
  `);
  return new StaffDirectory(rows);
}
