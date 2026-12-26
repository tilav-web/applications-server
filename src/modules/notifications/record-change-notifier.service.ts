import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';

import { isDistrictScopedRole } from '../../common/utils/district-scope.util';
import { formatTashkentDateTime } from '../audit/audit-change.service';
import type { AuditSource } from '../audit/audit-context';
import { AuditDisplayService } from '../audit/audit-display.service';
import { EntityChangeLog } from '../audit/entity-change-log.entity';
import { type HistoryBlock, RecordHistoryService } from '../audit/record-history.service';
import type { ResponsibilityEntityType } from '../responsibilities/responsibility.types';
import { ResponsibilityMatchService } from '../responsibilities/responsibility-match.service';
import { User } from '../users/user.entity';
import { changeChannel, mergePrefs, wantsChange } from './notification-prefs.util';
import { NotificationsService } from './notifications.service';
import {
  type ChangeFooter,
  type ChangeLine,
  MAX_LINES,
  renderChangeHtml,
  renderChangeText,
  selectLines,
  titleParts,
} from './record-change.util';
import { groupOf, RECORD_SECTIONS, type RecordSection } from './record-sections';
import { TelegramBotService } from './telegram-bot.service';

export interface RecordTarget {
  kind: ResponsibilityEntityType;
  id: string;
}

export interface ChangeRequest {
  request_id: string;
  source: AuditSource;
  /** Amalni bajargan hodim (auth.id) — unga xabar ketmaydi */
  user_id: string | null;
  /** So'rov boshlangan vaqt: X-Request-Id takrorlansa, eski o'zgarishlar aralashmaydi */
  since: Date;
  /** So'rov manzilidagi yozuv va u tahrirdan OLDIN kimlarga tegishli bo'lgani */
  target?: RecordTarget | null;
  before?: string[] | null;
}

interface LightRow {
  id: string;
  t: string;
  e: string;
  action: string;
  links: Record<string, { old?: unknown; new?: unknown } | null>;
}

interface TouchedRecord {
  section: RecordSection;
  id: string;
  logIds: Set<string>;
  created: boolean;
}

/** Shundan ko'p yozuv o'zgarsa — har hodimga bitta umumiy xabar */
const BULK_LIMIT = 5;
const CHUNK = 500;
/** Ilova va baza soatlari orasidagi farq */
const CLOCK_TOLERANCE_MS = 1_000;

const LINK_COLUMNS: Record<ResponsibilityEntityType, string> = {
  APPLICATION: 'application_id',
  CRIMINAL_CASE: 'criminal_case_id',
  DETECTED_CRIME: 'detected_crime_id',
};
const SECTION_OF_TYPE = new Map(RECORD_SECTIONS.map((s) => [s.entity_type, s]));
/** Mas'uliyatdan chiqishga sabab bo'ladigan ma'lumotlar */
const SCOPE_GROUPS = new Set(['crime', 'region', 'money']);

/**
 * Yozuv o'zgarishi haqidagi xabarlar. Farq qayta hisoblanmaydi: o'zgarishlar jurnali (Tarix)
 * o'qiladi, shuning uchun xabar bilan Tarix doim bir xil. Jurnalda qator yo'q — xabar ham yo'q.
 */
@Injectable()
export class RecordChangeNotifier {
  private readonly logger = new Logger(RecordChangeNotifier.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly responsibility: ResponsibilityMatchService,
    private readonly history: RecordHistoryService,
    private readonly display: AuditDisplayService,
    private readonly notifications: NotificationsService,
    private readonly telegramBot: TelegramBotService,
  ) {}

  /** Tahrirdan oldin: yozuv hozir kimlarga tegishli. Xato saqlashga xalaqit bermaydi. */
  async responsibleBefore({ kind, id }: RecordTarget): Promise<string[] | null> {
    try {
      const rows = await this.responsibility.findMatches(kind, [id], { includeDeleted: true });
      return rows.map((m) => m.user_id);
    } catch (err) {
      this.logger.warn(`responsibleBefore (${kind}) xatosi: ${(err as Error).message}`);
      return null;
    }
  }

