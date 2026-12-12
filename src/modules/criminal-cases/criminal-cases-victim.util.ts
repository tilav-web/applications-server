import type { EntityManager } from 'typeorm';

import {
  isSameNameIgnoringOrder,
  pickNameBirthMatch,
  splitNormalizedNameTokens,
  sqlDualScriptTokensLike,
} from '../../common/utils/dual-script-search.util';
import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { Citizen } from '../applications/citizens/citizen.entity';

/** Jabrlanuvchi nomi kamida F.I.SH. (3 ta so'z) bo'lishi shart: "Ali Valiyev" kabi qisqa nomlar bog'lanmaydi */
export const VICTIM_MATCH_MIN_NAME_TOKENS = 3;

/** Shuncha va undan ko'p nomzod bo'lsa moslik noaniq hisoblanadi */
export const VICTIM_MATCH_CANDIDATE_LIMIT = 10;

/**
 * Jabrlanuvchini `citizens` jadvalidagi mavjud fuqaroga ISHONCHLI moslash qoidasi (AGENTS §1.A.4).
 *
 * Jinoyat ishida faqat F.I.SH. va tug'ilgan sana bor (JSHSHIR/pasport yo'q), shuning uchun:
 *  - ism (kamida 3 ta so'z, alifbo va so'z tartibidan mustaqil) VA tug'ilgan sana ikkalasi ham bor va teng;
 *  - aynan bitta fuqaro mos kelsa bog'lanadi; 2+ mos fuqaro (noaniq) bo'lsa — `null`;
 *  - faqat ism bo'yicha HECH QACHON moslanmaydi;
 *  - yangi fuqaro YARATILMAYDI (kuchli identifikator yo'q — "axlat" profillar yaratmaslik uchun).
 */
export async function findVictimCitizenId(
  manager: EntityManager | undefined,
  fullName: string | null | undefined,
  birthDate: string | Date | null | undefined,
): Promise<string | null> {
  const name = fullName?.trim();
  const birth = normalizeBirthDate(birthDate);
  if (!manager || typeof manager.createQueryBuilder !== 'function') return null;
  if (!name || !birth) return null;
  if (splitNormalizedNameTokens(name).length < VICTIM_MATCH_MIN_NAME_TOKENS) return null;

  const nameCond = sqlDualScriptTokensLike('c.full_name', 'vNameTok', name);
  if (!nameCond) return null;

  const candidates = await manager
    .createQueryBuilder(Citizen, 'c')
    .select(['c.id', 'c.full_name', 'c.birth_date'])
    .where(nameCond.sql, nameCond.params)
    .andWhere('c.birth_date = :vBirth', { vBirth: birth })
    .orderBy('c.created_at', 'ASC')
    .take(VICTIM_MATCH_CANDIDATE_LIMIT + 1)
    .getMany();

  // Limitdan ko'p nomzod — noaniq (take() noaniqlikni yashirmasligi uchun +1 olinadi)
  if (candidates.length > VICTIM_MATCH_CANDIDATE_LIMIT) return null;

  const exact = candidates.filter(
    (c) => c.birth_date && isSameNameIgnoringOrder(c.full_name, name),
  );
  if (exact.length !== 1) return null;
  return pickNameBirthMatch(exact, name)?.id ?? null;
}

function normalizeBirthDate(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : toTashkentYmd(value);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
