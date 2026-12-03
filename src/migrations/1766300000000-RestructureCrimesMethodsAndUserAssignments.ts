import { MigrationInterface, QueryRunner } from 'typeorm';

interface OfficialMethodSeed {
  code: string;
  name: string;
  groupName: string;
  crimeKey: 'firibgarlik' | 'ogrilik';
  sortOrder: number;
  usernames: string[];
}

const OFFICIAL_METHODS: OfficialMethodSeed[] = [
  // 168-modda bo'yicha (Firibgarlik)
  {
    code: 'F1',
    name: 'Onlayn savdo',
    groupName: '168-modda (Firibgarlik)',
    crimeKey: 'firibgarlik',
    sortOrder: 1,
    usernames: ['oybek.nabiev', 'alixon.sayfiev'],
  },
  {
    code: 'F2',
    name: "Pul ko'paytirish",
    groupName: '168-modda (Firibgarlik)',
    crimeKey: 'firibgarlik',
    sortOrder: 2,
    usernames: ['sardor.oroqov'],
  },
  {
    code: 'F3',
    name: 'Kompensatsiya, moddiy yordam va kam foizli kredit olib berish',
    groupName: '168-modda (Firibgarlik)',
    crimeKey: 'firibgarlik',
    sortOrder: 3,
    usernames: ['islombek.qoziev', 'golib.qurbonaliev'],
  },
  {
    code: 'F4',
    name: "Yutuqli o'yin",
    groupName: '168-modda (Firibgarlik)',
    crimeKey: 'firibgarlik',
    sortOrder: 4,
    usernames: ['mirabbos.xalilov'],
  },
  {
    code: 'F5',
    name: 'Prava olib berish',
    groupName: '168-modda (Firibgarlik)',
    crimeKey: 'firibgarlik',
    sortOrder: 5,
    usernames: ['islombek.ochilov'],
  },
  {
    code: 'F6',
    name: 'Meros qoldirish',
    groupName: '168-modda (Firibgarlik)',
    crimeKey: 'firibgarlik',
    sortOrder: 6,
    usernames: ['islombek.ochilov'],
  },
  {
    code: 'F7',
    name: 'Chet davlatga ishga yuborish',
    groupName: '168-modda (Firibgarlik)',
    crimeKey: 'firibgarlik',
    sortOrder: 7,
    usernames: ['botir.sayfullaev'],
  },
  {
    code: 'F8',
    name: 'Limitni naqdlashtirish',
    groupName: '168-modda (Firibgarlik)',
    crimeKey: 'firibgarlik',
    sortOrder: 8,
    usernames: ['ogabek.xushvaqtov'],
  },

  // 169-modda bo'yicha (O'g'rilik)
  {
    code: 'O1',
    name: 'APK',
    groupName: "169-modda (O'g'rilik)",
    crimeKey: 'ogrilik',
    sortOrder: 1,
    usernames: ['doston.umarov', 'shoxjaxon.amirqulov'],
  },
  {
    code: 'O2',
    name: 'SIP/Soxta akkaunt',
    groupName: "169-modda (O'g'rilik)",
    crimeKey: 'ogrilik',
    sortOrder: 2,
    usernames: ['Suhrob.Muhammadiyev', 'navrozbek.yoldoshev'],
  },
  {
    code: 'O3',
    name: 'Kiber bulling',
    groupName: "169-modda (O'g'rilik)",
    crimeKey: 'ogrilik',
    sortOrder: 3,
    usernames: ['Suhrob.Muhammadiyev', 'navrozbek.yoldoshev'],
  },
];

export class RestructureCrimesMethodsAndUserAssignments1766300000000 implements MigrationInterface {
  name = 'RestructureCrimesMethodsAndUserAssignments1766300000000';

  private async ensureCrime(
    queryRunner: QueryRunner,
    patterns: string[],
    canonicalArticle: string,
    sortOrder: number,
  ): Promise<string> {
    for (const pattern of patterns) {
      const rows = (await queryRunner.query(
        `SELECT id FROM crimes WHERE article ILIKE $1 OR title ILIKE $1 ORDER BY created_at ASC LIMIT 1`,
        [pattern],
      )) as Array<{ id: string }>;
      if (rows[0]?.id) {
        await queryRunner.query(`UPDATE crimes SET sort_order = $1 WHERE id = $2`, [
          sortOrder,
          rows[0].id,
        ]);
        return rows[0].id;
      }
    }

    const inserted = (await queryRunner.query(
      `INSERT INTO crimes (article, title, sort_order) VALUES ($1, $1, $2) RETURNING id`,
      [canonicalArticle, sortOrder],
    )) as Array<{ id: string }>;
    return inserted[0].id;
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Hodimlarga jinoyat usullarini biriktirish (bildirishnomalar uchun)
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_assigned_crime_methods" (
        "user_id" uuid NOT NULL,
        "crime_method_id" uuid NOT NULL,
        CONSTRAINT "PK_user_assigned_crime_methods" PRIMARY KEY ("user_id", "crime_method_id"),
        CONSTRAINT "FK_uacm_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "FK_uacm_crime_method" FOREIGN KEY ("crime_method_id") REFERENCES "crime_methods"("id") ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_uacm_user_id" ON "user_assigned_crime_methods" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_uacm_crime_method_id" ON "user_assigned_crime_methods" ("crime_method_id")`,
    );

