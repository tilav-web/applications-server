import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Regression guard: `.select('DISTINCT x', ...)` / `.addSelect('DISTINCT x', ...)` is invalid
 * with TypeORM because selections get reordered, so DISTINCT can land in the middle of the
 * column list ("syntax error at or near DISTINCT" — GET /regional-summaries/uploaders, 2026-12-14).
 * Use `.distinct(true)` or `COUNT(DISTINCT x)` instead. Unit tests mock the query builder and
 * cannot catch this, hence a source scan.
 */
const SRC_ROOT = path.resolve(__dirname, '../..');
const BAD_DISTINCT = /\b(?:select|addSelect)\(\s*['"`]\s*DISTINCT\s/i;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) out.push(full);
  }
  return out;
}

describe('query builder DISTINCT usage', () => {
  it('never starts a select() / addSelect() expression with DISTINCT', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC_ROOT)) {
      fs.readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (BAD_DISTINCT.test(line)) {
            offenders.push(`${path.relative(SRC_ROOT, file)}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});
