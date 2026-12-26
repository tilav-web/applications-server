import type { DataSource } from 'typeorm';

import { Role } from '../../src/common/enums/role.enum';
import type { JwtAccessPayload } from '../../src/common/types/jwt-payload.interface';
import { Application } from '../../src/modules/applications/application.entity';
import { Citizen } from '../../src/modules/applications/citizens/citizen.entity';
import { CrimeMethod } from '../../src/modules/applications/crimes/methods/crime-method.entity';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Card } from '../../src/modules/applications/transfers/cards/card.entity';
import { Transfer } from '../../src/modules/applications/transfers/transfer.entity';
import { SystemSetting } from '../../src/modules/audit/system-setting.entity';
import { Auth } from '../../src/modules/auth/auth.entity';
import { CriminalCase } from '../../src/modules/criminal-cases/entities/criminal-case.entity';
import { DetectedCrime } from '../../src/modules/detected-crimes/entities/detected-crime.entity';
import { DetectedCrimeEvidence } from '../../src/modules/detected-crimes/entities/detected-crime-evidence.entity';
import { DigitalIdentifierEntity } from '../../src/modules/intelligence/entities/digital-identifier.entity';
import { EntityApplicationLink } from '../../src/modules/intelligence/entities/entity-application-link.entity';
import { PhoneEntity } from '../../src/modules/intelligence/entities/phone.entity';
import { Notification } from '../../src/modules/notifications/notification.entity';
import { NotificationsService } from '../../src/modules/notifications/notifications.service';
import { ResponsibilityMatchService } from '../../src/modules/responsibilities/responsibility-match.service';
import { UserResponsibility } from '../../src/modules/responsibilities/user-responsibility.entity';
import { User } from '../../src/modules/users/user.entity';
import type { WatchNoteItemDto } from '../../src/modules/watch-notes/dto/watch-note.dto';
import { WatchMatch } from '../../src/modules/watch-notes/entities/watch-match.entity';
import { WatchNote } from '../../src/modules/watch-notes/entities/watch-note.entity';
import { WatchNoteItem } from '../../src/modules/watch-notes/entities/watch-note-item.entity';
import { WatchMatchService } from '../../src/modules/watch-notes/watch-match.service';
import { WatchNotesService } from '../../src/modules/watch-notes/watch-notes.service';
import { createIntegrationDataSource, resetAndMigrateDatabase } from './pg-test-harness';

const CARD = '8600000000001234';

