import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateTransferDto } from '../../modules/applications/transfers/dto/create-transfer.dto';
import { nullableNumericTransformer, numericTransformer } from './numeric.transformer';

describe('Numeric & BigInt Column Transformers + Transfer DTO coercion', () => {
  describe('nullableNumericTransformer', () => {
    it('converts PostgreSQL decimal/bigint strings and numbers into finite JS numbers', () => {
      expect(nullableNumericTransformer.from('15000000.50')).toBe(15000000.5);
      expect(nullableNumericTransformer.from('0')).toBe(0);
      expect(nullableNumericTransformer.from(250000)).toBe(250000);
      expect(nullableNumericTransformer.to('99000.25')).toBe(99000.25);
      expect(nullableNumericTransformer.to(0)).toBe(0);
    });

    it('returns null for null, undefined, empty string, NaN, and Infinity', () => {
      expect(nullableNumericTransformer.from(null)).toBeNull();
      expect(nullableNumericTransformer.from(undefined)).toBeNull();
      expect(nullableNumericTransformer.from('')).toBeNull();
      expect(nullableNumericTransformer.from('not-a-number')).toBeNull();
      expect(nullableNumericTransformer.to(null)).toBeNull();
      expect(nullableNumericTransformer.to(undefined)).toBeNull();
      expect(nullableNumericTransformer.to('')).toBeNull();
      expect(nullableNumericTransformer.to(Number.NaN)).toBeNull();
      expect(nullableNumericTransformer.to(Number.POSITIVE_INFINITY)).toBeNull();
    });
  });

  describe('numericTransformer (NOT NULL)', () => {
    it('converts valid numbers and strings and falls back to 0 on null/invalid values', () => {
      expect(numericTransformer.from('24512')).toBe(24512);
      expect(numericTransformer.from('1250000.75')).toBe(1250000.75);
      expect(numericTransformer.from(null)).toBe(0);
      expect(numericTransformer.from(undefined)).toBe(0);
      expect(numericTransformer.from('')).toBe(0);
      expect(numericTransformer.from('abc')).toBe(0);
      expect(numericTransformer.to('4096')).toBe(4096);
      expect(numericTransformer.to(null)).toBe(0);
    });
  });

  describe('CreateTransferDto decimal string coercion & transit fields', () => {
    it('coerces decimal string amount and custom_field order without failing @IsNumber()', async () => {
      const dto = plainToInstance(CreateTransferDto, {
        amount: '5000000.00',
        is_transit: true,
        parent_transfer_id: '550e8400-e29b-41d4-a716-446655440000',
        custom_fields: [{ label: 'Chek', order: '3' }],
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
      expect(dto.amount).toBe(5000000);
      expect(dto.is_transit).toBe(true);
      expect(dto.custom_fields?.[0]?.order).toBe(3);
    });

    it('rejects non-numeric amount strings and invalid parent_transfer_id UUIDs', async () => {
      const dto = plainToInstance(CreateTransferDto, {
        amount: 'besh-million',
        parent_transfer_id: 'not-a-uuid',
      });

      const errors = await validate(dto);
      const props = errors.map((e) => e.property);
      expect(props).toContain('amount');
      expect(props).toContain('parent_transfer_id');
    });
  });
});
