import {
  APPEAL_TYPE_LABELS,
  AppealType,
  APPLICANT_TYPE_LABELS,
  ApplicantType,
  ApplicationRepeatType,
  REPEAT_TYPE_LABELS,
  SUBMISSION_FORM_LABELS,
  SubmissionForm,
} from '../../../../common/enums/appeal-classification.enum';
import { formatTitleCase, formatUzbekName } from '../../../../common/utils/name-formatter.util';
import { splitFullNameParts } from '../../../../common/utils/normalization.util';
import { Application } from '../../application.entity';
import { Transfer } from '../../transfers/transfer.entity';
import {
  adaptToScript,
  formatAmountNumber,
  formatDateUzbek,
  numberToWordsUz,
} from '../utils/transliterate.util';

export interface TemplateOfficerUser {
  id?: string;
  sub?: string;
  first_name?: string | null;
  last_name?: string | null;
  phone_number?: string | null;
  username?: string | null;
  auth?: {
    username?: string | null;
    role?: string | null;
  } | null;
}

export interface RawSuspectItem {
  id?: string;
  field_key?: string;
  key?: string;
  field_label?: string;
  label?: string;
  value?: string;
  note?: string;
  description?: string;
  children?: RawSuspectItem[];
}

export interface ParsedSuspectTreeContext {
  suspect: Record<string, unknown>;
  suspect_list: Array<Record<string, unknown>>;
  suspect_tree: Array<Record<string, unknown>>;
  suspect_details: string;
  suspect_summary: string;
}

export interface TemplateDataContext {
  record: Record<string, unknown>;
  citizen: Record<string, unknown>;
  application: Record<string, unknown>;
  crime: Record<string, unknown>;
  district: Record<string, unknown>;
  victim_card: Record<string, unknown>;
  fraud_card: Record<string, unknown>;
  suspect: Record<string, unknown>;
  suspect_list?: Array<Record<string, unknown>>;
  suspect_tree: Array<Record<string, unknown>>;
  transfer: Record<string, unknown>;
  transfers: Array<Record<string, unknown>>;
  damages: Array<Record<string, unknown>>;
  custom: Record<string, unknown>;
  custom_fields: Record<string, unknown>;
  officer: Record<string, unknown>;
  head: Record<string, unknown>;
  total_stolen_amount: string;
  total_stolen_amount_words: string;
  total_amount: string;
  total_amount_words: string;
  total_amount_number: number;
  current_date: string;
  current_date_text: string;
  current_year: string;
  [key: string]: unknown;
}

export function maskCardNumber(num?: string | null): string {
  if (!num) return '';
  const clean = num.replace(/\D/g, '');
  if (clean.length === 16) {
    return `${clean.slice(0, 4)} **** **** ${clean.slice(12)}`;
  }
  return num;
}

export function formatCardSpaced(num?: string | null): string {
  if (!num) return '';
  const clean = num.replace(/\D/g, '');
  if (clean.length === 16) {
    return `${clean.slice(0, 4)} ${clean.slice(4, 8)} ${clean.slice(8, 12)} ${clean.slice(12)}`;
  }
  return num;
}

export function formatShortDateDots(dateInput?: Date | string | null): string {
  if (!dateInput) return '';
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return String(dateInput);
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
}

