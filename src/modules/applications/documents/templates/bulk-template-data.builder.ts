import { ApplicationRepeatType } from '../../../../common/enums/appeal-classification.enum';
import type { DetectedCrime } from '../../../detected-crimes/entities/detected-crime.entity';
import type { Application } from '../../application.entity';
import type { Transfer } from '../../transfers/transfer.entity';
import {
  adaptToScript,
  formatAmountNumber,
  formatDateUzbek,
  numberToWordsUz,
} from '../utils/transliterate.util';
import {
  buildDetectedCrimeTemplateContext,
  formatDetectedCrimeFullArticle,
} from './detected-crime-template-data.builder';
import {
  buildOfficerAndHeadContext,
  buildTemplateContext,
  computeApplicationTotalLossAmount,
  formatShortDateDots,
  type TemplateOfficerUser,
} from './template-data.builder';

export interface BulkTemplateMetaOptions {
  reportDate?: Date | string | null;
  reportTitle?: string | null;
  customData?: Record<string, string>;
}

function asStr(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return '';
}

function shortenDistrictLabel(name: string, script: 'lotin' | 'krill'): string {
  const adapted = adaptToScript(name, script);
  if (script === 'krill') {
    return adapted
      .replace(/(^|\s)тумани(?=$|\s|[.,;:])/gi, '$1т.')
      .replace(/(^|\s)шаҳри(?=$|\s|[.,;:])/gi, '$1ш.')
      .replace(/(^|\s)шаҳар(?=$|\s|[.,;:])/gi, '$1ш.')
      .trim();
  }
  return adapted
    .replace(/\btumani\b/gi, 't.')
    .replace(/\bshahri\b/gi, 'sh.')
    .replace(/\bshahar\b/gi, 'sh.')
    .trim();
}

function formatDistrictHeadingUpper(name: string, script: 'lotin' | 'krill'): string {
  const adapted = adaptToScript(name, script).trim();
  if (!adapted) {
    return script === 'krill' ? 'ҲУДУДИ НОМАЪЛУМ' : 'HUDUDI NOMA’LUM';
  }
  return adapted.toUpperCase();
}

function countMapToSortedArray(map: Map<string, number>): Array<{
  index: string;
  name: string;
  count: number;
}> {
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count], idx) => ({
      index: String(idx + 1),
      name,
      count,
    }));
}

/**
 * APPLICATION_BULK kontekst quruvchisi
 * reports/28.11.2026 Мурожаатлар.docx va Мурожаат тахлили.docx qoliplariga to'liq mos.
 */
