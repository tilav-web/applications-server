import { CrimeGravity } from '../../../../common/enums/crime-gravity.enum';
import { formatUzbekName } from '../../../../common/utils/name-formatter.util';
import {
  type DetectedCrime,
  DetectedCrimeQualification,
} from '../../../detected-crimes/entities/detected-crime.entity';
import {
  adaptToScript,
  formatAmountNumber,
  formatDateUzbek,
  numberToWordsUz,
} from '../utils/transliterate.util';
import {
  buildOfficerAndHeadContext,
  formatShortDateDots,
  parseSuspectTreeData,
  type TemplateOfficerUser,
} from './template-data.builder';

const QUALIFICATION_LABELS: Record<string, string> = {
  [DetectedCrimeQualification.CRIMINAL]: 'Jinoyat ishi (JK)',
  [DetectedCrimeQualification.ADMINISTRATIVE]: 'Ma’muriy huquqbuzarlik (MJTK)',
  [DetectedCrimeQualification.PRE_INVESTIGATION]: 'Tergovga qadar tekshiruv',
};

const GRAVITY_LABELS: Record<string, string> = {
  [CrimeGravity.UNCHA_OGIR_BOLMAGAN]: 'Uncha og‘ir bo‘lmagan',
  [CrimeGravity.ORTA_OGIR]: 'O‘rta og‘ir',
  [CrimeGravity.OGIR]: 'Og‘ir',
  [CrimeGravity.JUDA_OGIR]: 'O‘ta og‘ir',
};

const ROLE_IN_CRIME_LABELS: Record<string, string> = {
  TASHKILOTCHI: 'Tashkilotchi',
  ADMIN: 'Admin / Kanal egasi',
  IJROCHI: 'Ijrochi',
  VOSITACHI: 'Vositachi',
  KARTA_EGASI: 'Dropper / Karta egasi',
  BOSHQA: 'Boshqa',
};

const DETENTION_STATUS_LABELS: Record<string, string> = {
  USHLANGAN: 'Ushlangan (Qamoqda)',
  QIDIRUVDA: 'Qidiruvda',
  TILXATDA: 'Munosib xulq-atvor tilxatida',
  OZODLIKDA: 'Ozodlikda',
  ANIQLANMOQDA: 'Aniqlanmoqda',
};

const EVIDENCE_TYPE_LABELS: Record<string, string> = {
  PHONE: 'Telefon apparati',
  LAPTOP_PC: 'Noutbuk / Kompyuter',
  SIM_CARD: 'SIM-karta',
  STORAGE_MEDIA: 'Xotira qurilmasi',
  CRYPTO_WALLET: 'Kripto-hamyon',
  BANK_CARD: 'Plastik karta',
  SCREENSHOT_VIDEO: 'Skrinshot / Video yozuv',
  DOCUMENT: 'Hujjat',
  CASH: 'Naqd pul',
  OTHER: 'Boshqa dalil',
};

export function formatDetectedCrimeFullArticle(
  item: DetectedCrime,
  script: 'lotin' | 'krill' = 'lotin',
): string {
  const adapt = (v?: string | null) => (v ? adaptToScript(v, script) : '');
  if (item.crime?.article || item.crime?.title) {
    const rawArticle = item.crime.article || item.crime.title || '';
    const partStr = item.crime_part
      ? item.crime_part.toLowerCase().includes('qism') ||
        item.crime_part.toLowerCase().includes('қисм')
        ? item.crime_part
        : `${item.crime_part}-qismi`
      : '';
    const bandStr = item.crime_band
      ? item.crime_band.toLowerCase().includes('band') ||
        item.crime_band.toLowerCase().includes('банд')
        ? item.crime_band
        : `${item.crime_band}-bandi`
      : '';
    const attemptPrefix = item.is_attempt_jk25 ? 'JK 25-modda, ' : '';
    const combined = [attemptPrefix + rawArticle, partStr, bandStr]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' ');
    return adapt(combined);
  }
  if (item.mjtk_article) {
    return adapt(item.mjtk_article);
  }
  return '';
}

