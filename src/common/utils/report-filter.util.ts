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
