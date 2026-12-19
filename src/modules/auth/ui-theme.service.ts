import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { SystemSetting } from '../audit/system-setting.entity';
import { User } from '../users/user.entity';
import type { UiPreferences, UpdateUiPreferencesDto } from './dto/update-ui-preferences.dto';

export const SYSTEM_THEME_KEY = 'ui_theme_default';

const PREF_KEYS = [
  'theme_preference',
  'accent',
  'custom_hue',
  'surface',
  'bg_hue',
  'bg_shade',
  'custom_color',
  'bg_color',
] as const satisfies readonly (keyof UiPreferences)[];

/** Faqat ma'lum kalitlar (ValidationPipe whitelist bilan birga ikki qavat himoya). */
function pickPrefs(src: Partial<UiPreferences>): UiPreferences {
  const out: Record<string, unknown> = {};
  for (const key of PREF_KEYS) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  return out;
}

/**
 * Tizim bo'yicha standart ko'rinish (SUPER_ADMIN belgilaydi).
 *  - Hodimning o'z sozlamasi bo'lmasa — shu qo'llanadi;
 *  - hodim "Standart" tugmasini bosganda ham shu mavzuga qaytadi;
 *  - `apply_to_all` — barcha hodimlarning shaxsiy sozlamasini tozalaydi (keyingi kirishda tizim mavzusi).
 * `system_settings` (key/value, 500 belgi) jadvalida JSON sifatida saqlanadi — migratsiya talab qilinmaydi.
 */
@Injectable()
export class UiThemeService {
  constructor(
    @InjectRepository(SystemSetting)
    private readonly settingsRepo: Repository<SystemSetting>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  async getSystemTheme(): Promise<UiPreferences> {
    const row = await this.settingsRepo.findOne({ where: { key: SYSTEM_THEME_KEY } });
    if (!row?.value) return {};
    try {
      const parsed: unknown = JSON.parse(row.value);
      return parsed && typeof parsed === 'object' ? pickPrefs(parsed) : {};
    } catch {
      return {};
    }
  }

  async setSystemTheme(
    dto: UpdateUiPreferencesDto,
    applyToAll: boolean,
  ): Promise<{ theme: UiPreferences; reset_users: number }> {
    const theme = pickPrefs(dto);
    await this.settingsRepo.save({
      key: SYSTEM_THEME_KEY,
      value: JSON.stringify(theme),
      description: "Tizim bo'yicha standart interfeys ko'rinishi (rang, fon, rejim)",
    });
    let resetUsers = 0;
    if (applyToAll) {
      const res = await this.userRepo
        .createQueryBuilder()
        .update(User)
        .set({ ui_prefs: () => "'{}'::jsonb" })
        .where("ui_prefs IS NOT NULL AND ui_prefs <> '{}'::jsonb")
        .execute();
      resetUsers = res.affected ?? 0;
    }
    return { theme, reset_users: resetUsers };
  }

  async clearSystemTheme(): Promise<{ ok: true }> {
    await this.settingsRepo.delete({ key: SYSTEM_THEME_KEY });
    return { ok: true };
  }
}