export function buildDetectedCrimeTemplateContext(
  crimeEntity: DetectedCrime,
  officerUser: TemplateOfficerUser | null = null,
  script: 'lotin' | 'krill' = 'lotin',
  customData: Record<string, string> = {},
): Record<string, unknown> {
  const adapt = (val?: string | null) => (val ? adaptToScript(val, script) : '');

  const { officer, head } = buildOfficerAndHeadContext(officerUser, script, customData);
  const suspectParsed = parseSuspectTreeData(crimeEntity.suspect_tree, script);

  const damageNum = Number(crimeEntity.estimated_damage || 0);
  const damageFormatted = customData.stolenAmount?.trim() || formatAmountNumber(damageNum);
  const damageWords = numberToWordsUz(damageNum, script);

  const now = new Date();
  const currentDateFormatted = formatShortDateDots(now);
  const currentDateText = customData.dateText?.trim() || formatDateUzbek(now, script);

  const detectedAtText = crimeEntity.detected_at
    ? formatDateUzbek(crimeEntity.detected_at, script)
    : '';
  const detectedAtShort = formatShortDateDots(crimeEntity.detected_at);
  const committedAtText = crimeEntity.committed_at
    ? formatDateUzbek(crimeEntity.committed_at, script)
    : '';
  const committedAtShort = formatShortDateDots(crimeEntity.committed_at);
  const reportDateText = crimeEntity.report_date
    ? formatDateUzbek(crimeEntity.report_date, script)
    : '';
  const reportDateShort = formatShortDateDots(crimeEntity.report_date);

  const fullArticle = formatDetectedCrimeFullArticle(crimeEntity, script);
  const gravityCode = crimeEntity.crime_gravity || crimeEntity.crime?.gravity || '';
  const gravityLabel = adapt(GRAVITY_LABELS[gravityCode] || gravityCode);
  const qualificationLabel = adapt(
    QUALIFICATION_LABELS[crimeEntity.qualification_type] || crimeEntity.qualification_type || '',
  );
  const methodName = adapt(crimeEntity.crime_method?.name || '');
  const methodGroup = adapt(crimeEntity.crime_method?.group_name || '');
  const districtName = adapt(crimeEntity.district?.name || '');
  const cyberDistrictName = adapt(
    crimeEntity.cyber_district?.name || crimeEntity.district?.name || '',
  );
  const neighborhoodName = adapt(crimeEntity.neighborhood?.name || '');
  const statusName = adapt(
    crimeEntity.crime_status?.name || crimeEntity.application_status?.name || '',
  );

  // Suspects (Citizen relations)
  const formattedSuspects = Array.isArray(crimeEntity.suspects)
    ? crimeEntity.suspects.map((s, idx) => {
        const cit = s.citizen;
        const cFullName = adapt(formatUzbekName(cit?.full_name) || 'Noma’lum shaxs');
        const cBirth = cit?.birth_date || '';
        const cDist = adapt(cit?.district?.name || '');
        const cMahalla = adapt(cit?.neighborhood?.name || '');
        const cAddress = adapt(
          [cit?.district?.name, cit?.neighborhood?.name, cit?.address]
            .filter(Boolean)
            .filter((v, i, a) => a.indexOf(v) === i)
            .join(', '),
        );
        const roleLabel = adapt(ROLE_IN_CRIME_LABELS[s.role_in_crime] || s.role_in_crime || '');
        const detentionLabel = adapt(
          DETENTION_STATUS_LABELS[s.detention_status] || s.detention_status || '',
        );
        const summaryLine = [
          cAddress ? `${cAddress}da yashovchi` : '',
          cBirth ? `${formatShortDateDots(cBirth)} y.t.` : '',
          cFullName,
        ]
          .filter(Boolean)
          .join(' ');

        return {
          index: String(idx + 1),
          full_name: cFullName,
          birth_date: cBirth,
          birth_date_short: formatShortDateDots(cBirth),
          passport: cit?.passport || '',
          pinfl: cit?.pinfl || '',
          phone_number: cit?.phone_number || '',
          district_name: cDist,
          neighborhood_name: cMahalla,
          address: cAddress,
          role_in_crime: roleLabel,
          detention_status: detentionLabel,
          is_repeat_offender: adapt(s.is_repeat_offender ? 'Muqaddam sudlangan' : 'Sudlanmagan'),
          notes: adapt(s.notes || ''),
          summary_line: adapt(summaryLine),
        };
      })
    : [];

  const suspectsSummaryText = formattedSuspects
    .map((s) => s.summary_line || s.full_name)
    .filter(Boolean)
    .join('; ');

  const primarySuspect = formattedSuspects[0] || {
    full_name: '',
    birth_date: '',
    passport: '',
    pinfl: '',
    phone_number: '',
    address: '',
    role_in_crime: '',
    detention_status: '',
  };

  // Evidences
  const formattedEvidences = Array.isArray(crimeEntity.evidences)
    ? crimeEntity.evidences.map((ev, idx) => ({
        index: String(idx + 1),
        evidence_type: adapt(EVIDENCE_TYPE_LABELS[ev.evidence_type] || ev.evidence_type || ''),
        title: adapt(ev.title || ''),
        identifier_value: ev.identifier_value || '',
        seized_at: ev.seized_at ? formatDateUzbek(ev.seized_at, script) : '',
        seized_at_short: formatShortDateDots(ev.seized_at),
        seized_from_name: adapt(formatUzbekName(ev.seized_from_citizen?.full_name || '')),
        notes: adapt(ev.notes || ''),
      }))
    : [];

  // Measures
  const formattedMeasures = Array.isArray(crimeEntity.measures)
    ? crimeEntity.measures.map((m, idx) => ({
        index: String(idx + 1),
        measure_type: adapt(m.measure_type || ''),
        title: adapt(m.title || ''),
        date: m.date ? formatShortDateDots(m.date) : '',
        reference_number: m.reference_number || '',
        notes: adapt(m.notes || ''),
      }))
    : [];

  const investigatorName = adapt(
    crimeEntity.investigator?.full_name || String(officer.full_name || ''),
  );
  const investigatorPosition = adapt(
    [crimeEntity.investigator?.position, crimeEntity.investigator?.rank]
      .filter(Boolean)
      .join(' ') || String(officer.position || ''),
  );
  const organName = adapt(
    crimeEntity.investigating_organ?.name || crimeEntity.investigating_organ?.short_name || '',
  );

  // Note column helper (masalan: "Usuli: Online savdo  Gumondor: ...")
  const noteParts: string[] = [];
  if (methodName) {
    noteParts.push(`${adapt('Usuli')}: ${methodName}`);
  }
  if (suspectsSummaryText) {
    noteParts.push(`${adapt('Gumondor')}: ${suspectsSummaryText}`);
  } else if (crimeEntity.officer_notes) {
    noteParts.push(adapt(crimeEntity.officer_notes));
  }
  const noteColumnText = noteParts.join('  ');

  const adaptedCustomInputs: Record<string, string> = {};
  for (const [k, v] of Object.entries(customData)) {
    if (typeof v === 'string') {
      adaptedCustomInputs[k] = adapt(v);
    }
  }

  return {
    // 0. Universal Record Block (UNIVERSAL_SINGLE shablonlar bilan moslik)
    record: {
      entity_type: 'detected_crime',
      id: crimeEntity.id || '',
      number:
        crimeEntity.case_number ||
        crimeEntity.kusp_number ||
        crimeEntity.external_stat_id ||
        'AJ-YANGI',
      date: detectedAtText,
      date_short: detectedAtShort,
      title: adapt(crimeEntity.title || ''),
      person_name: primarySuspect.full_name || adapt('Noma’lum shaxs'),
      person_phone: primarySuspect.phone_number || '',
      person_address: primarySuspect.address || '',
      district_name: districtName,
      neighborhood_name: neighborhoodName,
      crime_article: fullArticle,
      crime_title: adapt(crimeEntity.crime?.title || crimeEntity.title || ''),
      crime_method: methodName,
      description: adapt(crimeEntity.description || ''),
      notes: adapt(crimeEntity.officer_notes || noteColumnText),
      status: statusName,
      damage_amount: damageFormatted,
      damage_amount_words: damageWords,
      investigator_name: investigatorName,
      source_name: adapt(crimeEntity.detection_source?.name || ''),
      department_service: adapt(crimeEntity.department_service?.name || ''),
      decision_type: adapt(crimeEntity.decision_type?.name || ''),
      decision_number: crimeEntity.decision_number || '',
    },

    // 1. DetectedCrime model
    detected_crime: {
      id: crimeEntity.id || '',
      case_number: crimeEntity.case_number || '',
      external_stat_id: crimeEntity.external_stat_id || '',
      account_type: adapt(crimeEntity.account_type || ''),
      title: adapt(crimeEntity.title || ''),
      description: adapt(crimeEntity.description || ''),
      fabula: adapt(crimeEntity.description || ''),
      report_number: crimeEntity.report_number || '',
      report_date: reportDateText,
      report_date_short: reportDateShort,
      kusp_number: crimeEntity.kusp_number || '',
      detected_at: detectedAtText,
      detected_at_short: detectedAtShort,
      committed_at: committedAtText,
      committed_at_short: committedAtShort,
      committed_time_note: adapt(crimeEntity.committed_time_note || ''),
      registered_at: formatShortDateDots(crimeEntity.registered_at),
      qualification_type: qualificationLabel,
      mjtk_article: adapt(crimeEntity.mjtk_article || ''),
      platform: adapt(crimeEntity.platform || ''),
      channel_or_source_url: crimeEntity.channel_or_source_url || '',
      estimated_damage: damageFormatted,
      estimated_damage_words: damageWords,
      officer_notes: adapt(crimeEntity.officer_notes || ''),
      note_column: noteColumnText,
      status: statusName,
      is_solved: adapt(
        crimeEntity.is_solved === true
          ? 'Fosh etilgan'
          : crimeEntity.is_solved === false
            ? 'Fosh etilmagan'
            : 'Aniqlanmoqda',
      ),
      investigation_result: adapt(crimeEntity.investigation_result || ''),
      card_approval_status: adapt(crimeEntity.card_approval_status || ''),
      sector: crimeEntity.sector ? String(crimeEntity.sector) : '',
      decision_type: adapt(crimeEntity.decision_type?.name || ''),
      decision_number: crimeEntity.decision_number || '',
      decision_date: crimeEntity.decision_date
        ? formatDateUzbek(crimeEntity.decision_date, script)
        : '',
      deadline_at: crimeEntity.deadline_at ? formatDateUzbek(crimeEntity.deadline_at, script) : '',
      suspects_summary: suspectsSummaryText,
      suspects_count: String(formattedSuspects.length),
      evidences_count: String(formattedEvidences.length),
    },

    // 2. Crime & Method
    crime: {
      id: crimeEntity.crime?.id || '',
      article: adapt(crimeEntity.crime?.article || crimeEntity.mjtk_article || ''),
      part: adapt(crimeEntity.crime_part || ''),
      band: adapt(crimeEntity.crime_band || ''),
      full_article: fullArticle,
      title: adapt(crimeEntity.crime?.title || crimeEntity.title || ''),
      category: adapt(crimeEntity.crime_category_label || crimeEntity.crime?.category || ''),
      gravity: gravityLabel,
      method: methodName,
      method_group: methodGroup,
    },

    // 3. District & Neighborhood
    district: {
      id: crimeEntity.district?.id || '',
      name: districtName,
    },
    cyber_district: {
      id: crimeEntity.cyber_district?.id || '',
      name: cyberDistrictName,
    },
    neighborhood: {
      id: crimeEntity.neighborhood?.id || '',
      name: neighborhoodName,
      sector: crimeEntity.neighborhood?.sector ? String(crimeEntity.neighborhood.sector) : '',
    },

    // 4. Detection source, Service, Organ & Investigator
    detection_source: {
      name: adapt(crimeEntity.detection_source?.name || ''),
    },
    department_service: {
      name: adapt(crimeEntity.department_service?.name || ''),
    },
    investigating_organ: {
      name: organName,
      short_name: adapt(crimeEntity.investigating_organ?.short_name || organName),
    },
    investigator: {
      full_name: investigatorName,
      position: adapt(crimeEntity.investigator?.position || ''),
      rank: adapt(crimeEntity.investigator?.rank || ''),
      position_and_rank: investigatorPosition,
      phone_number: crimeEntity.investigator?.phone_number || '',
    },

    // 5. Suspects, Evidences, Measures & Suspect Tree
    primary_suspect: primarySuspect,
    suspects: formattedSuspects,
    suspects_summary: suspectsSummaryText,
    evidences: formattedEvidences,
    measures: formattedMeasures,
    suspect: {
      ...suspectParsed.suspect,
      citizens_summary: suspectsSummaryText,
    },
    suspect_list: suspectParsed.suspect_list,
    suspect_tree: suspectParsed.suspect_tree,
    suspect_details: suspectParsed.suspect_details || suspectsSummaryText,

    // 6. Officer & Head & System
    officer,
    head,
    total_amount: damageFormatted,
    total_amount_words: damageWords,
    total_stolen_amount: damageFormatted,
    total_stolen_amount_words: damageWords,
    total_amount_number: damageNum,
    current_date: currentDateFormatted,
    current_date_text: currentDateText,
    current_year: String(now.getFullYear()),
    custom_input: adaptedCustomInputs,
    ...adaptedCustomInputs,
  };
}
