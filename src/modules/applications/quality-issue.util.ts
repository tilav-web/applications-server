import { BadRequestException } from '@nestjs/common';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import { ApplicationRepeatType } from '../../common/enums/appeal-classification.enum';
import { hasMoneyRecordSql } from './damage-status.util';

export const QUALITY_ISSUES = [
  'no_damage',
  'damage_in_text',
  'bad_card',
  'transfer_no_date',
  'transfer_no_amount',
  'no_method',
  'repeat_unlinked',
  'any',
] as const;

export type QualityIssue = (typeof QUALITY_ISSUES)[number];

/** Fabuladagi pul summasi: raqam + birlik (o'zbek lotin/kirill, rus). "summa", "сумма" emas */
export const MONEY_IN_TEXT_PATTERN =
  "([0-9]\\s*-?\\s*((АҚШ|AQSH|США)\\s*)?(so['‘’ʻʼ`´]?m(?!a)|сўм|сум(?!м)|sum(?!m)|mln|млн|million|миллион|ming|минг|тыс|dollar|доллар|\\$))|(\\$\\s*[0-9])";

const NO_DAMAGE = `(app.damage_status IS NULL AND NOT ${hasMoneyRecordSql('app')})`;
const TRANSFER_OF_APP = '(t.id = app.transfer_id OR t.application_id = app.id)';
/** Ichida bo'shliq/chiziqcha bilan yozilgan raqam ham 16 xonali hisoblanadi */
const CARD_DIGITS = "regexp_replace(c.card_number, '[\\s-]', '', 'g')";
const INVALID_CARD = `${CARD_DIGITS} ~ '^[0-9]{16}$' AND NOT luhn_is_valid(${CARD_DIGITS})`;

const transferExists = (condition: string) =>
  `EXISTS (SELECT 1 FROM transfers t WHERE ${TRANSFER_OF_APP} AND ${condition})`;

const CONDITIONS: Record<Exclude<QualityIssue, 'any'>, string> = {
  no_damage: NO_DAMAGE,
  damage_in_text: `(${NO_DAMAGE} AND app.description ~* :qualityMoneyPattern)`,
  bad_card: `(EXISTS (SELECT 1 FROM cards c WHERE c.id = app.card_id AND ${INVALID_CARD}) OR EXISTS (SELECT 1 FROM transfers t INNER JOIN cards c ON c.id = t.sender_card_id OR c.id = t.receiver_card_id WHERE ${TRANSFER_OF_APP} AND ${INVALID_CARD}))`,
  transfer_no_date: transferExists("t.transfer_at IS NULL AND COALESCE(t.transfer_date, '') = ''"),
  transfer_no_amount: transferExists('(t.amount IS NULL OR t.amount <= 0)'),
  no_method: 'app.crime_method_id IS NULL',
  repeat_unlinked: `(app.repeat_type <> '${ApplicationRepeatType.PRIMARY}' AND app.parent_application_id IS NULL)`,
};

/** `damage_in_text` `no_damage` ning ichida, shuning uchun `any` ga alohida kirmaydi */
const ANY_CONDITION = `(${Object.entries(CONDITIONS)
  .filter(([key]) => key !== 'damage_in_text')
  .map(([, sql]) => sql)
  .join(' OR ')})`;

/** Noto'g'ri qiymat 400 beradi: ommaviy amalda jimgina "hammasi" tanlanib qolmasligi shart */
export function applyQualityIssueFilter<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  raw: unknown,
): void {
  if (raw === undefined || raw === null || raw === '') return;
  if (typeof raw !== 'string' || !(QUALITY_ISSUES as readonly string[]).includes(raw)) {
    throw new BadRequestException(
      `Noto‘g‘ri quality_issue qiymati. Ruxsat etilgan: ${QUALITY_ISSUES.join(', ')}`,
    );
  }
  const issue = raw as QualityIssue;
  const condition = issue === 'any' ? ANY_CONDITION : CONDITIONS[issue];
  qb.andWhere(
    condition,
    issue === 'damage_in_text' ? { qualityMoneyPattern: MONEY_IN_TEXT_PATTERN } : {},
  );
}
