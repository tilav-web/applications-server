/**
 * POS-terminal va merchant identifikatorlarini yagona (dublikatsiz) formatga keltiradi:
 * bo'shliqlar olib tashlanadi, katta harfga o'tkaziladi, faqat lotin harf/raqam va `-`, `_` qoldiriladi.
 * Bir xil terminal turli arizalarda "ab 1234" yoki "AB1234" ko'rinishida kiritilsa ham bitta yozuv bo'ladi.
 */
export function normalizeTerminalMerchantCode(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 64);
  return clean || null;
}