export function buildApplicationsBulkTemplateContext(
  applications: Application[],
  transfersByAppId: Map<string, Transfer[]>,
  officerUser: TemplateOfficerUser | null = null,
  script: 'lotin' | 'krill' = 'lotin',
  meta: BulkTemplateMetaOptions = {},
): Record<string, unknown> {
  const adapt = (val?: string | null) => (val ? adaptToScript(val, script) : '');
  const unitTa = script === 'krill' ? 'та' : 'ta';
  const currencyLabel = script === 'krill' ? 'сўм' : 'so‘m';
  const zeroLossLabel = script === 'krill' ? 'йўқ' : 'yo‘q';
  const otherLabel = script === 'krill' ? 'Бошқа' : 'Boshqa';
  const clarifyingLabel = script === 'krill' ? 'Аниқлаштирилмоқда' : 'Aniqlashtirilmoqda';

  const { officer, head } = buildOfficerAndHeadContext(officerUser, script, meta.customData || {});
  const targetDate = meta.reportDate ? new Date(meta.reportDate) : new Date();
  const safeDate = Number.isNaN(targetDate.getTime()) ? new Date() : targetDate;
  const reportDateShort = formatShortDateDots(safeDate);
  const reportDateText = formatDateUzbek(safeDate, script);
  const defaultTitle =
    script === 'krill'
      ? 'АХБОРОТ ТЕХНОЛОГИЯЛАРИ ОРҚАЛИ СОДИР ЭТИЛГАН ЖИНОЯТ БЎЙИЧА МУРОЖААТЛАР'
      : 'AXBOROT TEXNOLOGIYALARI ORQALI SODIR ETILGAN JINOYAT BO‘YICHA MUROJAATLAR';
  const reportTitle = meta.reportTitle?.trim() ? adapt(meta.reportTitle.trim()) : defaultTitle;

  let grandTotalAmount = 0;
  let criminalCount = 0;
  let nonCriminalCount = 0;

  const criminalMethodCounts = new Map<string, number>();
  const nonCriminalReasonCounts = new Map<string, number>();
  const districtCounts = new Map<string, { count: number; amount: number }>();
  const crimeCounts = new Map<
    string,
    { article: string; title: string; count: number; districts: Map<string, number> }
  >();
  const awarenessCounts = new Map<string, number>();

  const flatItems: Array<Record<string, unknown>> = [];
  const districtGroupsMap = new Map<
    string,
    {
      district_name: string;
      district_heading: string;
      total_amount_num: number;
      items: Array<Record<string, unknown>>;
    }
  >();

  for (let i = 0; i < applications.length; i++) {
    const app = applications[i];
    const appTransfers = transfersByAppId.get(app.id) || [];
    const singleCtx = buildTemplateContext(
      app,
      appTransfers,
      officerUser,
      script,
      meta.customData || {},
    );
    const lossNum = computeApplicationTotalLossAmount(app, appTransfers);
    grandTotalAmount += lossNum;

    const repeatType = app.repeat_type || ApplicationRepeatType.PRIMARY;
    const isRepeatOrDuplicate =
      repeatType === ApplicationRepeatType.REPEAT || repeatType === ApplicationRepeatType.DUPLICATE;
    const statusCode = (app.application_status?.code || app.status || '').toUpperCase();
    const isRejected =
      Boolean(app.rejection_reason_id) ||
      statusCode.includes('REJECT') ||
      statusCode.includes('RAD');

    const hasCrimeQualification =
      !isRepeatOrDuplicate && !isRejected && (Boolean(app.crime_id) || lossNum > 0);

    if (hasCrimeQualification) {
      criminalCount++;
      const methodLabel = adapt(app.crime_method?.name) || clarifyingLabel;
      criminalMethodCounts.set(methodLabel, (criminalMethodCounts.get(methodLabel) || 0) + 1);
    } else {
      nonCriminalCount++;
      let reasonLabel = otherLabel;
      if (repeatType === ApplicationRepeatType.DUPLICATE) {
        reasonLabel = script === 'krill' ? 'Дубликат' : 'Dublikat';
      } else if (repeatType === ApplicationRepeatType.REPEAT) {
        reasonLabel = script === 'krill' ? 'Такрорий' : 'Takroriy';
      } else if (app.rejection_reason?.name) {
        reasonLabel = adapt(app.rejection_reason.name);
      } else if (lossNum === 0) {
        reasonLabel = script === 'krill' ? 'Моддий зарар йўқ' : 'Moddiy zarar yo‘q';
      }
      nonCriminalReasonCounts.set(reasonLabel, (nonCriminalReasonCounts.get(reasonLabel) || 0) + 1);
    }

    const rawDistName =
      app.district?.name ||
      app.citizen?.district?.name ||
      (script === 'krill' ? 'Ҳудуди кўрсатилмаган' : 'Hududi ko‘rsatilmagan');
    const distName = adapt(rawDistName);
    const prevDist = districtCounts.get(distName) || { count: 0, amount: 0 };
    districtCounts.set(distName, { count: prevDist.count + 1, amount: prevDist.amount + lossNum });

    const crimeKey = adapt(app.crime?.article || app.crime?.title || otherLabel);
    const crimeTitle = adapt(app.crime?.title || app.crime?.article || otherLabel);
    const crimeEntry = crimeCounts.get(crimeKey) || {
      article: crimeKey,
      title: crimeTitle,
      count: 0,
      districts: new Map<string, number>(),
    };
    crimeEntry.count += 1;
    const shortDist = shortenDistrictLabel(rawDistName, script);
    crimeEntry.districts.set(shortDist, (crimeEntry.districts.get(shortDist) || 0) + 1);
    crimeCounts.set(crimeKey, crimeEntry);

    const awarenessLabel =
      adapt(app.awareness_status?.name) || (script === 'krill' ? 'Қилинмаган' : 'Qilinmagan');
    awarenessCounts.set(awarenessLabel, (awarenessCounts.get(awarenessLabel) || 0) + 1);

    const occupationVal = asStr(singleCtx.citizen?.occupation).trim();
    const rawWorkplaceOnly = adapt(app.workplace?.name || app.citizen?.workplace?.name || '');
    const notesVal = adapt(app.officer_notes || '');
    const methodVal = adapt(app.crime_method?.name || '') || otherLabel;
    const damageDisplay =
      lossNum > 0 ? `${formatAmountNumber(lossNum)} ${currencyLabel}` : zeroLossLabel;

    const itemRecord: Record<string, unknown> = {
      ...singleCtx,
      index: String(i + 1),
      application_number: app.application_number || 'YANGI',
      date_short: formatShortDateDots(app.date || app.created_at),
      date_text: formatDateUzbek(app.date || app.created_at, script),
      district_name: distName,
      neighborhood_name: adapt(app.citizen?.neighborhood?.name || ''),
      citizen_name: asStr(singleCtx.citizen?.full_name),
      citizen_phone: asStr(singleCtx.citizen?.phone_number),
      citizen_address: asStr(singleCtx.citizen?.address),
      fabula: adapt(app.description || ''),
      description: adapt(app.description || ''),
      damage_display: damageDisplay,
      crime_article: adapt(app.crime?.article || ''),
      crime_method_display: methodVal,
      occupation_display: occupationVal,
      workplace_display: rawWorkplaceOnly,
      notes_display: notesVal,
      awareness_display: awarenessLabel,
      has_workplace: Boolean(rawWorkplaceOnly),
      has_notes: Boolean(notesVal),
      has_damage: lossNum > 0,
    };

    flatItems.push(itemRecord);

    let group = districtGroupsMap.get(distName);
    if (!group) {
      group = {
        district_name: distName,
        district_heading: formatDistrictHeadingUpper(rawDistName, script),
        total_amount_num: 0,
        items: [],
      };
      districtGroupsMap.set(distName, group);
    }
    group.total_amount_num += lossNum;
    group.items.push({
      ...itemRecord,
      district_item_index: String(group.items.length + 1),
    });
  }

  const byMethod = countMapToSortedArray(criminalMethodCounts);
  const byNonCriminal = countMapToSortedArray(nonCriminalReasonCounts);
  const byAwareness = countMapToSortedArray(awarenessCounts);

  const byDistrictSummary = Array.from(districtCounts.entries())
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([name, info], idx) => ({
      index: String(idx + 1),
      name,
      short_name: shortenDistrictLabel(name, script),
      count: info.count,
      total_amount: formatAmountNumber(info.amount),
    }));

  const byCrimeSummary = Array.from(crimeCounts.values())
    .sort((a, b) => b.count - a.count)
    .map((c, idx) => ({
      index: String(idx + 1),
      article: c.article,
      title: c.title,
      count: c.count,
      districts_inline: Array.from(c.districts.entries())
        .map(([d, cnt]) => `${d} - ${cnt} ${unitTa}`)
        .join(', '),
    }));

  const byDistrictGroups = Array.from(districtGroupsMap.values()).map((grp, idx) => ({
    group_index: String(idx + 1),
    district_name: grp.district_name,
    district_heading: grp.district_heading,
    district_name_upper: grp.district_heading,
    count: grp.items.length,
    total_amount: formatAmountNumber(grp.total_amount_num),
    items: grp.items,
  }));

  const methodsBreakdownLines = byMethod.map((m) => `${m.name} – ${m.count} ${unitTa}`).join('\n');
  const methodsBreakdownInline = byMethod.map((m) => `${m.name} – ${m.count} ${unitTa}`).join(', ');
  const nonCriminalBreakdownLines = byNonCriminal
    .map((r) => `${r.name} – ${r.count} ${unitTa}`)
    .join('\n');
  const nonCriminalBreakdownInline = byNonCriminal
    .map((r) => `${r.name} – ${r.count} ${unitTa}`)
    .join(', ');
  const districtsBreakdownInline = byDistrictSummary
    .map((d) => `${d.short_name} – ${d.count} ${unitTa}`)
    .join(', ');

  return {
    report_title: reportTitle,
    report_date: reportDateShort,
    report_date_text: reportDateText,
    current_date: formatShortDateDots(new Date()),
    current_date_text: formatDateUzbek(new Date(), script),
    current_year: String(safeDate.getFullYear()),
    total_count: applications.length,
    total_amount: formatAmountNumber(grandTotalAmount),
    total_amount_words: numberToWordsUz(grandTotalAmount, script),
    summary: {
      total_count: applications.length,
      total_amount: formatAmountNumber(grandTotalAmount),
      total_amount_words: numberToWordsUz(grandTotalAmount, script),
      criminal_count: criminalCount,
      non_criminal_count: nonCriminalCount,
      methods_breakdown_text: methodsBreakdownLines,
      methods_breakdown_inline: methodsBreakdownInline,
      non_criminal_breakdown_text: nonCriminalBreakdownLines,
      non_criminal_breakdown_inline: nonCriminalBreakdownInline,
      districts_breakdown_text: districtsBreakdownInline,
      by_method: byMethod,
      by_non_criminal_reason: byNonCriminal,
      by_district: byDistrictSummary,
      by_crime: byCrimeSummary,
      by_awareness: byAwareness,
    },
    items: flatItems,
    applications: flatItems,
    by_district: byDistrictGroups,
    officer,
    head,
  };
}

