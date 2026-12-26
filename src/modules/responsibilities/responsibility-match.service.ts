import { Injectable } from '@nestjs/common';
import { DataSource, type ObjectLiteral, type SelectQueryBuilder } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import { isDistrictScopedRole } from '../../common/utils/district-scope.util';
import { formatSum, type ResponsibilityEntityType } from './responsibility.types';
import { amountSql, districtColumns, RECORD_TABLES, repeatSql } from './responsibility-match.util';

export interface ResponsibleMatch {
  record_id: string;
  user_id: string;
  /** Nega tegishli: "Usul: Fishing", "Zarar 50 000 000 so‘m dan yuqori" */
  reasons: string[];
}

interface MatchRow {
  record_id: string;
  user_id: string;
  criterion: string;
  method_name: string | null;
  article: string | null;
  crime_title: string | null;
  min_amount: string | null;
}

interface OwnRow {
  criterion: string;
  crime_method_id: string | null;
  crime_id: string | null;
  min_amount: string | null;
}

/** Tuman doirasidagi rollar — SQL uchun (yagona manba: isDistrictScopedRole) */
const SCOPED_ROLES = Object.values(Role).filter((r) => isDistrictScopedRole(r));

@Injectable()
export class ResponsibilityMatchService {
  constructor(private readonly dataSource: DataSource) {}

  /** Berilgan yozuvlar qaysi hodimlarga tegishli (har yozuv × hodim uchun bitta natija) */
  async findMatches(
    kind: ResponsibilityEntityType,
    recordIds: readonly string[],
    /** O'chirilgan yozuv ham kimga tegishli ekanini bilish uchun (o'chirish xabari) */
    { includeDeleted = false }: { includeDeleted?: boolean } = {},
  ): Promise<ResponsibleMatch[]> {
    if (recordIds.length === 0) return [];
    const districtMatch = districtColumns(kind, 'f')
      .map((c) => `uad.district_id = ${c}`)
      .join(' OR ');
    const rows: MatchRow[] = await this.dataSource.query(
      `WITH f AS MATERIALIZED (
         SELECT a.id, a.crime_method_id, a.crime_id, a.district_id,
                ${kind === 'APPLICATION' ? '' : 'a.cyber_district_id,'}
                ${amountSql(kind, 'a')} AS amount,
                ${repeatSql(kind, 'a')} AS is_repeat
         FROM ${RECORD_TABLES[kind]} a
         WHERE ${includeDeleted ? '' : 'a.is_deleted = false AND '}a.id = ANY($1::uuid[])
       )
       SELECT f.id AS record_id, r.user_id, r.criterion, r.min_amount,
              cm.name AS method_name, c.article, c.title AS crime_title
       FROM f
       JOIN user_responsibilities r ON r.entity_type = $2 AND (
         (r.criterion = 'CRIME_METHOD' AND r.crime_method_id = f.crime_method_id)
         OR (r.criterion = 'CRIME' AND r.crime_id = f.crime_id)
         OR (r.criterion = 'MIN_AMOUNT' AND f.amount >= r.min_amount)
         OR (r.criterion = 'REPEAT' AND f.is_repeat)
       )
       JOIN users u ON u.id = r.user_id
       JOIN auth au ON au.id = u.auth_id
       LEFT JOIN crime_methods cm ON cm.id = r.crime_method_id
       LEFT JOIN crimes c ON c.id = r.crime_id
       WHERE NOT (au.role::text = ANY($3::text[]))
          OR EXISTS (SELECT 1 FROM user_assigned_districts uad WHERE uad.user_id = u.id AND (${districtMatch}))
       ORDER BY f.id, r.user_id, r.criterion`,
      [recordIds, kind, SCOPED_ROLES],
    );

    const byPair = new Map<string, ResponsibleMatch>();
    for (const row of rows) {
      const key = `${row.record_id}|${row.user_id}`;
      const match = byPair.get(key) ?? {
        record_id: row.record_id,
        user_id: row.user_id,
        reasons: [],
      };
      match.reasons.push(this.reasonOf(row));
      byPair.set(key, match);
    }
    return [...byPair.values()];
  }

  async findUserIds(kind: ResponsibilityEntityType, recordId: string): Promise<string[]> {
    return (await this.findMatches(kind, [recordId])).map((m) => m.user_id);
  }

  /**
   * Ro'yxat so'roviga "Menga tegishli" shartini qo'shadi. Tuman cheklovini ro'yxatning o'zi qo'yadi.
   * Mas'uliyati yo'q hodimga hech narsa tegishli emas (bo'sh ro'yxat).
   */
  async applyMineFilter<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    kind: ResponsibilityEntityType,
    alias: string,
    authId?: string,
  ): Promise<void> {
    const rows: OwnRow[] = authId
      ? await this.dataSource.query(
          `SELECT r.criterion, r.crime_method_id, r.crime_id, r.min_amount
           FROM user_responsibilities r JOIN users u ON u.id = r.user_id
           WHERE u.auth_id = $1 AND r.entity_type = $2`,
          [authId, kind],
        )
      : [];
    const methodIds = rows.flatMap((r) => r.crime_method_id ?? []);
    const crimeIds = rows.flatMap((r) => r.crime_id ?? []);
    const minAmount = rows.find((r) => r.criterion === 'MIN_AMOUNT')?.min_amount;

    // Aniqlangan jinoyat ustunlari qisman ishda: shart birlashgan ko'rinishda tekshiriladi
    const viaView = kind === 'DETECTED_CRIME';
    const a = viaView ? 'mine_row' : alias;
    const parts: string[] = [];
    const params: Record<string, unknown> = {};
    if (methodIds.length > 0) {
      parts.push(`${a}.crime_method_id IN (:...mineMethodIds)`);
      params.mineMethodIds = methodIds;
    }
    if (crimeIds.length > 0) {
      parts.push(`${a}.crime_id IN (:...mineCrimeIds)`);
      params.mineCrimeIds = crimeIds;
    }
    if (minAmount) {
      parts.push(`${amountSql(kind, a)} >= :mineMinAmount`);
      params.mineMinAmount = Number(minAmount);
    }
    if (rows.some((r) => r.criterion === 'REPEAT')) parts.push(repeatSql(kind, a));
    const own = parts.length > 0 ? `(${parts.join(' OR ')})` : '1 = 0';
    qb.andWhere(
      viaView && parts.length > 0
        ? `${alias}.id IN (SELECT ${a}.id FROM ${RECORD_TABLES[kind]} ${a} WHERE ${own})`
        : own,
      params,
    );
  }

  private reasonOf(row: MatchRow): string {
    switch (row.criterion) {
      case 'CRIME_METHOD':
        return `Usul: ${row.method_name ?? '—'}`;
      case 'CRIME':
        return `Modda: ${row.article || row.crime_title || '—'}`;
      case 'MIN_AMOUNT':
        return `Zarar ${formatSum(Number(row.min_amount))} va undan yuqori`;
      default:
        return 'Takroriy murojaat yoki karta';
    }
  }
}
