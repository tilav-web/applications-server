import { BadRequestException } from '@nestjs/common';

export const MAX_SVG_LENGTH = 50_000;

const FORBIDDEN: ReadonlyArray<[RegExp, string]> = [
  [/<!DOCTYPE|<!ENTITY|<\?/i, 'DOCTYPE / XML ko‘rsatmasi'],
  [/<(?:[\w-]+:)?(?:script|foreignObject|iframe|object|embed)\b/i, 'skript yoki HTML qismi'],
  [/<(?:[\w-]+:)?image\b/i, 'ichiga joylangan rasm'],
  [/[\s"'/]on[a-z]+\s*=/i, 'hodisa (on…) atributi'],
  [/\bhref\s*=\s*(?:"\s*[^#"\s]|'\s*[^#'\s])/i, 'tashqi havola'],
  [/@import|url\(\s*["']?\s*(?!["'#\s])/i, 'tashqi manba'],
  [/javascript:/i, 'skript'],
];

/**
 * Yuklangan SVG'ni tekshiradi. Client uni faqat rasm sifatida (data URI) chizadi, shuning uchun
 * bu ikkinchi himoya qatlami: xavfli yoki tashqi manbaga bog'langan fayl umuman saqlanmaydi.
 */
export function assertSafeSvg(raw: string): string {
  const svg = raw.trim();
  if (svg.length > MAX_SVG_LENGTH) {
    throw new BadRequestException('SVG juda katta (ko‘pi bilan 50 KB)');
  }
  const openTag = /^<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!openTag || !/(?:<\/svg>|\/>)$/i.test(svg)) {
    throw new BadRequestException('Bu SVG kodi emas');
  }
  if (!/\sviewBox\s*=/.test(openTag)) {
    throw new BadRequestException('SVG’da viewBox (o‘lcham) ko‘rsatilmagan');
  }
  for (const [re, label] of FORBIDDEN) {
    if (re.test(svg)) throw new BadRequestException(`SVG qabul qilinmadi: ${label} bor`);
  }
  return svg;
}
