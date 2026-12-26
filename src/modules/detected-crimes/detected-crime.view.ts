import type { DetectedCrime } from './entities/detected-crime.entity';

/** Ro'yxat javobi: jadvalda ko'rinmaydigan matn va chuqur JSON'larsiz (AGENTS.md §2E.1) */
export function toDetectedCrimeListItem(dc: DetectedCrime) {
  const cc = dc.criminal_case;
  return {
    id: dc.id,
    created_at: dc.created_at,
    updated_at: dc.updated_at,
    case_number: dc.case_number,
    criminal_case_id: dc.criminal_case_id,
    link_source: dc.link_source,
    kusp_number: dc.kusp_number,
    detected_at: dc.detected_at,
    qualification_type: dc.qualification_type,
    mjtk_article: dc.mjtk_article,
    detection_source_id: dc.detection_source_id,
    detection_source: dc.detection_source,
    crime_status_id: dc.crime_status_id,
    crime_status: dc.crime_status,
    status_id: dc.status_id,
    application_status: dc.application_status,
    deadline_at: dc.deadline_at,
    closed_at: dc.closed_at,
    detected_by_id: dc.detected_by_id,
    created_by_id: dc.created_by_id,
    suspects: dc.suspects,
    // Jinoyat ishidan
    title: dc.title,
    decision_number: dc.decision_number,
    previous_decision_numbers: dc.previous_decision_numbers,
    decision_date: dc.decision_date,
    external_stat_id: dc.external_stat_id,
    committed_at: dc.committed_at,
    committed_time_note: dc.committed_time_note,
    registered_at: dc.registered_at,
    crime_id: dc.crime_id,
    crime: dc.crime,
    crime_part: dc.crime_part,
    crime_band: dc.crime_band,
    is_attempt_jk25: dc.is_attempt_jk25,
    crime_gravity: dc.crime_gravity,
    crime_method_id: dc.crime_method_id,
    district_id: dc.district_id,
    district: dc.district,
    neighborhood_id: dc.neighborhood_id,
    neighborhood: dc.neighborhood,
    sector: dc.sector,
    investigating_organ: dc.investigating_organ,
    investigator: dc.investigator,
    card_approval_status: dc.card_approval_status,
    platform: dc.platform,
    estimated_damage: dc.estimated_damage,
    procedural_stage: cc?.procedural_stage ?? null,
  };
}

export function toDetectedCrimeView(dc: DetectedCrime) {
  const cc = dc.criminal_case;
  return {
    ...toDetectedCrimeListItem(dc),
    report_number: dc.report_number,
    report_date: dc.report_date,
    channel_or_source_url: dc.channel_or_source_url,
    measures: dc.measures,
    decision_note: dc.decision_note,
    sla_days: dc.sla_days,
    extended_until: dc.extended_until,
    extension_reason: dc.extension_reason,
    prosecutor_approval_number: dc.prosecutor_approval_number,
    detected_by: dc.detected_by,
    created_by: dc.created_by,
    evidences: dc.evidences,
    // Jinoyat ishidan
    description: dc.description,
    account_type: dc.account_type,
    crime_category_label: dc.crime_category_label,
    crime_method: dc.crime_method,
    cyber_district_id: dc.cyber_district_id,
    cyber_district: dc.cyber_district,
    investigation_result: dc.investigation_result,
    suspect_tree: dc.suspect_tree,
    officer_notes: dc.officer_notes,
    transfers: cc?.transfers ?? [],
    damages: cc?.damages ?? [],
  };
}

export type DetectedCrimeListItem = ReturnType<typeof toDetectedCrimeListItem>;
export type DetectedCrimeView = ReturnType<typeof toDetectedCrimeView>;
