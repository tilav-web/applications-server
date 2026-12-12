// Standalone: HEAD (pre-change) damage parser copied verbatim from criminal-cases.utils.ts.
// Not part of the app build. Used only by compare-damage-parser.ts.
import { normalizeApostrophes } from '../src/common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../src/common/utils/uzbek-latin.util';

export function extractDamageFromTextOld(text: string | null | undefined): {
  damageAmount: number | null;
  damageCurrency: 'UZS' | 'USD' | 'EUR' | 'RUB';
} {
  if (!text) return { damageAmount: null, damageCurrency: 'UZS' };

  const latin = normalizeApostrophes(cyrillicToLatinNormalized(text));
  // 16 xonali kartalar va sanalarni (DD.MM.YYYY) zarar sifatida o'qimaslik uchun niqoblaymiz
  const cleaned = latin
    .replace(/(?<!\d)(?:\d[ -]?){15}\d(?!\d)/g, ' ')
    .replace(/\b\d{1,2}\.\d{1,2}\.(?:19|20)\d{2}\b/g, ' ');

  const parseUzNumber = (rawNum: string): number | null => {
    const s = rawNum.trim().replace(/\s+/g, '');
    if (!s) return null;
    // Minglik ajratuvchi sifatida nuqta/vergul: "3.641.000" yoki "1,230,000"
    if (/^\d{1,3}([.,]\d{3})+$/.test(s)) {
      const val = Number(s.replace(/[.,]/g, ''));
      return Number.isFinite(val) ? val : null;
    }
    // O'nlik kasr: "16.5" yoki "1,5" (masalan "1,5 mln so'm")
    const normalized = s.replace(/,/g, '.');
    if (/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
      const val = Number(normalized);
      return Number.isFinite(val) ? val : null;
    }
    // Bir nechta ajratuvchili aralash holat: "1.230.000,50"
    const digitsOnly = s.replace(/[^\d]/g, '');
    if (digitsOnly.length >= 4 && digitsOnly.length <= 13) {
      const val = Number(digitsOnly);
      return Number.isFinite(val) ? val : null;
    }
    return null;
  };

  const candidates: Array<{
    amount: number;
    currency: 'UZS' | 'USD' | 'EUR' | 'RUB';
    score: number;
  }> = [];

  // A) "16 mln 500 ming so'm" / "16.5 mln. so'm" / "500 ming so'm"
  const scaledRegex =
    /(?<!\d)(\d+(?:[.,]\d{1,3})?)\s*(mlrd|milliard|mln|million|ming)\.?\s*(?:(\d+(?:[.,]\d{1,2})?)\s*ming\.?\s*)?(so'm|sum|aqsh\s*dollari|dollar|usd|\$|yevro|evro|eur|rubl|rub)?/gi;
  let m: RegExpExecArray | null;
  while ((m = scaledRegex.exec(cleaned)) !== null) {
    const base = parseUzNumber(m[1]);
    if (base === null || base <= 0) continue;
    const unit = m[2].toLowerCase();
    const extraMing = m[3] ? parseUzNumber(m[3]) || 0 : 0;
    const currRaw = (m[4] || '').toLowerCase();

    // "ming" faqat yonida valyuta yoki kontekst bo'lsa olinadi
    if (unit === 'ming' && !currRaw) continue;

    let mult = 1;
    if (unit.startsWith('mlrd') || unit.startsWith('milliard')) mult = 1_000_000_000;
    else if (unit.startsWith('mln') || unit.startsWith('million')) mult = 1_000_000;
    else if (unit === 'ming') mult = 1_000;

    const total = Math.round((base * mult + extraMing * 1_000) * 100) / 100;
    if (total < 1000 || total > 100_000_000_000) continue;

    let currency: 'UZS' | 'USD' | 'EUR' | 'RUB' = 'UZS';
    if (currRaw.includes('dollar') || currRaw.includes('usd') || currRaw === '$') currency = 'USD';
    else if (currRaw.includes('evro') || currRaw.includes('eur')) currency = 'EUR';
    else if (currRaw.includes('rub')) currency = 'RUB';

    candidates.push({ amount: total, currency, score: currRaw ? 3 : 2 });
  }

  // B) To'g'ridan-to'g'ri raqam + valyuta: "3.641.000 so'm", "1 230 000 sum", "2 500 AQSh dollari"
  const directRegex =
    /(?<!\d)(\d{1,3}(?:[\s.,]\d{3})+|\d{4,12})(?:[.,](\d{1,2}))?\s*(so'm|sum|aqsh\s*dollari|dollar|usd|\$|yevro|evro|eur|rubl|rub)\b/gi;
  while ((m = directRegex.exec(cleaned)) !== null) {
    const base = parseUzNumber(m[1]);
    if (base === null || base <= 0) continue;
    const frac = m[2] ? Number(`0.${m[2]}`) : 0;
    const total = Math.round((base + frac) * 100) / 100;
    const currRaw = m[3].toLowerCase();

    let currency: 'UZS' | 'USD' | 'EUR' | 'RUB' = 'UZS';
    if (currRaw.includes('dollar') || currRaw.includes('usd') || currRaw === '$') currency = 'USD';
    else if (currRaw.includes('evro') || currRaw.includes('eur')) currency = 'EUR';
    else if (currRaw.includes('rub')) currency = 'RUB';

    if (currency === 'UZS' && (total < 1_000 || total > 100_000_000_000)) continue;
    if (currency !== 'UZS' && (total < 1 || total > 50_000_000)) continue;

    candidates.push({ amount: total, currency, score: 4 });
  }

  // C) USD kichik summalar: "350 AQSh dollari", "500$"
  const smallFxRegex =
    /(?<!\d)(\d{1,4}(?:[.,]\d{1,2})?)\s*(aqsh\s*dollari|dollar|usd|\$|yevro|evro|eur)\b/gi;
  while ((m = smallFxRegex.exec(cleaned)) !== null) {
    const val = parseUzNumber(m[1]);
    if (val === null || val < 10 || val > 50_000_000) continue;
    const currRaw = m[2].toLowerCase();
    const currency: 'USD' | 'EUR' =
      currRaw.includes('evro') || currRaw.includes('eur') ? 'EUR' : 'USD';
    candidates.push({ amount: val, currency, score: 3 });
  }

  if (candidates.length === 0) {
    return { damageAmount: null, damageCurrency: 'UZS' };
  }

  // Eng ishonchli va asosiy (ko'pincha umumiy zarar eng katta summa bo'ladi) nomzodni tanlaymiz
  candidates.sort((a, b) => {
    if (a.currency === 'UZS' && b.currency !== 'UZS') return -1;
    if (b.currency === 'UZS' && a.currency !== 'UZS') return 1;
    if (b.score !== a.score) return b.score - a.score;
    return b.amount - a.amount;
  });

  return {
    damageAmount: candidates[0].amount,
    damageCurrency: candidates[0].currency,
  };
}
