import type { ValueTransformer } from 'typeorm';

/**
 * PostgreSQL decimal/numeric/bigint ustunlari string sifatida qaytishini
 * avtomatik JavaScript number turiga aylantiruvchi transformer (nullable ustunlar uchun).
 */
export const nullableNumericTransformer: ValueTransformer = {
  to(value: number | string | null | undefined): number | null {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  },
  from(value: string | number | null | undefined): number | null {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  },
};

/**
 * PostgreSQL decimal/numeric/bigint ustunlari uchun NOT NULL number transformer.
 */
export const numericTransformer: ValueTransformer = {
  to(value: number | string | null | undefined): number {
    if (value === null || value === undefined || value === '') return 0;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  },
  from(value: string | number | null | undefined): number {
    if (value === null || value === undefined || value === '') return 0;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  },
};
