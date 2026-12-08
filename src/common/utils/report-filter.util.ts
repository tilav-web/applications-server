import { BadRequestException } from '@nestjs/common';

const FILTER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Bitta yoki vergul bilan ajratilgan UUID ro'yxatini tahlil qiladi (masalan: "uuid1,uuid2").
 */
export function parseUuidFilterList(
  value?: string | null,
  options?: { strict?: boolean; fieldName?: string },
): string[] {
  if (!value || typeof value !== 'string') return [];
  const rawParts = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return [];

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of rawParts) {
    if (!FILTER_UUID_RE.test(id)) {
      if (options?.strict) {
        throw new BadRequestException(`Noto'g'ri UUID formati: ${options.fieldName || 'id'}`);
      }
      continue;
    }
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  return unique;
}

export function parseOptionalReportNumber(value?: string | number | null): number | undefined {
  if (value === undefined || value === null) return undefined;
  const normalized = String(value).replace(/\s+/g, '').trim();
  if (!normalized) return undefined;
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return num;
}

export function parseOptionalBooleanFlag(value?: string | null): 'true' | 'false' | undefined {
  const trimmed = value?.trim().toLowerCase();
  if (trimmed === 'true' || trimmed === 'false') return trimmed;
  return undefined;
}

export function parseOptionalTrimmed(value?: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function formatAmountFilterLabel(minAmount?: number, maxAmount?: number): string | null {
  if (minAmount === undefined && maxAmount === undefined) return null;
  const fmt = (n: number) => `${n.toLocaleString('ru-RU')} so'm`;
  if (minAmount !== undefined && maxAmount !== undefined) {
    return `Zarar: ${fmt(minAmount)} - ${fmt(maxAmount)}`;
  }
  if (minAmount !== undefined) {
    return `Zarar: ${fmt(minAmount)} dan yuqori`;
  }
  return `Zarar: ${fmt(maxAmount!)} gacha`;
}
