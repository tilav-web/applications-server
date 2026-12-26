import {
  applyPrefsPatch,
  CHANNEL_KEYS,
  channelsFor,
  mergePrefs,
  wantsChange,
} from './notification-prefs.util';
import { buildCatalogSection, RECORD_SECTIONS } from './record-sections';

const COLUMNS = ['status', 'status_id', 'fabula', 'damage_amount', 'created_by_id', 'yangi_ustun'];
const CATALOG = RECORD_SECTIONS.map((s) => buildCatalogSection(s, COLUMNS));
const keysOf = (i: number) => CATALOG[i].groups.flatMap((g) => g.fields.map((f) => f.key));

describe('notification preferences', () => {
  it('everything is on for a person who never opened the settings', () => {
    const prefs = mergePrefs(null);
    expect(CHANNEL_KEYS.every((k) => prefs.channels[k].bell && prefs.channels[k].telegram)).toBe(
      true,
    );
    expect(wantsChange(prefs, 'APPLICATION', 'status_id')).toBe(true);
    expect(wantsChange(prefs, 'APPLICATION', 'fabula')).toBe(false);
  });

  it('old switches keep their meaning', () => {
    const prefs = mergePrefs({ status_changed: false, sla: false, telegram_enabled: true });
    for (const { kind } of RECORD_SECTIONS) {
      expect(channelsFor(prefs, 'RECORD_CHANGED', `changed:${kind}`)).toEqual({
        bell: false,
        telegram: false,
      });
    }
    expect(channelsFor(prefs, 'SLA_OVERDUE').bell).toBe(false);
    expect(channelsFor(prefs, 'NEW_APPLICATION')).toEqual({ bell: true, telegram: true });
    // Tizim va mas'uliyat xabarlari o'chirilmaydi
    expect(channelsFor(prefs, 'RESPONSIBILITY_CHANGED').bell).toBe(true);
  });

  it('the main Telegram switch wins over every type', () => {
    const prefs = mergePrefs({ telegram_enabled: false });
    expect(channelsFor(prefs, 'SLA_OVERDUE')).toEqual({ bell: true, telegram: false });
  });

  it('stores only differences from the defaults and drops unknown keys', () => {
    const next = applyPrefsPatch(
      mergePrefs(null),
      {
        channels: { sla: { bell: false }, hacked: { bell: false } },
        changes: {
          CRIMINAL_CASE: { fabula: true, status_id: true, damage_amount: false, parol: true },
          BOSHQA: { a: true },
        },
      },
      CATALOG,
    );
    expect(next.changes).toEqual({ CRIMINAL_CASE: { fabula: true, damage_amount: false } });
    expect(next.channels.sla).toEqual({ bell: false, telegram: true });
    expect(next.channels.hacked).toBeUndefined();
  });

  it('an old client switching one key moves both channels, and back', () => {
    const off = applyPrefsPatch(mergePrefs(null), { status_changed: false }, CATALOG);
    expect(off.channels['changed:DETECTED_CRIME']).toEqual({ bell: false, telegram: false });
    const on = applyPrefsPatch(mergePrefs({ ...off }), { status_changed: true }, CATALOG);
    expect(on.channels['changed:APPLICATION']).toEqual({ bell: true, telegram: true });
  });

  it('catalog: status once, hidden columns absent, a new column lands in "Boshqa"', () => {
    const keys = keysOf(0);
    expect(keys.filter((k) => k === 'status_id')).toHaveLength(1);
    expect(keys).not.toContain('status');
    expect(keys).not.toContain('created_by_id');
    const other = CATALOG[0].groups.find((g) => g.key === 'other');
    expect(other?.fields.map((f) => f.key)).toEqual(['yangi_ustun']);
    expect(other?.default_on).toBe(false);
  });
});