export function parseSuspectTreeData(
  rawSuspectInput: unknown,
  script: 'lotin' | 'krill',
): ParsedSuspectTreeContext {
  const adapt = (val?: string | null) => (val ? adaptToScript(val, script) : '');
  const rawSuspectData: RawSuspectItem[] = Array.isArray(rawSuspectInput)
    ? (rawSuspectInput as RawSuspectItem[])
    : [];

  const suspectKeyValues: Record<string, string> = {};
  const suspectList: Array<Record<string, unknown>> = [];
  const suspectDetailsLines: string[] = [];
  const branchPaths: string[] = [];
  const leafValues: string[] = [];
  const detectedUsernames: string[] = [];
  const detectedPhones: string[] = [];
  const detectedCards: string[] = [];

  const cleanCardRegex = /\b(?:8600|9860|5614|6262|4\d{3}|5\d{3})[\d\s-]{12,18}\b/;
  const phoneRegex = /(?:\+?998[\s-]?)?[0-9]{2}[\s-]?[0-9]{3}[\s-]?[0-9]{2}[\s-]?[0-9]{2}/;

  for (let i = 0; i < rawSuspectData.length; i++) {
    const item = rawSuspectData[i];
    if (!item) continue;

    if (item.field_key !== undefined || (item.value !== undefined && !item.children)) {
      const key = (item.field_key || item.key || `field_${i + 1}`).trim();
      const val = (item.value || '').trim();
      const note = (item.note || item.description || '').trim();
      const label = (item.field_label || item.label || key).trim();

      if (val) {
        const isHandle = val.startsWith('@') || /^https?:\/\//i.test(val);
        suspectKeyValues[key] = isHandle ? val : adapt(val);
        if (note) {
          suspectKeyValues[`${key}_note`] = adapt(note);
        }

        if (cleanCardRegex.test(val)) detectedCards.push(val);
        if (phoneRegex.test(val)) detectedPhones.push(val);
        if (val.startsWith('@') || /user|nik|tg/i.test(key)) detectedUsernames.push(val);
        leafValues.push(val);

        const adaptedLabel = adapt(label);
        const adaptedVal = isHandle ? val : adapt(val);
        const adaptedNote = note ? adapt(note) : '';
        const line = `${adaptedLabel}: ${adaptedVal}${adaptedNote ? ` (${adaptedNote})` : ''}`;
        suspectDetailsLines.push(line);

        suspectList.push({
          index: String(suspectList.length + 1),
          key,
          label: adaptedLabel,
          value: adaptedVal,
          note: adaptedNote,
          text: line,
          path: line,
        });
      }
    } else {
      const walk = (nodes: RawSuspectItem[], currentPath: string[] = []) => {
        for (const node of nodes) {
          if (!node) continue;
          const text = (node.label || node.value || '').trim();
          if (!text) continue;
          const adaptedNodeText =
            text.startsWith('@') || /^https?:\/\//i.test(text) ? text : adapt(text);
          const newPath = [...currentPath, adaptedNodeText];
          if (cleanCardRegex.test(text)) detectedCards.push(text);
          if (phoneRegex.test(text)) detectedPhones.push(text);
          if (text.startsWith('@')) detectedUsernames.push(text);
          if (node.children && Array.isArray(node.children) && node.children.length > 0) {
            walk(node.children, newPath);
          } else {
            branchPaths.push(newPath.join(' ➔ '));
            leafValues.push(adaptedNodeText);
          }
        }
      };
      walk([item]);
    }
  }

  const allDetails = [...suspectDetailsLines, ...branchPaths];
  const suspectDetailsStr = allDetails.join('; ');
  const suspectUsernamesStr = Array.from(new Set(detectedUsernames)).join(', ');
  const suspectPhonesStr = Array.from(new Set(detectedPhones)).join(', ');
  const suspectCardsStr = Array.from(new Set(detectedCards)).join(', ');
  const suspectSummaryStr = Array.from(new Set(leafValues)).join(', ');

  const formattedSuspectTree = branchPaths.map((p, idx) => {
    const parts = p.split(' ➔ ');
    return {
      index: String(idx + 1),
      path: p,
      text: p,
      root: parts[0] || '',
      leaf: parts[parts.length - 1] || '',
    };
  });

  const finalSuspectList = suspectList.length > 0 ? suspectList : formattedSuspectTree;

  return {
    suspect: {
      details: suspectDetailsStr,
      summary: suspectDetailsStr,
      usernames: suspectUsernamesStr,
      phones: suspectPhonesStr,
      cards: suspectCardsStr,
      raw_summary: suspectSummaryStr,
      count: finalSuspectList.length,
      ...suspectKeyValues,
    },
    suspect_list: finalSuspectList,
    suspect_tree: finalSuspectList,
    suspect_details: suspectDetailsStr,
    suspect_summary: suspectSummaryStr,
  };
}