/**
 * DETECTED_CRIME_BULK kontekst quruvchisi
 * reports/02.12.2026 Жиноят таҳлили.docx qolipiga to'liq mos.
 */
export function buildDetectedCrimesBulkTemplateContext(
  crimes: DetectedCrime[],
  officerUser: TemplateOfficerUser | null = null,
  script: 'lotin' | 'krill' = 'lotin',
  meta: BulkTemplateMetaOptions = {},
): Record<string, unknown> {
  const adapt = (val?: string | null) => (val ? adaptToScript(val, script) : '');
  const unitTa = script === 'krill' ? 'та' : 'ta';
  const otherLabel = script === 'krill' ? 'Бошқа' : 'Boshqa';

  const { officer, head } = buildOfficerAndHeadContext(officerUser, script, meta.customData || {});
  const targetDate = meta.reportDate ? new Date(meta.reportDate) : new Date();
  const safeDate = Number.isNaN(targetDate.getTime()) ? new Date() : targetDate;
  const reportDateShort = formatShortDateDots(safeDate);
  const reportDateText = formatDateUzbek(safeDate, script);
  const defaultTitle =
    script === 'krill'
      ? 'АХБОРОТ ТЕХНОЛОГИЯЛАРИ ОРҚАЛИ СОДИР ЭТИЛГАН ЖИНОЯТЛАР'
      : 'AXBOROT TEXNOLOGIYALARI ORQALI SODIR ETILGAN JINOYATLAR';
  const reportTitle = meta.reportTitle?.trim() ? adapt(meta.reportTitle.trim()) : defaultTitle;

  let totalDamageNum = 0;
  let solvedCount = 0;
  const unsolvedCount = 0;

  let theftCount = 0;
  const theftDistricts = new Map<string, number>();
  const theftMethods = new Map<string, number>();

  let fraudCount = 0;
  const fraudDistricts = new Map<string, number>();
  const fraudMethods = new Map<string, number>();

  let otherCount = 0;
  const otherDistricts = new Map<string, number>();
  const otherMethods = new Map<string, number>();

  const allDistricts = new Map<string, { count: number; damage: number }>();
  const allMethods = new Map<string, number>();
  const allOrgans = new Map<string, number>();
  const crimeGroups = new Map<
    string,
    {
      label: string;
      count: number;
      districts: Map<string, number>;
      methods: Map<string, number>;
    }
  >();

  const flatItems: Array<Record<string, unknown>> = [];
  const districtGroupsMap = new Map<
    string,
    {
      district_name: string;
      district_heading: string;
      total_damage_num: number;
      items: Array<Record<string, unknown>>;
    }
  >();

  for (let i = 0; i < crimes.length; i++) {
    const dc = crimes[i];
    const singleCtx = buildDetectedCrimeTemplateContext(
      dc,
      officerUser,
      script,
      meta.customData || {},
    );
    const dmg = Number(dc.estimated_damage || 0);
    totalDamageNum += dmg;

    // Aniqlangan jinoyat — fosh etilgan ish; o'zgaruvchilar eski shablonlar uchun qoladi
    solvedCount++;

    const rawDist =
      dc.district?.name ||
      dc.cyber_district?.name ||
      (script === 'krill' ? 'Ҳудуди кўрсатилмаган' : 'Hududi ko‘rsatilmagan');
    const distName = adapt(rawDist);
    const shortDist = shortenDistrictLabel(rawDist, script);

    const prevDist = allDistricts.get(distName) || { count: 0, damage: 0 };
    allDistricts.set(distName, { count: prevDist.count + 1, damage: prevDist.damage + dmg });

    const methodName = adapt(dc.crime_method?.name) || otherLabel;
    allMethods.set(methodName, (allMethods.get(methodName) || 0) + 1);

    const organName =
      adapt(dc.investigating_organ?.short_name || dc.investigating_organ?.name) || otherLabel;
    allOrgans.set(organName, (allOrgans.get(organName) || 0) + 1);

    // 169 (O'g'rilik) vs 168 (Firibgarlik) vs Boshqa tasnifi
    const rawArticleTitle =
      `${dc.crime?.article || ''} ${dc.crime?.title || ''} ${dc.mjtk_article || ''}`.toLowerCase();
    const isTheft =
      rawArticleTitle.includes('169') ||
      rawArticleTitle.includes("o'g'ri") ||
      rawArticleTitle.includes('o‘g‘ri') ||
      rawArticleTitle.includes('ўғри') ||
      rawArticleTitle.includes('ўғир');
    const isFraud =
      !isTheft &&
      (rawArticleTitle.includes('168') ||
        rawArticleTitle.includes('firib') ||
        rawArticleTitle.includes('фириб'));

    let groupLabel: string;
    if (isTheft) {
      theftCount++;
      theftDistricts.set(shortDist, (theftDistricts.get(shortDist) || 0) + 1);
      theftMethods.set(methodName, (theftMethods.get(methodName) || 0) + 1);
      groupLabel = script === 'krill' ? 'Ўғирлик' : 'O‘g‘irlik';
    } else if (isFraud) {
      fraudCount++;
      fraudDistricts.set(shortDist, (fraudDistricts.get(shortDist) || 0) + 1);
      fraudMethods.set(methodName, (fraudMethods.get(methodName) || 0) + 1);
      groupLabel = script === 'krill' ? 'Фирибгарлик' : 'Firibgarlik';
    } else {
      otherCount++;
      otherDistricts.set(shortDist, (otherDistricts.get(shortDist) || 0) + 1);
      otherMethods.set(methodName, (otherMethods.get(methodName) || 0) + 1);
      groupLabel = adapt(dc.crime?.title || dc.crime?.article || dc.mjtk_article || otherLabel);
    }

    const grp = crimeGroups.get(groupLabel) || {
      label: groupLabel,
      count: 0,
      districts: new Map<string, number>(),
      methods: new Map<string, number>(),
    };
    grp.count += 1;
    grp.districts.set(shortDist, (grp.districts.get(shortDist) || 0) + 1);
    grp.methods.set(methodName, (grp.methods.get(methodName) || 0) + 1);
    crimeGroups.set(groupLabel, grp);

    const fullArticle = formatDetectedCrimeFullArticle(dc, script);
    const dcObj = singleCtx.detected_crime as Record<string, unknown>;
    const noteCol = asStr(dcObj?.note_column);

    const itemRecord: Record<string, unknown> = {
      ...singleCtx,
      index: String(i + 1),
      district_name: distName,
      neighborhood_name: adapt(dc.neighborhood?.name || ''),
      full_article: fullArticle,
      fabula: adapt(dc.description || dc.title || ''),
      description: adapt(dc.description || dc.title || ''),
      note_column: noteCol,
      case_number: dc.case_number || dc.kusp_number || '',
      kusp_number: dc.kusp_number || '',
      detected_at_short: formatShortDateDots(dc.detected_at),
      estimated_damage: formatAmountNumber(dmg),
      method_name: methodName,
      investigator_name: asStr((singleCtx.investigator as Record<string, unknown>)?.full_name),
      organ_name: organName,
      suspects_summary: asStr(singleCtx.suspects_summary),
    };

    flatItems.push(itemRecord);

    let dGroup = districtGroupsMap.get(distName);
    if (!dGroup) {
      dGroup = {
        district_name: distName,
        district_heading: formatDistrictHeadingUpper(rawDist, script),
        total_damage_num: 0,
        items: [],
      };
      districtGroupsMap.set(distName, dGroup);
    }
    dGroup.total_damage_num += dmg;
    dGroup.items.push({
      ...itemRecord,
      district_item_index: String(dGroup.items.length + 1),
    });
  }

  const formatDistInline = (m: Map<string, number>) =>
    Array.from(m.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([d, c]) => `${d}- ${c}${unitTa}`)
      .join(', ');

  const formatMethodsInline = (m: Map<string, number>) =>
    countMapToSortedArray(m)
      .map((x) => `${x.name}-${x.count} ${unitTa}`)
      .join(', ');

  const formatMethodsLines = (m: Map<string, number>) =>
    countMapToSortedArray(m)
      .map((x) => `${x.name}-${x.count} ${unitTa}`)
      .join(',\n');

  const byCrimeGroup = Array.from(crimeGroups.values())
    .sort((a, b) => b.count - a.count)
    .map((g, idx) => ({
      index: String(idx + 1),
      label: g.label,
      count: g.count,
      districts_inline: formatDistInline(g.districts),
      methods_inline: formatMethodsInline(g.methods),
      methods_lines: formatMethodsLines(g.methods),
      methods: countMapToSortedArray(g.methods),
    }));

  const byDistrictSummary = Array.from(allDistricts.entries())
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([name, info], idx) => ({
      index: String(idx + 1),
      name,
      short_name: shortenDistrictLabel(name, script),
      count: info.count,
      total_damage: formatAmountNumber(info.damage),
    }));

  const byDistrictGroups = Array.from(districtGroupsMap.values()).map((grp, idx) => ({
    group_index: String(idx + 1),
    district_name: grp.district_name,
    district_heading: grp.district_heading,
    district_name_upper: grp.district_heading,
    count: grp.items.length,
    total_damage: formatAmountNumber(grp.total_damage_num),
    items: grp.items,
  }));

  return {
    report_title: reportTitle,
    report_date: reportDateShort,
    report_date_text: reportDateText,
    current_date: formatShortDateDots(new Date()),
    current_date_text: formatDateUzbek(new Date(), script),
    current_year: String(safeDate.getFullYear()),
    total_count: crimes.length,
    total_damage: formatAmountNumber(totalDamageNum),
    total_damage_words: numberToWordsUz(totalDamageNum, script),
    summary: {
      total_count: crimes.length,
      total_damage: formatAmountNumber(totalDamageNum),
      total_damage_words: numberToWordsUz(totalDamageNum, script),
      solved_count: solvedCount,
      unsolved_count: unsolvedCount,
      has_theft: theftCount > 0,
      theft_count: theftCount,
      theft_districts_inline: formatDistInline(theftDistricts),
      theft_methods_inline: formatMethodsInline(theftMethods),
      theft_methods: countMapToSortedArray(theftMethods),
      has_fraud: fraudCount > 0,
      fraud_count: fraudCount,
      fraud_districts_inline: formatDistInline(fraudDistricts),
      fraud_methods_inline: formatMethodsInline(fraudMethods),
      fraud_methods_lines: formatMethodsLines(fraudMethods),
      fraud_methods: countMapToSortedArray(fraudMethods),
      has_other: otherCount > 0,
      other_count: otherCount,
      other_districts_inline: formatDistInline(otherDistricts),
      other_methods_inline: formatMethodsInline(otherMethods),
      by_crime_group: byCrimeGroup,
      by_district: byDistrictSummary,
      by_method: countMapToSortedArray(allMethods),
      by_organ: countMapToSortedArray(allOrgans),
    },
    items: flatItems,
    detected_crimes: flatItems,
    by_district: byDistrictGroups,
    officer,
    head,
  };
}
