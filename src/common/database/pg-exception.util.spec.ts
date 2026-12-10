import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

import { mapPgExceptionToHttp } from './pg-exception.util';

function makeQueryError(driverError: Record<string, unknown>): QueryFailedError {
  return new QueryFailedError('INSERT INTO ...', [], driverError as unknown as Error);
}

describe('mapPgExceptionToHttp', () => {
  it('returns null for existing HttpExceptions and generic non-PG errors', () => {
    expect(mapPgExceptionToHttp(new ForbiddenException('Taqiqlangan'))).toBeNull();
    expect(mapPgExceptionToHttp(new Error('Something broke'))).toBeNull();
    expect(mapPgExceptionToHttp({ code: 'ECONNREFUSED' })).toBeNull();
    expect(mapPgExceptionToHttp(null)).toBeNull();
  });

  it('maps PG 23505 on transfers.transaction_id to 409 ConflictException without leaking raw values', () => {
    const err = makeQueryError({
      code: '23505',
      table: 'transfers',
      constraint: 'UQ_6a909992251fdc3b8f0ee840eb3',
      detail: 'Key (transaction_id)=(92800892) already exists.',
    });

    const mapped = mapPgExceptionToHttp(err);
    expect(mapped).toBeInstanceOf(ConflictException);
    expect(mapped?.getStatus()).toBe(409);
    expect(mapped?.message).toContain('transaction_id');
    expect(mapped?.message).not.toContain('92800892');
  });

  it('maps PG 23505 on citizens passport/pinfl and cards without echoing PII values', () => {
    const passportErr = makeQueryError({
      code: '23505',
      table: 'citizens',
      constraint: 'UQ_citizens_passport_not_null',
      detail: 'Key (passport)=(AA1234567) already exists.',
    });
    const pinflErr = makeQueryError({
      code: '23505',
      table: 'citizens',
      constraint: 'UQ_citizens_pinfl_not_null',
      detail: 'Key (pinfl)=(31201950120034) already exists.',
    });
    const cardErr = makeQueryError({
      code: '23505',
      table: 'cards',
      constraint: 'UQ_cards_card_number_not_null',
      detail: 'Key (card_number)=(8600123456789012) already exists.',
    });

    const pMapped = mapPgExceptionToHttp(passportErr);
    expect(pMapped).toBeInstanceOf(ConflictException);
    expect(pMapped?.message).toContain('pasport');
    expect(pMapped?.message).not.toContain('AA1234567');

    const jMapped = mapPgExceptionToHttp(pinflErr);
    expect(jMapped).toBeInstanceOf(ConflictException);
    expect(jMapped?.message).toContain('JSHSHIR');
    expect(jMapped?.message).not.toContain('31201950120034');

    const cMapped = mapPgExceptionToHttp(cardErr);
    expect(cMapped).toBeInstanceOf(ConflictException);
    expect(cMapped?.message).toContain('plastik karta');
    expect(cMapped?.message).not.toContain('8600123456789012');
  });

  it('maps PG 23505 on lookup/master tables (e.g. awareness_statuses, criminal_cases) to 409', () => {
    const statusErr = makeQueryError({
      code: '23505',
      table: 'awareness_statuses',
      constraint: 'UQ_awareness_statuses_name',
      detail: 'Key (name)=(Test) already exists.',
    });
    const ccErr = makeQueryError({
      code: '23505',
      table: 'criminal_cases',
      constraint: 'UQ_criminal_cases_active_external_stat_id',
      detail: 'Key (external_stat_id)=(STAT-1) already exists.',
    });

    expect(mapPgExceptionToHttp(statusErr)).toBeInstanceOf(ConflictException);
    expect(mapPgExceptionToHttp(statusErr)?.message).toContain('targ‘ibot holati');
    expect(mapPgExceptionToHttp(ccErr)).toBeInstanceOf(ConflictException);
    expect(mapPgExceptionToHttp(ccErr)?.message).toContain('jinoyat ishi');
  });

  it('maps PG 22P02, 22001, 22003, 22007/22008 to 400 BadRequestException', () => {
    for (const code of ['22P02', '22001', '22003', '22007', '22008']) {
      const mapped = mapPgExceptionToHttp(makeQueryError({ code }));
      expect(mapped).toBeInstanceOf(BadRequestException);
      expect(mapped?.getStatus()).toBe(400);
    }
  });

  it('maps PG 23503 to 409 Conflict on DELETE/still-referenced and 400 BadRequest on missing FK', () => {
    const delErr = makeQueryError({
      code: '23503',
      detail: 'Key (id)=(abc) is still referenced from table "applications".',
    });
    const insertErr = makeQueryError({
      code: '23503',
      detail: 'Key (district_id)=(missing) is not present in table "districts".',
    });

    const delMapped = mapPgExceptionToHttp(delErr, 'DELETE');
    expect(delMapped).toBeInstanceOf(ConflictException);
    expect(delMapped?.getStatus()).toBe(409);

    const insMapped = mapPgExceptionToHttp(insertErr, 'POST');
    expect(insMapped).toBeInstanceOf(BadRequestException);
    expect(insMapped?.getStatus()).toBe(400);
  });

  it('keeps genuine server/schema PG errors (23502, 25P02, 42P01, 42703, 40P01) as null (HTTP 500)', () => {
    for (const code of ['23502', '25P02', '42P01', '42703', '40P01', '57P01']) {
      expect(mapPgExceptionToHttp(makeQueryError({ code }))).toBeNull();
    }
  });
});