    // 2. 3 ta asosiy jinoyat turini ta'minlash: Firibgarlik (1), O'g'rilik (2), Boshqa (3)
    const firibgarlikId = await this.ensureCrime(
      queryRunner,
      ['Firibgarlik', 'Фирибгарлик'],
      'Firibgarlik',
      1,
    );
    const ogrilikId = await this.ensureCrime(
      queryRunner,
      ["O'g'rilik", "O'g'irlik", 'O‘g‘rilik', 'O‘g‘irlik', 'Ўғрилик', 'Ўғирлик'],
      "O'g'rilik",
      2,
    );
    const boshqaId = await this.ensureCrime(queryRunner, ['Boshqa', 'Бошқа'], 'Boshqa', 3);

    // 3. Mavjud arizalardan crime_id IS NOT NULL bo'lgan barchasini Boshqa turiga o'tkazish (NULL holatdagilar NULL qoladi!)
    await queryRunner.query(
      `UPDATE applications SET crime_id = $1 WHERE crime_id IS NOT NULL AND crime_id <> $1`,
      [boshqaId],
    );

    // detected_crimes da eski turlar bo'lsa ularni ham Boshqa ga ko'chiramiz (FK xatosi chiqmasligi uchun)
    const hasDetectedCrimes = (await queryRunner.query(
      `SELECT to_regclass('public.detected_crimes') AS tbl`,
    )) as Array<{ tbl: string | null }>;
    if (hasDetectedCrimes[0]?.tbl) {
      await queryRunner.query(
        `UPDATE detected_crimes SET crime_id = $1 WHERE crime_id IS NOT NULL AND crime_id NOT IN ($1, $2, $3)`,
        [boshqaId, firibgarlikId, ogrilikId],
      );
    }

    // 4. Qolgan eski jinoyat turlarini olib tashlash (faqat 3 ta qoladi)
    await queryRunner.query(`DELETE FROM crime_method_crimes WHERE crime_id NOT IN ($1, $2, $3)`, [
      firibgarlikId,
      ogrilikId,
      boshqaId,
    ]);
    await queryRunner.query(`DELETE FROM crimes WHERE id NOT IN ($1, $2, $3)`, [
      firibgarlikId,
      ogrilikId,
      boshqaId,
    ]);

    // 5. Hozirgi bazadagi barcha mavjud (eski 28 ta) jinoyat usullarini Boshqa turiga biriktirish
    const officialNames = OFFICIAL_METHODS.map((m) => m.name.toLowerCase());
    const existingMethods = (await queryRunner.query(
      `SELECT id, LOWER(name) AS lname FROM crime_methods`,
    )) as Array<{ id: string; lname: string }>;

    for (const cm of existingMethods) {
      if (officialNames.includes(cm.lname)) continue;
      await queryRunner.query(`DELETE FROM crime_method_crimes WHERE crime_method_id = $1`, [
        cm.id,
      ]);
      await queryRunner.query(
        `INSERT INTO crime_method_crimes (crime_method_id, crime_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [cm.id, boshqaId],
      );
    }

    // 6. Rasmdagi 11 ta yangi jinoyat usulini (lotin) qo'shish, Firibgarlik / O'g'rilik ga bog'lash
    // va bazada mavjud mas'ul hodimlarga avtomatik biriktirish
    for (const item of OFFICIAL_METHODS) {
      const targetCrimeId = item.crimeKey === 'firibgarlik' ? firibgarlikId : ogrilikId;

      const found = (await queryRunner.query(
        `SELECT id FROM crime_methods WHERE LOWER(name) = LOWER($1) LIMIT 1`,
        [item.name],
      )) as Array<{ id: string }>;

      let methodId: string;
      if (found[0]?.id) {
        methodId = found[0].id;
        await queryRunner.query(
          `UPDATE crime_methods SET code = $1, group_name = $2, sort_order = $3, is_active = true WHERE id = $4`,
          [item.code, item.groupName, item.sortOrder, methodId],
        );
      } else {
        const inserted = (await queryRunner.query(
          `INSERT INTO crime_methods (code, name, group_name, sort_order, is_active) VALUES ($1, $2, $3, $4, true) RETURNING id`,
          [item.code, item.name, item.groupName, item.sortOrder],
        )) as Array<{ id: string }>;
        methodId = inserted[0].id;
      }

      // Faqat tegishli jinoyat turiga biriktiriladi
      await queryRunner.query(`DELETE FROM crime_method_crimes WHERE crime_method_id = $1`, [
        methodId,
      ]);
      await queryRunner.query(
        `INSERT INTO crime_method_crimes (crime_method_id, crime_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [methodId, targetCrimeId],
      );

      // Bazada mavjud mas'ul hodimlarni avtomatik biriktirish
      for (const username of item.usernames) {
        const userRows = (await queryRunner.query(
          `SELECT u.id FROM users u INNER JOIN auth a ON a.id = u.auth_id WHERE LOWER(a.username) = LOWER($1) LIMIT 1`,
          [username],
        )) as Array<{ id: string }>;
        if (userRows[0]?.id) {
          await queryRunner.query(
            `INSERT INTO user_assigned_crime_methods (user_id, crime_method_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [userRows[0].id, methodId],
          );
        }
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "user_assigned_crime_methods"`);
  }
}