  /** Bitta so'rov (yoki import) o'zgartirgan yozuvlar bo'yicha xabarlar */
  async notifyRequest(request: ChangeRequest): Promise<void> {
    try {
      const touched = (await this.touchedRecords(request)).filter((r) => !r.created);
      if (touched.length === 0) return;
      if (touched.length > BULK_LIMIT) {
        await this.notifyBulk(request, touched);
        return;
      }
      for (const record of touched) {
        try {
          await this.notifyRecord(request, record);
        } catch (err) {
          this.logger.warn(
            `O'zgarish xabari (${record.section.entity_type} ${record.id}) xatosi: ${(err as Error).message}`,
          );
        }
      }
    } catch (err) {
      this.logger.warn(`O'zgarish xabarlari xatosi: ${(err as Error).message}`);
    }
  }

  /** So'rov jurnalidan: qaysi asosiy yozuvlar va ularning qaysi qatorlari */
  private async touchedRecords(request: ChangeRequest): Promise<TouchedRecord[]> {
    const rows = await this.dataSource.query<LightRow[]>(
      `SELECT id::text AS id, entity_type AS t, entity_id::text AS e, action,
              jsonb_build_object('application_id', changes->'application_id',
                                 'criminal_case_id', changes->'criminal_case_id',
                                 'detected_crime_id', changes->'detected_crime_id') AS links
       FROM entity_change_logs
       WHERE request_id = $1 AND source = $2 AND user_id IS NOT DISTINCT FROM $3
         AND created_at >= $4
         AND entity_type IN ('application', 'criminal_case', 'detected_crime',
                             'transfer', 'application_damage', 'citizen', 'card')`,
      [
        request.request_id,
        request.source,
        request.user_id,
        new Date(request.since.getTime() - CLOCK_TOLERANCE_MS),
      ],
    );
    const out = new Map<string, TouchedRecord>();
    const touch = (section: RecordSection, id: string, logId?: string): TouchedRecord => {
      const key = `${section.entity_type}:${id}`;
      const record = out.get(key) ?? { section, id, logIds: new Set<string>(), created: false };
      if (logId) record.logIds.add(logId);
      out.set(key, record);
      return record;
    };

    const linked = rows.filter((r) => r.t === 'transfer' || r.t === 'application_damage');
    const current = await this.currentLinks(linked);
    for (const row of rows) {
      const own = SECTION_OF_TYPE.get(row.t);
      if (own) {
        const record = touch(own, row.e, row.id);
        if (row.action === 'CREATE') record.created = true;
      }
    }
    for (const row of linked) {
      for (const section of RECORD_SECTIONS) {
        const change = row.links[LINK_COLUMNS[section.kind]];
        const ids = new Set([
          change?.old,
          change?.new,
          ...(current.get(`${row.t}:${row.e}:${section.kind}`) ?? []),
        ]);
        for (const id of ids) if (typeof id === 'string' && id) touch(section, id, row.id);
      }
    }
    // Fuqaro va karta umumiy: qaysi yozuvga tegishli ekani faqat bitta yozuv o'zgarganda aniq
    const shared = rows.filter((r) => r.t === 'citizen' || r.t === 'card');
    if (shared.length > 0) {
      if (out.size === 0 && request.target) {
        const section = RECORD_SECTIONS.find((s) => s.kind === request.target?.kind);
        if (section) touch(section, request.target.id);
      }
      if (out.size === 1) {
        const [only] = out.values();
        for (const row of shared) only.logIds.add(row.id);
      }
    }
    return [...out.values()];
  }