export function computeApplicationTotalLossAmount(
  application: Application,
  transfers: Transfer[] = [],
): number {
  let totalStolenAmountNumber = 0;
  const seenTemplateTransferIds = new Set<string>();
  const primaryTransfer: Transfer | null =
    application.transfer || (transfers.length > 0 ? transfers[0] : null);

  const addStolenTransfer = (t?: Transfer | null) => {
    if (!t || t.is_transit) return;
    if (t.id) {
      if (seenTemplateTransferIds.has(t.id)) return;
      seenTemplateTransferIds.add(t.id);
    }
    if (!t.currency || t.currency.toUpperCase() === 'UZS') {
      totalStolenAmountNumber += Number(t.amount) || 0;
    }
  };

  addStolenTransfer(application.transfer);
  for (const t of transfers) {
    addStolenTransfer(t);
  }
  if (Array.isArray(application.custom_fields)) {
    for (const cf of application.custom_fields) {
      addStolenTransfer(cf.transfer);
    }
  }
  if (Array.isArray(application.damages)) {
    for (const d of application.damages) {
      if (!d.currency || d.currency.toUpperCase() === 'UZS') {
        totalStolenAmountNumber += Number(d.amount) || 0;
      }
    }
  }
  if (totalStolenAmountNumber === 0 && primaryTransfer?.amount && !primaryTransfer.is_transit) {
    totalStolenAmountNumber = Number(primaryTransfer.amount) || 0;
  }

  return totalStolenAmountNumber;
}

export function buildOfficerAndHeadContext(
  officerUser: TemplateOfficerUser | null | undefined,
  script: 'lotin' | 'krill',
  customData: Record<string, string> = {},
) {
  const adapt = (val?: string | null) => (val ? adaptToScript(val, script) : '');
  const officerFirstName = officerUser?.first_name || '';
  const officerLastName = officerUser?.last_name || '';
  const rawOfficerName =
    customData.officerName ||
    [officerLastName, officerFirstName].filter(Boolean).join(' ') ||
    officerUser?.username ||
    'Tergovchi';
  const rawOfficerPosition =
    customData.officerPosition || 'Qashqadaryo viloyati IIB TXTB TB KTV katta tergovchisi';

  const defaultHeadTitleLotin = 'Qashqadaryo viloyati IIB boshlig‘i polkovnik A.S.Ismoilovga';
  const defaultHeadTitleKrill = 'Қашқадарё вилояти ИИБ бошлиғи полковник А.С.Исмоиловга';
  const headTitle = customData.headTitle
    ? adapt(customData.headTitle)
    : script === 'krill'
      ? defaultHeadTitleKrill
      : defaultHeadTitleLotin;

  return {
    officer: {
      id: officerUser?.id || '',
      first_name: adapt(officerFirstName),
      last_name: adapt(officerLastName),
      phone_number: officerUser?.phone_number || '',
      position: adapt(rawOfficerPosition),
      username: officerUser?.auth?.username || officerUser?.username || '',
      role: officerUser?.auth?.role || '',
      full_name: adapt(rawOfficerName),
      phone: officerUser?.phone_number || '',
    },
    head: {
      title: headTitle,
      position_and_name: headTitle,
    },
  };
}

