import { IsIn, IsInt, IsOptional, Matches, Max, Min, ValidateIf } from 'class-validator';

export const UI_THEME_PREFERENCES = ['light', 'dark', 'system'] as const;
export const UI_ACCENTS = [
  'blue',
  'ocean',
  'teal',
  'emerald',
  'indigo',
  'violet',
  'fuchsia',
  'graphite',
  'custom',
] as const;
export const UI_SURFACES = ['tinted', 'neutral', 'contrast'] as const;

export type UiPreferences = {
  theme_preference?: (typeof UI_THEME_PREFERENCES)[number];
  accent?: (typeof UI_ACCENTS)[number];
  custom_hue?: number;
  surface?: (typeof UI_SURFACES)[number];
  /** Fon tusi; `null` — asosiy rangga mos */
  bg_hue?: number | null;
  /** Fon yorug'ligi (-3 … +3) */
  bg_shade?: number;
  /** Asosiy rang uchun aniq HEX; `null` — tus bo'yicha */
  custom_color?: string | null;
  /** Fon uchun aniq HEX; `null` — standart */
  bg_color?: string | null;
};

export class UpdateUiPreferencesDto implements UiPreferences {
  @IsOptional()
  @IsIn(UI_THEME_PREFERENCES, { message: "Rejim noto'g'ri" })
  theme_preference?: (typeof UI_THEME_PREFERENCES)[number];

  @IsOptional()
  @IsIn(UI_ACCENTS, { message: "Asosiy rang noto'g'ri" })
  accent?: (typeof UI_ACCENTS)[number];

  @IsOptional()
  @IsInt({ message: "Rang tusi butun son bo'lishi kerak" })
  @Min(0)
  @Max(359)
  custom_hue?: number;

  @IsOptional()
  @IsIn(UI_SURFACES, { message: "Sirt uslubi noto'g'ri" })
  surface?: (typeof UI_SURFACES)[number];

  // null ruxsat etiladi ("asosiy rangga mos"), undefined — o'zgartirilmaydi
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsInt({ message: "Fon tusi butun son bo'lishi kerak" })
  @Min(0)
  @Max(359)
  bg_hue?: number | null;

  @IsOptional()
  @IsInt({ message: "Fon yorug'ligi butun son bo'lishi kerak" })
  @Min(-3)
  @Max(3)
  bg_shade?: number;

  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: "Rang #RRGGBB ko'rinishida bo'lishi kerak" })
  custom_color?: string | null;

  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: "Fon rangi #RRGGBB ko'rinishida bo'lishi kerak" })
  bg_color?: string | null;
}