describe('Watch matches on real PostgreSQL', () => {
  let ds: DataSource;
  let service: WatchMatchService;
  let notes: WatchNotesService;
  const sendMessage = jest.fn().mockResolvedValue(true);
  let author: User;
  let masul: User;
  let officer: User;
  let districtA: District;
  let districtB: District;
  let method: CrimeMethod;

  const repo = <T extends object>(cls: new () => T) => ds.getRepository(cls);
  const save = <T extends object>(cls: new () => T, v: object): Promise<T> =>
    repo(cls).save(repo(cls).create(v as never)) as Promise<T>;
  const jwt = (u: User, role: Role): JwtAccessPayload => ({
    sub: u.auth_id,
    username: 'x',
    role,
  });
  const makeUser = async (name: string, role: Role, over: object = {}) => {
    const auth = await save(Auth, { username: name, password: 'x', role });
    return save(User, { auth_id: auth.id, first_name: name, last_name: 'Namuna', ...over });
  };
  const note = (items: Array<Omit<WatchNoteItemDto, 'key'>>, by = author) =>
    notes.create(
      {
        reason: 'Samarqandda shu karta 8600 0000 0000 1234 ga pul so‘ralgan',
        items: items.map((i, n) => ({ ...i, key: `k${n}`, ...(n ? { parent_key: 'k0' } : {}) })),
      },
      jwt(by, Role.STAFF),
    );
  const mkApp = (over: object = {}) =>
    save(Application, {
      application_number: 'M-1',
      district_id: districtA.id,
      date: new Date('2026-12-20T00:00:00Z'),
      ...over,
    });
  const mkCase = (over: object = {}) =>
    save(CriminalCase, { case_number: 'J-1', district_id: districtA.id, ...over });
  const step = async () => {
    const fresh = await service.findNew();
    await service.notify(fresh);
    return fresh;
  };
  const inbox = async (u: User) => repo(Notification).findBy({ user_id: u.id });

  beforeAll(async () => {
    ds = createIntegrationDataSource();
    await ds.initialize();
    await resetAndMigrateDatabase(ds);
    const match = new ResponsibilityMatchService(ds);
    const notifications = new NotificationsService(
      repo(Notification),
      repo(User),
      repo(SystemSetting),
      repo(Application),
      { escapeHtml: (s: string) => s, sendMessage } as never,
      {} as never,
      match,
      {} as never,
    );
    service = new WatchMatchService(
      ds,
      repo(WatchMatch),
      repo(WatchNote),
      repo(User),
      match,
      notifications,
    );
    notes = new WatchNotesService(repo(WatchNote), repo(WatchNoteItem), repo(User), service);
    districtA = await save(District, { name: 'Namuna A' });
    districtB = await save(District, { name: 'Namuna B' });
    method = await save(CrimeMethod, { name: 'Namuna usul' });
    author = await makeUser('muallif', Role.STAFF, { telegram_chat_id: '1' });
    masul = await makeUser('masul', Role.STAFF);
    officer = await makeUser('tuman', Role.DISTRICT_OFFICER, { assigned_districts: [districtB] });
    for (const u of [masul, officer]) {
      await save(UserResponsibility, {
        user_id: u.id,
        entity_type: 'APPLICATION',
        criterion: 'CRIME_METHOD',
        crime_method_id: method.id,
      });
    }
  });

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  beforeEach(async () => {
    sendMessage.mockClear();
    await ds.query(`TRUNCATE watch_matches, watch_note_items, watch_notes, watch_objects,
      notifications, entity_application_links, transfers, applications, detected_crime_evidences,
      detected_crimes, criminal_cases, cards, phones, digital_identifiers, citizens CASCADE`);
  });

  it('finds every kind of trace in all three sections', async () => {
    await note([
      { type: 'card_number', value: CARD, role: 'FRAUDSTER' },
      { type: 'whatsapp_number', value: '90 000 11 22' },
      { type: 'telegram_username', value: '@Namuna_Savdo' },
      { type: 'pinfl', value: '30000000000001' },
      { type: 'crypto_wallet', value: `0x${'A'.repeat(40)}` },
      { type: 'imei', value: '350000000000006' },
    ] as never);
    const card = await save(Card, { card_number: CARD });
    const phone = await save(PhoneEntity, { phone_number: '998900001122' });
    const tg = await save(DigitalIdentifierEntity, {
      type: 'telegram_channel',
      normalized_value: 'namuna_savdo',
      raw_value: '@namuna_savdo',
      display_value: '@namuna_savdo',
    });
    const citizen = await save(Citizen, { full_name: 'Namuna Fuqaro', pinfl: '30000000000001' });
    const byPhone = await save(Citizen, { full_name: 'Namuna Ikki', phone_number: '900001122' });

    const viaLink = await mkApp({ application_number: 'link' });
    await save(EntityApplicationLink, { application_id: viaLink.id, phone_id: phone.id });
    await save(EntityApplicationLink, { application_id: viaLink.id, identifier_id: tg.id });
    const viaTransfer = await mkApp({ application_number: 'transfer' });
    await save(Transfer, { receiver_card_id: card.id, application_id: viaTransfer.id });
    const viaCitizen = await mkApp({ citizen_id: citizen.id });
    const viaCitizenPhone = await mkApp({ application_number: 'phone', citizen_id: byPhone.id });
    const deleted = await mkApp({ citizen_id: citizen.id, is_deleted: true });
    const caseCard = await mkCase();
    await ds.query(`INSERT INTO criminal_case_cards (criminal_case_id, card_id) VALUES ($1, $2)`, [
      caseCard.id,
      card.id,
    ]);
    const caseTree = await mkCase({
      suspect_tree: [{ field_key: 'telegram_username', value: 'https://t.me/namuna_savdo' }],
    });
    const crime = await save(DetectedCrime, {
      criminal_case_id: (await mkCase({ is_solved: true })).id,
      detected_at: new Date('2026-12-20T00:00:00Z'),
      channel_or_source_url: 'https://t.me/Namuna_Savdo?x=1',
    });
    for (const [evidence_type, identifier_value] of [
      ['CRYPTO_WALLET', `0x${'a'.repeat(40)}`],
      ['PHONE', '35 000000 000000 6'],
    ]) {
      await save(DetectedCrimeEvidence, {
        detected_crime_id: crime.id,
        evidence_type,
        identifier_value,
        title: 'Namuna',
      });
    }

    const fresh = await service.findNew();
    const count = (id: string) => fresh.filter((f) => f.record_id === id).length;
    expect(count(viaLink.id)).toBe(2);
    expect(count(viaTransfer.id)).toBe(1);
    expect(count(viaCitizen.id)).toBe(1);
    expect(count(viaCitizenPhone.id)).toBe(1);
    expect(count(deleted.id)).toBe(0);
    expect(count(caseCard.id)).toBe(1);
    expect(count(caseTree.id)).toBe(1);
    expect(count(crime.id)).toBe(3);
    expect(fresh).toHaveLength(10);
  });

  it('ignores masked cards and near values', async () => {
    await note([
      { type: 'card_number', value: '8600 00** **** 1234' },
      { type: 'phone_number', value: '900001122' },
    ] as never);
    const card = await save(Card, { card_number: CARD });
    const phone = await save(PhoneEntity, { phone_number: '998900001123' });
    const app = await mkApp();
    await save(EntityApplicationLink, { application_id: app.id, card_id: card.id });
    await save(EntityApplicationLink, { application_id: app.id, phone_id: phone.id });
    expect(await service.findNew()).toEqual([]);
  });

  it('notifies the author and the responsible staff once, masking the card number', async () => {
    const { id } = await note([{ type: 'card_number', value: CARD, role: 'FRAUDSTER' }] as never);
    const card = await save(Card, { card_number: CARD });
    const app = await mkApp({ crime_method_id: method.id, card_id: card.id });
    expect(await step()).toHaveLength(1);
    expect(await step()).toHaveLength(0);

    const [mine, ...rest] = await inbox(author);
    expect(rest).toHaveLength(0);
    expect(mine).toMatchObject({
      type: 'WATCH_MATCH',
      title: 'Eslatmadagi iz topildi: murojaat № M-1',
      link_url: `/applications/${app.id}`,
      metadata: { note_id: id, count: 1 },
    });
    expect(mine.message).not.toContain(CARD);
    expect(mine.message).not.toContain('8600 0000 0000 1234');
    expect(await inbox(masul)).toHaveLength(1);
    // Boshqa tuman hodimi
    expect(await inbox(officer)).toHaveLength(0);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('groups many records of one note into one notice', async () => {
    await note([{ type: 'card_number', value: CARD }] as never);
    const card = await save(Card, { card_number: CARD });
    for (let i = 0; i < 7; i += 1) await mkApp({ application_number: `M-${i}`, card_id: card.id });
    await step();
    const list = await inbox(author);
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('Eslatmadagi iz 7 ta yozuvda topildi');
    expect(list[0].message).toContain('va yana 2 ta');
  });

  it('shows an already known trace right after saving, without a notice to its author', async () => {
    const card = await save(Card, { card_number: CARD });
    const app = await mkApp({ card_id: card.id, crime_method_id: method.id });
    const saved = await note([{ type: 'card_number', value: CARD }] as never);
    expect(saved.matches).toMatchObject([
      { record_id: app.id, number: 'M-1', status: 'NEW', link_url: `/applications/${app.id}` },
    ]);
    await new Promise((r) => setTimeout(r, 300));
    expect(await inbox(author)).toHaveLength(0);
    expect(await inbox(masul)).toHaveLength(1);
  });

  it('keeps the decision, allows undoing it and drops matches that no longer hold', async () => {
    const card = await save(Card, { card_number: CARD });
    const app = await mkApp({ card_id: card.id });
    const { id } = await note([{ type: 'card_number', value: CARD, role: 'FRAUDSTER' }] as never);
    const staff = jwt(masul, Role.STAFF);
    const strip = () => service.forRecord('APPLICATION', app.id, staff);
    const [m] = await strip();
    expect(m).toMatchObject({ note_id: id, traces: [{ type: 'card_number', role: 'FRAUDSTER' }] });

    await service.decide(id, m.match_ids, 'REJECTED', staff);
    expect(await strip()).toEqual([]);
    expect(await service.findNew()).toEqual([]);
    const row = await repo(WatchMatch).findOneByOrFail({ id: m.match_ids[0] });
    expect(row).toMatchObject({ status: 'REJECTED', decided_by_id: masul.id });

    await service.decide(id, m.match_ids, 'NEW', staff);
    expect(await strip()).toHaveLength(1);
    await repo(Application).update(app.id, { card_id: null });
    await service.findNew();
    expect(await repo(WatchMatch).count()).toBe(0);
  });

  it('hides everything of a deleted note', async () => {
    const card = await save(Card, { card_number: CARD });
    const app = await mkApp({ card_id: card.id });
    const { id } = await note([{ type: 'card_number', value: CARD }] as never);
    await notes.remove(id, jwt(author, Role.STAFF));
    expect(await service.forRecord('APPLICATION', app.id, jwt(masul, Role.STAFF))).toEqual([]);
    expect(await service.check('card_number', CARD)).toEqual([]);
  });

  it('lets a district officer see and answer only records of their district', async () => {
    const card = await save(Card, { card_number: CARD });
    const own = await mkApp({ card_id: card.id, district_id: districtB.id });
    const other = await mkApp({ application_number: 'M-2', card_id: card.id });
    const { id } = await note([{ type: 'card_number', value: CARD }] as never);
    const who = jwt(officer, Role.DISTRICT_OFFICER);
    expect(await service.forRecord('APPLICATION', own.id, who)).toHaveLength(1);
    await expect(service.forRecord('APPLICATION', other.id, who)).rejects.toThrow('tuman');
    const foreign = await repo(WatchMatch).findOneByOrFail({ record_id: other.id });
    await expect(service.decide(id, [foreign.id], 'CONFIRMED', who)).rejects.toThrow('tuman');
  });

  it('checks a typed value across equal types', async () => {
    await note([{ type: 'phone_number', value: '90 000 11 22', role: 'VICTIM' }] as never);
    expect(await service.check('whatsapp_number', '+998 90 000-11-22')).toMatchObject([
      { role: 'VICTIM', author_name: 'Namuna muallif' },
    ]);
    expect(await service.check('phone_number', '90 000 11')).toEqual([]);
    expect(await service.check('imei', '998900001122')).toEqual([]);
  });
});