  /** O'tkazma va zarar hozir qaysi yozuvlarga tegishli */
  private async currentLinks(rows: readonly LightRow[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const idsOf = (type: string) => [...new Set(rows.filter((r) => r.t === type).map((r) => r.e))];
    const add = (type: string, id: string, kind: ResponsibilityEntityType, record: string) => {
      const key = `${type}:${id}:${kind}`;
      out.set(key, [...(out.get(key) ?? []), record]);
    };
    for (const [type, table] of [
      ['transfer', 'transfers'],
      ['application_damage', 'application_damages'],
    ] as const) {
      const ids = idsOf(type);
      if (ids.length === 0) continue;
      const found = await this.dataSource.query<Array<{ id: string; r: Record<string, unknown> }>>(
        `SELECT t.id::text AS id, to_jsonb(t) AS r FROM ${table} t WHERE t.id = ANY($1::uuid[])`,
        [ids],
      );
      for (const { id, r } of found) {
        for (const section of RECORD_SECTIONS) {
          const record = r[LINK_COLUMNS[section.kind]];
          if (typeof record === 'string') add(type, id, section.kind, record);
        }
      }
    }
    const transferIds = idsOf('transfer');
    if (transferIds.length > 0) {
      const apps = await this.dataSource.query<Array<{ id: string; app: string }>>(
        `SELECT transfer_id::text AS id, id::text AS app FROM applications WHERE transfer_id = ANY($1::uuid[])`,
        [transferIds],
      );
      for (const { id, app } of apps) add('transfer', id, 'APPLICATION', app);
    }
    return out;
  }

  private loadUsers(ids: readonly string[]): Promise<User[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.dataSource.getRepository(User).find({
      where: { id: In([...ids]) },
      relations: { auth: true, assigned_districts: true },
    });
  }

  private loadLogs(ids: Iterable<string>): Promise<EntityChangeLog[]> {
    return this.dataSource.getRepository(EntityChangeLog).find({
      where: { id: In([...ids]) },
      order: { created_at: 'ASC' },
    });
  }

  private async notifyRecord(request: ChangeRequest, record: TouchedRecord): Promise<void> {
    const { section, id } = record;
    const matches = await this.responsibility.findMatches(section.kind, [id], {
      includeDeleted: true,
    });
    const now = new Map(matches.map((m) => [m.user_id, m.reasons]));
    const isTarget = request.target?.kind === section.kind && request.target.id === id;
    const before = isTarget && request.before ? new Set(request.before) : null;

    const everyone = new Set([...now.keys(), ...(before ?? [])]);
    const users = (await this.loadUsers([...everyone])).filter(
      (u) => u.auth_id !== request.user_id,
    );
    if (users.length === 0) return;

    const gained = before ? users.filter((u) => !before.has(u.id)) : [];
    if (gained.length > 0) {
      await this.notifications.notifyResponsible(
        section.kind,
        id,
        gained.map((user) => ({ user, reasons: now.get(user.id) ?? [] })),
        true,
      );
    }
    const affected = users.filter((u) => !gained.includes(u));
    if (affected.length === 0) return;

    const [logs, names] = await Promise.all([
      this.loadLogs(record.logIds),
      this.display.recordNames([{ entity_type: section.entity_type, entity_id: id }]),
    ]);
    const number = names.get(`${section.entity_type}:${id}`)?.name ?? 'raqamsiz';
    const noun = `${section.noun.charAt(0).toUpperCase()}${section.noun.slice(1)}`;
    const blocks = new Map<string, HistoryBlock | null>();

    for (const user of affected) {
      const scope = isDistrictScopedRole(user.auth?.role)
        ? (user.assigned_districts ?? []).map((d) => d.id).sort()
        : null;
      const scopeKey = scope ? scope.join(',') : 'ALL';
      let block = blocks.get(scopeKey);
      if (block === undefined) {
        const display = await this.display.load(logs, scope);
        block = this.history.toBlock(
          request.request_id,
          logs,
          { type: section.entity_type, id },
          display,
        );
        blocks.set(scopeKey, block);
      }
      if (!block) continue;

      const reasons = now.get(user.id);
      const lost = !reasons;
      const prefs = mergePrefs(user.notification_prefs);
      const lines = selectLines(block, section.entity_type, (key) =>
        lost ? SCOPE_GROUPS.has(groupOf(key)) : wantsChange(prefs, section.kind, key),
      );
      if (lines.length === 0 && !lost) continue;

      const footer: ChangeFooter = {
        actor: block.actor,
        role: block.role,
        at: formatTashkentDateTime(block.at),
        reason: (reasons ?? []).join('; '),
      };
      const deleted = lines.some((l) => l.key === 'record:delete');
      const title = lost
        ? `${noun} № ${number} endi sizga tegishli emas`
        : deleted
          ? `${noun} № ${number} o‘chirildi`
          : `${noun} № ${number} o‘zgardi: ${titleParts(lines)}`;
      await this.notifications.notifyUser(user, {
        type: lost ? 'RESPONSIBILITY_LOST' : 'RECORD_CHANGED',
        channel: changeChannel(section.kind),
        priority: 'INFO',
        title,
        message: renderChangeText(lines, footer),
        telegramHtml: renderChangeHtml(title, lines, footer, (s) => this.telegramBot.escapeHtml(s)),
        // O'chirilgan yozuv ochilmaydi, tuman hodimi mas'uliyatidan chiqqanini ocholmasligi mumkin
        link_url: deleted || (lost && scope) ? null : `${section.path}/${id}?change=${block.id}`,
        metadata: {
          entity_type: section.kind,
          record_id: id,
          change_id: block.id,
          changes: lines.slice(0, MAX_LINES),
          more: Math.max(0, lines.length - MAX_LINES),
          actor: block.actor,
          role: block.role,
          at: block.at,
          reasons: reasons ?? [],
        },
      });
    }
  }

  /** Ommaviy amal yoki import: har hodimga bo'lim bo'yicha bitta xabar */
  private async notifyBulk(request: ChangeRequest, touched: TouchedRecord[]): Promise<void> {
    for (const section of RECORD_SECTIONS) {
      const records = new Map(
        touched.filter((r) => r.section.kind === section.kind).map((r) => [r.id, r]),
      );
      if (records.size === 0) continue;
      const recipients = new Map<string, Set<string>>();
      const matches = await this.responsibility.findMatches(section.kind, [...records.keys()], {
        includeDeleted: true,
      });
      for (const m of matches) {
        recipients.set(m.record_id, (recipients.get(m.record_id) ?? new Set()).add(m.user_id));
      }
      const users = (await this.loadUsers([...new Set(matches.map((m) => m.user_id))])).filter(
        (u) => u.auth_id !== request.user_id,
      );
      if (users.length === 0) continue;
      const prefs = new Map(users.map((u) => [u.id, mergePrefs(u.notification_prefs)]));
      const tally = new Map<string, { count: number; labels: Map<string, number> }>();
      let sample: HistoryBlock | null = null;

      const ids = [...recipients.keys()];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK).map((id) => records.get(id)!);
        const logs = await this.loadLogs(new Set(chunk.flatMap((r) => [...r.logIds])));
        const byId = new Map(logs.map((l) => [l.id, l]));
        const names = await this.display.load(logs);
        for (const record of chunk) {
          const rows = [...record.logIds].flatMap((x) => byId.get(x) ?? []);
          const block = this.history.toBlock(
            request.request_id,
            rows,
            { type: section.entity_type, id: record.id },
            names,
          );
          if (!block) continue;
          sample ??= block;
          for (const userId of recipients.get(record.id) ?? []) {
            const own = prefs.get(userId);
            if (!own) continue;
            const lines: ChangeLine[] = selectLines(block, section.entity_type, (key) =>
              wantsChange(own, section.kind, key),
            );
            if (lines.length === 0) continue;
            const row = tally.get(userId) ?? { count: 0, labels: new Map<string, number>() };
            row.count++;
            for (const label of new Set(lines.map((l) => l.label))) {
              row.labels.set(label, (row.labels.get(label) ?? 0) + 1);
            }
            tally.set(userId, row);
          }
        }
      }
      if (!sample) continue;
      const by = `${sample.actor}${sample.role ? ` (${sample.role})` : ''} · ${formatTashkentDateTime(sample.at)}`;
      for (const user of users) {
        const row = tally.get(user.id);
        if (!row) continue;
        const labels = [...row.labels].sort((a, b) => b[1] - a[1]);
        await this.notifications.notifyUser(user, {
          type: 'RECORD_CHANGED',
          channel: changeChannel(section.kind),
          priority: 'INFO',
          title: `Sizga tegishli ${row.count} ta ${section.noun} o‘zgardi`,
          message: [
            ...labels.slice(0, MAX_LINES).map(([label, n]) => `${label}: ${n} ta`),
            sample.source ? `${by} · ${sample.source}` : by,
          ].join('\n'),
          link_url: `${section.path}?mine=1`,
          metadata: { entity_type: section.kind, bulk: true, count: row.count },
        });
      }
    }
  }
}
