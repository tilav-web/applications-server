import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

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
}
