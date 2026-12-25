import { readdirSync } from 'node:fs';
import * as path from 'node:path';

import { getMetadataArgsStorage } from 'typeorm';

import { AUDITED_TABLES, isIgnoredColumn } from './audit-change.util';
import { ENTITY_TYPE_LABELS_UZ, hasFieldLabel, HISTORY_HIDDEN_FIELDS } from './audit-labels';

/** Yangi ustun qo'shib, nomini yozish esdan chiqsa — tarixda inglizcha kod chiqib qoladi */
describe('audit nomlari', () => {
  const root = path.resolve(__dirname, '..');
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
    );
  beforeAll(() => {
    walk(root)
      .filter((f) => f.endsWith('.entity.ts'))
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      .forEach((f) => require(f));
  });

  it("har bir audit qilinadigan jadval va ustunning o'zbekcha nomi bor", () => {
    const storage = getMetadataArgsStorage();
    const missing: string[] = [];
    let checked = 0;
    for (const [table, meta] of Object.entries(AUDITED_TABLES)) {
      if (!ENTITY_TYPE_LABELS_UZ[meta.entity_type]) missing.push(meta.entity_type);
      const target = storage.tables.find((t) => t.name === table)?.target;
      expect({ table, found: Boolean(target) }).toEqual({ table, found: true });
      for (const c of storage.columns.filter((x) => x.target === target)) {
        const name = c.options.name ?? c.propertyName;
        if (name === 'id' || name === 'created_at' || isIgnoredColumn(name)) continue;
        checked++;
        if (!hasFieldLabel(meta.entity_type, name)) missing.push(`${meta.entity_type}.${name}`);
      }
    }
    expect(missing).toEqual([]);
    expect(checked).toBeGreaterThan(200);
  });

  it("qo'lda yoziladigan maydonlar ham nomlangan", () => {
    const manual: Array<[string, string]> = [
      ['application', 'external_systems'],
      ['application', 'custom_fields'],
      ['application', 'documents'],
      ['application', 'document_text'],
      ['card', 'linked_numbers'],
      ['transfer', 'custom_fields'],
      ['detected_crime', 'suspects'],
      ['detected_crime', 'evidences'],
    ];
    expect(manual.filter(([e, f]) => !hasFieldLabel(e, f))).toEqual([]);
    expect(HISTORY_HIDDEN_FIELDS).not.toContain('status_id');
  });
});
