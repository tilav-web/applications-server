/**
 * Eski va yangi fabula zarar parserini solishtiradi (ilovaga kirmaydi).
 *
 * Ishlatish (server/ papkasidan):
 *   npx ts-node scripts/compare-damage-parser.ts <fayl.csv>
 *
 * CSV ustunlari (sarlavha qatori shart): id,fabula,damage_amount
 *   - fabula vergul/qator uzilishi bo'lsa "qo'shtirnoq" ichida, ichki qo'shtirnoq "" shaklida.
 *   - damage_amount — bazadagi joriy qiymat (bo'sh bo'lishi mumkin).
 * Misol so'rov: \copy (SELECT id, fabula, damage_amount FROM criminal_cases WHERE is_deleted=false) TO 'cc.csv' CSV HEADER
 */
import * as fs from 'node:fs';

import { extractDamageFromText } from '../src/modules/criminal-cases/criminal-cases.utils';
import { extractDamageFromTextOld } from './old-damage-parser';

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const file = process.argv[2];
if (!file) {
  console.error('Foydalanish: npx ts-node scripts/compare-damage-parser.ts <fayl.csv>');
  process.exit(1);
}
const [header, ...rows] = parseCsv(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const idx = (n: string) => header.map((h) => h.trim().toLowerCase()).indexOf(n);
const iId = idx('id');
const iFab = idx('fabula');
const iDmg = idx('damage_amount');
if (iId < 0 || iFab < 0) {
  console.error('CSV da "id" va "fabula" ustunlari bo\'lishi shart');
  process.exit(1);
}

let changed = 0;
let oldTotal = 0;
let newTotal = 0;
let storedTotal = 0;
console.log('id\tstored\told\tnew\tcurrency_old\tcurrency_new\tCHANGED');
for (const r of rows) {
  const oldRes = extractDamageFromTextOld(r[iFab]);
  const newRes = extractDamageFromText(r[iFab]);
  const stored = iDmg >= 0 && r[iDmg] ? Number(r[iDmg]) : null;
  const diff =
    oldRes.damageAmount !== newRes.damageAmount || oldRes.damageCurrency !== newRes.damageCurrency;
  if (diff) {
    changed++;
    console.log(
      [
        r[iId],
        stored ?? '',
        oldRes.damageAmount ?? '',
        newRes.damageAmount ?? '',
        oldRes.damageCurrency,
        newRes.damageCurrency,
        'YES',
      ].join('\t'),
    );
  }
  if (oldRes.damageCurrency === 'UZS') oldTotal += oldRes.damageAmount ?? 0;
  if (newRes.damageCurrency === 'UZS') newTotal += newRes.damageAmount ?? 0;
  storedTotal += stored ?? 0;
}
console.log('---');
console.log(`rows: ${rows.length}, changed: ${changed}`);
console.log(`UZS total old parser: ${oldTotal}`);
console.log(`UZS total new parser: ${newTotal} (delta ${newTotal - oldTotal})`);
console.log(`stored damage_amount total: ${storedTotal}`);
