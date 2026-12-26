import type { District } from '../applications/districts/district.entity';
import type { Neighborhood } from '../applications/neighborhoods/neighborhood.entity';
import { computeFabulaHash } from '../detected-crimes/detected-crimes.service';
import {
  cleanCrimeBand,
  cleanCrimePart,
  parseBoolFlag,
  parseGravity,
  parseJk25Flag,
} from '../detected-crimes/detected-crimes-import.service';
import {
  type DetectedCrime,
  DetectedCrimeQualification,
} from '../detected-crimes/entities/detected-crime.entity';

type RowColumn =
  | 'account_type'
  | 'is_attempt_jk25'
  | 'crime_part'
  | 'crime_band'
  | 'committed_time_note'
  | 'decision_label'
  | 'sector'
  | 'card_approval_status'
  | 'investigation_result'
  | 'crime_gravity'
  | 'classification'
  | 'in_mahalla'
  | 'public_place'
  | 'special_flag'
  | 'ng_area_type'
  | 'ng_area_name'
  | 'special_object_jiem'
  | 'iib_flag'
  | 'cyber_flag'
  | 'market_area'
  | 'iio_flag'
  | 'refusal_organ';

interface CaseRow {
  row: (column: RowColumn) => string | null;
  externalStatId: string | null;
  jiNumber: string | null;
  fabula: string | null;
  articleLabel: string | null;
  crimeId: string | null;
  crimeMethodId: string | null;
  district: Pick<District, 'id' | 'name'> | null;
  neighborhood: Pick<Neighborhood, 'id' | 'name' | 'sector'> | null;
  cyberDistrictId: string | null;
  organId: string | null;
  investigatorId: string | null;
  committedAt: Date | null;
  initiatedAt: Date | null;
  registeredAt: Date | null;
  damageAmount: number | null;
  platform: string | null;
  isSolved: boolean;
}

/**
 * Jinoyat ishlari hisobotidagi qatorni «Aniqlangan jinoyatlar» ustunlariga o'giradi.
 * J.I. raqami `decision_number` ga yoziladi: `case_number` — ichki AJ-... kodi, u takrorlanmas,
 * bitta J.I. raqami ostida esa bir nechta epizod bo'ladi.
 * Mavjud yozuvda bo'sh Excel katagi hodim kiritgan qiymatni o'chirmaydi.
 */
export function buildDetectedCrimeFields(
  existing: DetectedCrime | null,
  c: CaseRow,
): Partial<DetectedCrime> {
  const part = cleanCrimePart(c.row('crime_part'));
  const band = cleanCrimeBand(c.row('crime_band'));
  const sector = Math.round(Number(c.row('sector')));
  const jk25 = c.row('is_attempt_jk25');

  const fields: Partial<DetectedCrime> = {
    external_stat_id: c.externalStatId,
    account_type: c.row('account_type'),
    decision_number: c.jiNumber,
    decision_date: c.initiatedAt,
    decision_note: c.row('decision_label'),
    committed_at: c.committedAt,
    committed_time_note: c.row('committed_time_note'),
    registered_at: c.registeredAt,
    crime_id: c.crimeId,
    crime_part: part,
    crime_band: band,
    is_attempt_jk25: jk25 === null ? undefined : parseJk25Flag(jk25),
    crime_gravity: parseGravity(c.row('crime_gravity')),
    crime_category_label: c.row('classification'),
    crime_method_id: c.crimeMethodId,
    district_id: c.district?.id,
    neighborhood_id: c.neighborhood?.id,
    sector: sector >= 1 && sector <= 4 ? sector : (c.neighborhood?.sector ?? null),
    cyber_district_id: c.cyberDistrictId,
    investigating_organ_id: c.organId,
    investigator_id: c.investigatorId,
    card_approval_status: c.row('card_approval_status'),
    investigation_result: c.row('investigation_result'),
    is_solved: c.isSolved,
    platform: c.platform,
    estimated_damage: c.damageAmount === null ? null : Number(c.damageAmount.toFixed(2)),
    stat_flags: {
      ...existing?.stat_flags,
      in_mahalla: parseBoolFlag(c.row('in_mahalla')),
      public_place: parseBoolFlag(c.row('public_place')),
      special: parseBoolFlag(c.row('special_flag')),
      nat_guard_type: c.row('ng_area_type'),
      nat_guard_name: c.row('ng_area_name'),
      special_object_jiem: c.row('special_object_jiem'),
      iib_flag: parseBoolFlag(c.row('iib_flag')),
      is_cyber: parseBoolFlag(c.row('cyber_flag')),
      market_area: c.row('market_area'),
      iio_flag: parseBoolFlag(c.row('iio_flag')),
      rejected_organ: c.row('refusal_organ'),
    },
  };

  if (c.fabula) {
    fields.description = c.fabula;
    fields.fabula_hash = computeFabulaHash(c.fabula);
  }

  if (!existing) {
    const qualification = [c.articleLabel || 'Jinoyat ishi', part, band && `${band}-band`]
      .filter(Boolean)
      .join(' ');
    const place = [c.district?.name, c.neighborhood?.name].filter(Boolean).join(', ');
    fields.title = [qualification, place].filter(Boolean).join(' — ').slice(0, 250);
    fields.qualification_type = DetectedCrimeQualification.CRIMINAL;
    fields.detected_at = c.initiatedAt ?? c.registeredAt ?? c.committedAt ?? new Date();
  } else {
    const old = existing.decision_number?.trim();
    const history = existing.previous_decision_numbers ?? [];
    if (old && c.jiNumber && old.toLowerCase() !== c.jiNumber.toLowerCase()) {
      fields.previous_decision_numbers = history.some(
        (h) => h.number.toLowerCase() === old.toLowerCase(),
      )
        ? history
        : [
            ...history,
            { number: old, replaced_by: c.jiNumber, replaced_at: new Date().toISOString() },
          ];
    }
  }

  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null && value !== undefined),
  );
}
