import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../../common/database/base.entity';
import { cyrillicToLatinNormalized } from '../../../../common/utils/uzbek-latin.util';
import { Bank } from './bank.entity';

/** Bank nomidagi umumiy (ma'no bermaydigan) so'zlar — taqqoslashda tashlab yuboriladi */
const BANK_NOISE_TOKENS = new Set([
  'ao',
  'aj',
  'atb',
  'atib',
  'akb',
  'aatb',
  'ajb',
  'jsc',
  'oao',
  'pao',
  'chakb',
  'xatb',
  'at',
  'bank',
  'banki',
  'banka',
  'banke',
  'of',
  'uzbekistan',
  'uzbekistana',
  'ozbekiston',
  'respublikasi',
]);

/**
 * Bank nomini alias kalitiga aylantiradi: kirill → lotin, kichik harf, tinish belgilarisiz,
 * "AO / ATB / bank / banki" kabi umumiy so'zlarsiz.
 *   "Халқ банк" → "xalq", "Xalq Banki" → "xalq", "AO ANOR BANK" → "anor",
 *   "Ипотека-банк" → "ipoteka", "Ipotekabank" → "ipoteka", "Ўзмиллийбанк" → "ozmilliy".
 */
export function normalizeBankAlias(raw?: string | null): string | null {
  if (!raw) return null;
  const latin = cyrillicToLatinNormalized(String(raw)).toLowerCase();
  const tokens = latin
    .replace(/[ʻʼ'`‘’"«»]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .filter((t) => !BANK_NOISE_TOKENS.has(t));
  let key = tokens.join('');
  // Qo'shib yozilgan "...bank" / "...banki" qo'shimchasi (Ipotekabank, Ozmilliybank)
  key = key.replace(/(banki|bank)$/, '');
  return key.length >= 2 ? key : null;
}

@Entity('bank_aliases')
@Index('UQ_bank_aliases_alias', ['alias'], { unique: true })
@Index('IDX_bank_aliases_bank_id', ['bank_id'])
export class BankAlias extends BaseEntity {
  @Column({ name: 'bank_id', type: 'uuid' })
  bank_id: string;

  @ManyToOne(() => Bank, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'bank_id' })
  bank: Bank;

  /** `normalizeBankAlias()` natijasi */
  @Column({ name: 'alias', type: 'varchar', length: 120 })
  alias: string;

  /** Hodim kiritgan asl ko'rinish (UI uchun) */
  @Column({ name: 'label', type: 'varchar', length: 150, nullable: true })
  label: string | null;
}
