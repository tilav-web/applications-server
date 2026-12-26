import { randomUUID } from 'node:crypto';

import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import type { JwtAccessPayload } from '../../src/common/types/jwt-payload.interface';
import { Region } from '../../src/modules/applications/regions/region.entity';
import { SuspectFieldConfig } from '../../src/modules/applications/suspect-fields/suspect-field-config.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { User } from '../../src/modules/users/user.entity';
import type { SaveWatchNoteDto } from '../../src/modules/watch-notes/dto/watch-note.dto';
import { WatchNote } from '../../src/modules/watch-notes/entities/watch-note.entity';
import { WatchNoteItem } from '../../src/modules/watch-notes/entities/watch-note-item.entity';
import { WatchObject } from '../../src/modules/watch-notes/entities/watch-object.entity';
import { WatchNotesService } from '../../src/modules/watch-notes/watch-notes.service';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

describe('Watch notes on real PostgreSQL', () => {
  let ds: DataSource;
  let service: WatchNotesService;
  let author: JwtAccessPayload;
  let colleague: JwtAccessPayload;
  let admin: JwtAccessPayload;
  let region: Region;

  const makeUser = async (name: string, role: Role): Promise<JwtAccessPayload> => {
    const auth = await ds
      .getRepository(Auth)
      .save(ds.getRepository(Auth).create({ username: name, password: 'x', role } as never));
    const authId = (auth as unknown as Auth).id;
    await ds
      .getRepository(User)
      .save(
        ds
          .getRepository(User)
          .create({ auth_id: authId, first_name: name, last_name: 'Namuna' } as never),
      );
    return { sub: authId, username: name, role };
  };

  const chain = (): SaveWatchNoteDto => ({
    reason: "Avto savdosi e'lonida oldindan pul so'radi",
    region_id: region.id,
    case_number: 'S-77',
    items: [
      { key: 'a', type: 'card_number', value: '8600 0000 0000 1234', role: 'FRAUDSTER' },
      { key: 'b', parent_key: 'a', type: 'person', value: 'Namunaviy Shaxs' },
      { key: 'c', parent_key: 'b', type: 'phone_number', value: '90 000 11 22' },
      { key: 'd', parent_key: 'a', type: 'telegram_username', value: '@Namuna_Savdo' },
      {
        key: 'e',
        parent_key: 'a',
        type: 'card_number',
        value: '9860000000004411',
        relation: 'TRANSFER_OUT',
        amount: 5_000_000,
        transferred_on: '2026-12-01',
      },
    ],
  });

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);
    service = new WatchNotesService(
      ds.getRepository(WatchNote),
      ds.getRepository(WatchNoteItem),
      ds.getRepository(User),
      {
        sweep: () => Promise.resolve(),
        forNote: () => Promise.resolve({ matches: [], matches_total: 0 }),
      } as never,
    );
    author = await makeUser('muallif', Role.STAFF);
    colleague = await makeUser('hamkasb', Role.STAFF);
    admin = await makeUser('admin', Role.ADMIN);
    region = await ds.getRepository(Region).findOneByOrFail({ code: 'SAMARQAND' });
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  beforeEach(async () => {
    await ds.query('TRUNCATE watch_matches, watch_note_items, watch_notes, watch_objects');
  });

  it('seeds the missing regions once', async () => {
    const names = (await ds.getRepository(Region).find()).map((r) => r.name);
    expect(names).toHaveLength(14);
    expect(new Set(names).size).toBe(14);
  });

  it('does not add a region that already exists under another spelling', async () => {
    // Avval mosliklar jadvali, keyin eslatmalar
    await ds.undoLastMigration();
    await ds.undoLastMigration();
    await ds.query(`DELETE FROM regions WHERE code = 'QORAQALPOGISTON'`);
    await ds.query(`INSERT INTO regions (name) VALUES ('Qoraqolpog''iston Respublikasi')`);
    await ds.runMigrations();
    const rows = await ds.query(`SELECT name FROM regions WHERE name ILIKE 'qoraq%'`);
    expect(rows).toHaveLength(1);
  });

  it('keeps the whole chain with its links, transfer and author', async () => {
    const { id } = await service.create(chain(), author);
    const note = await service.getOne(id, colleague);
    expect(note).toMatchObject({
      region_name: region.name,
      case_number: 'S-77',
      author_name: 'Namuna muallif',
      can_edit: false,
    });
    const [card, person, phone, tg, target] = note.items;
    expect(card).toMatchObject({ parent_id: null, role: 'FRAUDSTER', relation: 'LINK' });
    expect(person.parent_id).toBe(card.id);
    expect(phone.parent_id).toBe(person.id);
    expect(tg.parent_id).toBe(card.id);
    expect(target).toMatchObject({
      relation: 'TRANSFER_OUT',
      amount: 5_000_000,
      currency: 'UZS',
      transferred_on: '2026-12-01',
    });
  });

  it('writes nothing to the regional tables and stores each trace once', async () => {
    await service.create(chain(), author);
    await service.create(chain(), colleague);
    const [n] = await ds.query(`SELECT
      (SELECT COUNT(*)::int FROM cards) AS cards, (SELECT COUNT(*)::int FROM phones) AS phones,
      (SELECT COUNT(*)::int FROM citizens) AS citizens,
      (SELECT COUNT(*)::int FROM digital_identifiers) AS identifiers,
      (SELECT COUNT(*)::int FROM transfers) AS transfers,
      (SELECT COUNT(*)::int FROM watch_objects) AS objects`);
    expect(n).toEqual({
      cards: 0,
      phones: 0,
      citizens: 0,
      identifiers: 0,
      transfers: 0,
      objects: 4,
    });
  });

  it('parallel saves of the same trace do not fail', async () => {
    await Promise.all(Array.from({ length: 6 }, () => service.create(chain(), author)));
    expect(await ds.getRepository(WatchObject).count()).toBe(4);
    expect(await ds.getRepository(WatchNote).count()).toBe(6);
  });

  it('finds a note by any trace, name or reason and tells which linked trace matched', async () => {
    await service.create(chain(), author);
    const find = async (search: string) => (await service.list({ search }, colleague)).items;

    expect((await find('8600 0000 0000 1234'))[0]).toMatchObject({ matched: null, items_count: 5 });
    expect((await find('90 000 11 22'))[0].matched?.type).toBe('phone_number');
    expect((await find('t.me/namuna_savdo'))[0].matched?.type).toBe('telegram_username');
    expect((await find('намунавий'))[0].matched?.type).toBe('person');
    expect(await find('avto savdosi')).toHaveLength(1);
    expect(await find('S-77')).toHaveLength(1);
    expect(await find('8600 0000 0000 9999')).toHaveLength(0);
    expect(await find('%')).toHaveLength(0);
    expect((await service.list({ mine: true }, colleague)).meta.total).toBe(0);
    expect((await service.list({ mine: true }, author)).meta.total).toBe(1);
  });

  it('only the author or an admin can change or delete it', async () => {
    const { id } = await service.create(chain(), author);
    const short = { ...chain(), reason: 'Yangilangan sabab', items: chain().items.slice(0, 1) };
    await expect(service.update(id, short, colleague)).rejects.toThrow('faqat uni yozgan');
    await expect(service.remove(id, colleague)).rejects.toThrow('faqat uni yozgan');

    const updated = await service.update(id, short, author);
    expect(updated.items).toHaveLength(1);
    expect(updated.author_name).toBe('Namuna muallif');

    await service.remove(id, admin);
    await expect(service.getOne(id, author)).rejects.toThrow('Eslatma topilmadi');
    expect((await service.list({}, author)).meta.total).toBe(0);
  });

  it('accepts a trace type added by an admin', async () => {
    const repo = ds.getRepository(SuspectFieldConfig);
    await repo.save(repo.create({ key: 'viber_id', label: 'Viber' }));
    const dto = { ...chain(), items: [{ key: 'a', type: 'viber_id', value: 'Namuna 77' }] };
    expect((await service.create(dto, author)).items[0].type).toBe('viber_id');
  });

  it('rejects broken chains, unknown types and invalid values without leaving a half-saved note', async () => {
    const base = chain();
    const bad: SaveWatchNoteDto['items'][] = [
      [{ key: 'a', parent_key: 'b', type: 'card_number', value: '8600000000001234' }],
      [base.items[0], { key: 'x', type: 'email', value: 'a@namuna.uz' }],
      [base.items[0], { key: 'x', parent_key: 'x', type: 'email', value: 'a@namuna.uz' }],
      [base.items[0], { ...base.items[0], parent_key: 'a' }],
      [{ key: 'a', type: 'yoq_tur', value: 'qiymat' }],
      [{ key: 'a', type: 'card_number', value: '8600 12' }],
    ];
    for (const items of bad) {
      await expect(service.create({ ...base, items }, author)).rejects.toThrow();
    }
    await expect(service.create({ ...base, region_id: randomUUID() }, author)).rejects.toThrow(
      'viloyat topilmadi',
    );
    expect(await ds.getRepository(WatchNote).count({ withDeleted: true })).toBe(0);
  });
});