export function buildTemplateContext(
  application: Application,
  transfers: Transfer[] = [],
  officerUser: TemplateOfficerUser | null = null,
  script: 'lotin' | 'krill' = 'lotin',
  customData: Record<string, string> = {},
): TemplateDataContext {
  const citizen = application.citizen;
  const crime = application.crime;
  const district = application.district;
  const appStatus = application.application_status;

  const adapt = (val?: string | null) => (val ? adaptToScript(val, script) : '');

  // 1. Citizen data
  const cFullNameRaw =
    customData.citizenFullName?.trim() || formatUzbekName(citizen?.full_name) || '';
  const cParts = splitFullNameParts(cFullNameRaw);
  const cFirst = cParts.first_name;
  const cLast = cParts.last_name;
  const cMiddle = cParts.middle_name;
  const cFullName = cFullNameRaw || (citizen?.passport ? `Fuqaro (${citizen.passport})` : 'Fuqaro');
  const cShortName =
    customData.citizenShortName?.trim() ||
    (cLast ? `${cFirst ? cFirst[0] + '.' : ''}${cLast}` : cFullName);

  const citizenDistrictName = citizen?.district?.name || district?.name || '';
  const citizenNeighborhoodName = citizen?.neighborhood?.name || '';
  const citizenFullAddress =
    customData.citizenAddress?.trim() ||
    (citizen?.address
      ? [citizenDistrictName, citizenNeighborhoodName, citizen.address]
          .filter(Boolean)
          .filter((part, idx, arr) => arr.indexOf(part) === idx)
          .join(', ')
      : [citizenDistrictName, citizenNeighborhoodName].filter(Boolean).join(', '));

  const citizenBirthDateRaw = citizen?.birth_date || '';
  const citizenBirthDateText =
    customData.citizenBirthDate?.trim() ||
    (citizenBirthDateRaw ? formatDateUzbek(citizenBirthDateRaw, script) : '');

  // Occupation & Workplace (from real DB relations first, then customData/fallback)
  const dbOccupationName = citizen?.occupation?.name || '';
  const dbOccupationCategoryName = citizen?.occupation_category?.name || '';
  const dbWorkplaceName = application.workplace?.name || citizen?.workplace?.name || '';
  const dbWorkPosition = application.work_position || citizen?.work_position || '';
  const combinedWorkplace = [dbWorkplaceName, dbWorkPosition || dbOccupationName]
    .filter(Boolean)
    .join(', ');
  const resolvedWorkplace = customData.workplace?.trim() || combinedWorkplace || 'Vaqtincha ishsiz';
  const resolvedOccupation =
    customData.occupation?.trim() || dbOccupationName || dbWorkPosition || 'Vaqtincha ishsiz';

  // 2. Cards & Transfers
  const primaryTransfer: Transfer | null =
    application.transfer || (transfers.length > 0 ? transfers[0] : null);
  const victimCard = application.card || primaryTransfer?.sender_card || null;
  const fraudCard = primaryTransfer?.receiver_card || null;

  const totalStolenAmountNumber = computeApplicationTotalLossAmount(application, transfers);
  const formattedTotalStolen =
    customData.stolenAmount?.trim() || formatAmountNumber(totalStolenAmountNumber);
  const totalStolenWords = numberToWordsUz(totalStolenAmountNumber, script);

  // 3. Officer & Head
  const { officer, head } = buildOfficerAndHeadContext(officerUser, script, customData);

  // 4. Dates
  const now = new Date();
  const currentDateFormatted = formatShortDateDots(now);
  const currentDateText = customData.dateText?.trim() || formatDateUzbek(now, script);
  const appDateText = formatDateUzbek(application.date || application.created_at, script);
  const appDateShort = formatShortDateDots(application.date || application.created_at);

  // 5. Transfers loop
  const formattedTransfers = transfers.map((t, idx) => ({
    index: String(idx + 1),
    id: t.id || '',
    transaction_id: t.transaction_id || '',
    amount: formatAmountNumber(t.amount),
    amount_words: numberToWordsUz(t.amount, script),
    currency: t.currency || 'UZS',
    transfer_date: t.transfer_date || '',
    transfer_time: t.transfer_time || '',
    status: adapt(t.status || ''),
    is_transit: Boolean(t.is_transit),
    from_card: formatCardSpaced(t.sender_card?.card_number || victimCard?.card_number),
    to_card: formatCardSpaced(t.receiver_card?.card_number),
    sender_card: {
      card_number: formatCardSpaced(t.sender_card?.card_number),
      masked_number: maskCardNumber(t.sender_card?.card_number),
      full_name: adapt(formatUzbekName(t.sender_card?.full_name || '')),
      bank: {
        name: adapt(t.sender_card?.bank?.name || ''),
        code: t.sender_card?.bank?.code || '',
        mfo: t.sender_card?.bank?.mfo || '',
      },
    },
    receiver_card: {
      card_number: formatCardSpaced(t.receiver_card?.card_number),
      masked_number: maskCardNumber(t.receiver_card?.card_number),
      full_name: adapt(formatUzbekName(t.receiver_card?.full_name || '')),
      bank: {
        name: adapt(t.receiver_card?.bank?.name || ''),
        code: t.receiver_card?.bank?.code || '',
        mfo: t.receiver_card?.bank?.mfo || '',
      },
    },
    payment_provider: {
      name: adapt(t.payment_provider?.name || ''),
      code: t.payment_provider?.code || '',
    },
    provider_name: adapt(t.payment_provider?.name || ''),
  }));

  // 5b. Non-card damages loop
  const formattedDamages = Array.isArray(application.damages)
    ? application.damages.map((d, idx) => ({
        index: String(idx + 1),
        damage_type: adapt(String(d.damage_type || '')),
        amount: formatAmountNumber(d.amount),
        amount_words: numberToWordsUz(d.amount, script),
        currency: d.currency || 'UZS',
        organization_name: adapt(
          (d as unknown as { organization_name?: string }).organization_name || '',
        ),
        description: adapt((d as unknown as { description?: string }).description || ''),
      }))
    : [];

  // 6. Suspect tree
  const suspectParsed = parseSuspectTreeData(application.suspect_tree, script);

  // 7. Dynamic custom fields
  const customFieldsContext: Record<string, unknown> = {};
  if (application.custom_fields && Array.isArray(application.custom_fields)) {
    for (const cf of application.custom_fields) {
      if (!cf.key) continue;
      if (cf.citizen) {
        const cfFull = formatUzbekName(cf.citizen.full_name);
        const cfParts = splitFullNameParts(cfFull);
        customFieldsContext[cf.key] = {
          full_name: adapt(cfFull),
          first_name: adapt(cfParts.first_name),
          last_name: adapt(cfParts.last_name),
          middle_name: adapt(cfParts.middle_name),
          phone_number: cf.citizen.phone_number || '',
          passport: cf.citizen.passport || '',
          pinfl: cf.citizen.pinfl || '',
          birth_date: cf.citizen.birth_date || '',
          gender: adapt(cf.citizen.gender === 'female' ? 'Ayol' : 'Erkak'),
          address: adapt(cf.citizen.address || ''),
        };
      } else if (cf.card) {
        customFieldsContext[cf.key] = {
          card_number: formatCardSpaced(cf.card.card_number),
          masked_number: cf.card.masked_number || maskCardNumber(cf.card.card_number),
          expire_date: cf.card.expire_date || '',
          full_name: adapt(cf.card.full_name || ''),
          bank: {
            name: adapt(cf.card.bank?.name || ''),
            code: cf.card.bank?.code || '',
            mfo: cf.card.bank?.mfo || '',
          },
        };
      } else if (cf.crime) {
        customFieldsContext[cf.key] = {
          article: adapt(cf.crime.article || ''),
          title: adapt(cf.crime.title || ''),
          description: adapt(cf.crime.description || ''),
        };
      } else if (cf.district) {
        customFieldsContext[cf.key] = {
          name: adapt(cf.district.name || ''),
        };
      } else {
        customFieldsContext[cf.key] = typeof cf.value === 'string' ? adapt(cf.value) : cf.value;
      }
    }
  }

  // 8. Primary Transfer
  const primaryTransferContext = primaryTransfer
    ? {
        id: primaryTransfer.id || '',
        transaction_id: primaryTransfer.transaction_id || '',
        amount: formatAmountNumber(primaryTransfer.amount),
        amount_words: numberToWordsUz(primaryTransfer.amount, script),
        currency: primaryTransfer.currency || 'UZS',
        transfer_date: primaryTransfer.transfer_date || '',
        transfer_time: primaryTransfer.transfer_time || '',
        status: adapt(primaryTransfer.status || ''),
        payment_provider: {
          name: adapt(primaryTransfer.payment_provider?.name || ''),
          code: primaryTransfer.payment_provider?.code || '',
        },
        sender_card: {
          card_number: formatCardSpaced(
            primaryTransfer.sender_card?.card_number || victimCard?.card_number,
          ),
          masked_number: maskCardNumber(
            primaryTransfer.sender_card?.card_number || victimCard?.card_number,
          ),
          full_name: adapt(primaryTransfer.sender_card?.full_name || victimCard?.full_name || ''),
        },
        receiver_card: {
          card_number: formatCardSpaced(primaryTransfer.receiver_card?.card_number),
          masked_number: maskCardNumber(primaryTransfer.receiver_card?.card_number),
          full_name: adapt(primaryTransfer.receiver_card?.full_name || ''),
        },
      }
    : {
        id: '',
        transaction_id: '',
        amount: '0',
        amount_words: '',
        currency: 'UZS',
        transfer_date: '',
        transfer_time: '',
        status: '',
        payment_provider: { name: '', code: '' },
        sender_card: { card_number: '', masked_number: '', full_name: '' },
        receiver_card: { card_number: '', masked_number: '', full_name: '' },
      };

  const crimeArticle = adapt(formatTitleCase(crime?.article || crime?.title || 'Firibgarlik'));
  const crimeTitle = adapt(formatTitleCase(crime?.title || crime?.article || 'Firibgarlik'));
  const crimeMethodName = adapt(application.crime_method?.name || '');
  const statusName = adapt(appStatus?.name || application.status || '');
  const districtNameAdapted = adapt(
    customData.districtName?.trim() || district?.name || citizenDistrictName || '',
  );

  // User editable customData values adapted cleanly
  const adaptedCustomInputs: Record<string, string> = {};
  for (const [k, v] of Object.entries(customData)) {
    if (typeof v === 'string') {
      adaptedCustomInputs[k] = adapt(v);
    }
  }

  const isOwnCard =
    !victimCard?.full_name ||
    !cFullNameRaw ||
    victimCard.full_name.trim().toLowerCase() === cFullNameRaw.trim().toLowerCase();
  const cardOwnerRelation = adapt(
    customData.cardOwnerRelation?.trim() ||
      (isOwnCard
        ? 'o‘zimga tegishli bo‘lgan'
        : victimCard?.full_name
          ? `${formatUzbekName(victimCard.full_name)}ga tegishli bo‘lgan`
          : 'o‘zimga tegishli bo‘lgan'),
  );

  const context: TemplateDataContext = {
    // 0. Universal Record Block (UNIVERSAL_SINGLE shablonlar uchun umumiy model)
    record: {
      entity_type: 'application',
      id: application.id || '',
      number: application.application_number || 'YANGI',
      date: appDateText,
      date_short: appDateShort,
      title: adapt(`${application.application_number || 'YANGI'} — ${cFullName} (${crimeTitle})`),
      person_name: adapt(cFullName),
      person_phone: citizen?.phone_number || '',
      person_address: adapt(citizenFullAddress),
      district_name: districtNameAdapted,
      neighborhood_name: adapt(citizenNeighborhoodName),
      crime_article: crimeArticle,
      crime_title: crimeTitle,
      crime_method: crimeMethodName,
      description: adapt(application.description || ''),
      notes: adapt(application.officer_notes || ''),
      status: statusName,
      damage_amount: formattedTotalStolen,
      damage_amount_words: totalStolenWords,
      investigator_name: String(officer.full_name || ''),
      source_name: adapt(application.source?.name || ''),
      department_service: adapt(application.department_service?.name || ''),
      decision_type: adapt(application.decision_type?.name || ''),
      decision_number: application.decision_number || '',
    },

    // 1. Citizen
    citizen: {
      id: citizen?.id || '',
      first_name: adapt(cFirst),
      last_name: adapt(cLast),
      middle_name: adapt(cMiddle),
      phone_number: customData.citizenPhone?.trim() || citizen?.phone_number || '',
      passport: citizen?.passport || '',
      pinfl: citizen?.pinfl || '',
      birth_date: citizenBirthDateRaw,
      birth_date_text: adapt(citizenBirthDateText),
      gender: adapt(citizen?.gender === 'female' ? 'Ayol' : 'Erkak'),
      address: adapt(citizenFullAddress),
      district: {
        id: citizen?.district?.id || '',
        name: adapt(citizenDistrictName),
      },
      neighborhood: {
        id: citizen?.neighborhood?.id || '',
        name: adapt(citizenNeighborhoodName),
        tracking_id: citizen?.neighborhood?.tracking_id || '',
      },
      mahalla: {
        id: citizen?.neighborhood?.id || '',
        name: adapt(citizenNeighborhoodName),
        tracking_id: citizen?.neighborhood?.tracking_id || '',
      },
      full_name: adapt(cFullName),
      short_name: adapt(cShortName),
      phone: customData.citizenPhone?.trim() || citizen?.phone_number || '',
      occupation: adapt(resolvedOccupation),
      occupation_category: adapt(dbOccupationCategoryName),
      work_position: adapt(dbWorkPosition),
      workplace: adapt(resolvedWorkplace),
      marital_status: adapt(customData.maritalStatus || 'Oilaliman'),
      education: adapt(customData.education || 'Oliy'),
      criminal_record: adapt(customData.criminalRecord || 'Sudlanmaganman'),
    },

    // 2. Application
    application: {
      id: application.id || '',
      application_number: application.application_number || 'YANGI',
      date: appDateText,
      date_short: appDateShort,
      description: adapt(application.description || ''),
      officer_notes: adapt(application.officer_notes || ''),
      status: statusName,
      status_id: application.status_id || '',
      application_status: {
        name: statusName,
        code: appStatus?.code || '',
        description: adapt(appStatus?.description || ''),
        color: appStatus?.color || '',
      },
      created_at: formatDateUzbek(application.created_at, script),
      updated_at: formatDateUzbek(application.updated_at, script),
      deadline_at: application.deadline_at ? formatDateUzbek(application.deadline_at, script) : '',
      deadline_short: formatShortDateDots(application.deadline_at),
      appeal_type: adapt(
        APPEAL_TYPE_LABELS[application.appeal_type || AppealType.APPEAL] || 'Ariza',
      ),
      submission_form: adapt(
        SUBMISSION_FORM_LABELS[application.submission_form || SubmissionForm.WRITTEN] || 'Yozma',
      ),
      applicant_type: adapt(
        APPLICANT_TYPE_LABELS[application.applicant_type || ApplicantType.INDIVIDUAL] ||
          'Yakka tartibdagi',
      ),
      repeat_type: adapt(
        REPEAT_TYPE_LABELS[application.repeat_type || ApplicationRepeatType.PRIMARY] || 'Birlamchi',
      ),
      repeat_sequence: String(application.repeat_sequence || 1),
      repeat_reason: adapt(application.repeat_reason || ''),
      parent_number: application.parent_application?.application_number || '',
      root_number: application.root_application?.application_number || '',
      awareness_status: adapt(application.awareness_status?.name || ''),
      awareness_note: adapt(application.awareness_note || ''),
      source: adapt(application.source?.name || ''),
      department_service: adapt(application.department_service?.name || ''),
      decision_type: adapt(application.decision_type?.name || ''),
      decision_number: application.decision_number || '',
      decision_date: application.decision_date
        ? formatDateUzbek(application.decision_date, script)
        : '',
      rejection_reason: adapt(application.rejection_reason?.name || ''),
      workplace: adapt(dbWorkplaceName),
      work_position: adapt(dbWorkPosition),
      suspect_details: suspectParsed.suspect_details,
      suspect_tree_summary: suspectParsed.suspect_summary,
    },

    // 3. Crime
    crime: {
      id: crime?.id || '',
      article: crimeArticle,
      full_article: crimeArticle,
      title: crimeTitle,
      category: adapt(crime?.category || ''),
      gravity: adapt(crime?.gravity || ''),
      description: adapt(crime?.description || crime?.title || ''),
      method: crimeMethodName,
      method_group: adapt(application.crime_method?.group_name || ''),
    },

    // 4. District
    district: {
      id: district?.id || citizen?.district?.id || '',
      name: districtNameAdapted,
    },

    // 5. Victim Card
    victim_card: {
      id: victimCard?.id || '',
      card_number: formatCardSpaced(customData.cardNumber || victimCard?.card_number),
      masked_number: maskCardNumber(customData.cardNumber || victimCard?.card_number),
      expire_date: victimCard?.expire_date || '',
      full_name: adapt(
        customData.cardHolder || formatUzbekName(victimCard?.full_name) || cFullName,
      ),
      owner_relation: cardOwnerRelation,
      bank: {
        id: victimCard?.bank?.id || '',
        name: adapt(customData.cardBank || victimCard?.bank?.name || ''),
        code: victimCard?.bank?.code || '',
        mfo: victimCard?.bank?.mfo || '',
      },
      number: formatCardSpaced(customData.cardNumber || victimCard?.card_number),
      holder: adapt(customData.cardHolder || formatUzbekName(victimCard?.full_name) || cFullName),
    },

    // 6. Fraud Card
    fraud_card: {
      id: fraudCard?.id || '',
      card_number: formatCardSpaced(customData.fraudCardNumber || fraudCard?.card_number),
      masked_number: maskCardNumber(customData.fraudCardNumber || fraudCard?.card_number),
      expire_date: fraudCard?.expire_date || '',
      full_name: adapt(customData.fraudCardHolder || formatUzbekName(fraudCard?.full_name || '')),
      bank: {
        id: fraudCard?.bank?.id || '',
        name: adapt(customData.fraudCardBank || fraudCard?.bank?.name || ''),
        code: fraudCard?.bank?.code || '',
        mfo: fraudCard?.bank?.mfo || '',
      },
      number: formatCardSpaced(customData.fraudCardNumber || fraudCard?.card_number),
      holder: adapt(customData.fraudCardHolder || formatUzbekName(fraudCard?.full_name || '')),
    },

    // 6b. Suspect
    suspect: suspectParsed.suspect,
    suspect_list: suspectParsed.suspect_list,
    suspect_tree: suspectParsed.suspect_tree,
    suspect_details: suspectParsed.suspect_details,

    // 7. Transfer & Lists
    transfer: primaryTransferContext,
    transfers: formattedTransfers,
    damages: formattedDamages,

    // 8. Custom fields & editable inputs
    custom: { ...customFieldsContext, ...adaptedCustomInputs },
    custom_fields: customFieldsContext,
    custom_input: adaptedCustomInputs,

    // 9. Officer & Head
    officer,
    head,

    // 10. Aggregates & System Dates
    total_stolen_amount: formattedTotalStolen,
    total_stolen_amount_words: totalStolenWords,
    total_amount: formattedTotalStolen,
    total_amount_words: totalStolenWords,
    total_amount_number: totalStolenAmountNumber,
    current_date: currentDateFormatted,
    current_date_text: currentDateText,
    current_year: String(now.getFullYear()),

    // Legacy & Form Field Aliases
    app: {
      number: application.application_number || 'YANGI',
      created_date: appDateText,
      crime_article: crimeArticle,
      district: districtNameAdapted,
      stolen_amount: formattedTotalStolen,
      stolen_amount_words: totalStolenWords,
      description: adapt(application.description || ''),
      status: statusName,
    },
    crime_method: crimeMethodName,
    crime_method_group: adapt(application.crime_method?.group_name || ''),
    occupation: adapt(resolvedOccupation),
    workplace: adapt(resolvedWorkplace),
    awareness_status: adapt(application.awareness_status?.name || ''),
    officer_notes: adapt(application.officer_notes || ''),
    citizenFullName: adapt(cFullName),
    citizenShortName: adapt(cShortName),
    citizenAddress: adapt(citizenFullAddress),
    citizenPhone: customData.citizenPhone?.trim() || citizen?.phone_number || '',
    citizenBirthDate: adapt(citizenBirthDateText),
    cardNumber: formatCardSpaced(customData.cardNumber || victimCard?.card_number),
    cardHolder: adapt(customData.cardHolder || formatUzbekName(victimCard?.full_name) || cFullName),
    cardBank: adapt(customData.cardBank || victimCard?.bank?.name || ''),
    cardOwnerRelation,
    fraudCardNumber: formatCardSpaced(customData.fraudCardNumber || fraudCard?.card_number),
    fraudCardHolder: adapt(
      customData.fraudCardHolder || formatUzbekName(fraudCard?.full_name || ''),
    ),
    fraudCardBank: adapt(customData.fraudCardBank || fraudCard?.bank?.name || ''),
    stolenAmount: formattedTotalStolen,
    stolenAmountWords: totalStolenWords,
    officerName: String(officer.full_name || ''),
    officerPosition: String(officer.position || ''),
    headTitle: String(head.title || ''),
    districtName: districtNameAdapted,
    dateText: currentDateText,
    ...adaptedCustomInputs,
  };

  return context;
}
