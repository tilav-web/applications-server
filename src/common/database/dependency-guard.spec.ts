import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

import { assertNoDependencies } from './dependency-guard.util';

describe('assertNoDependencies', () => {
  it('passes cleanly when all dependency tables report zero active references', async () => {
    const query = jest.fn().mockResolvedValue([{ cnt: 0 }]);
    const manager = { query } as unknown as EntityManager;

    await expect(
      assertNoDependencies(manager, '«Agrobank» banki', 'bank-1', [
        { table: 'cards', column: 'bank_id', label: 'plastik karta' },
        {
          table: 'application_damages',
          column: 'bank_id',
          label: 'kartasiz moddiy zarar bandi',
          extraWhere: 'application_id IS NULL OR is_active = true',
        },
      ]),
    ).resolves.toBeUndefined();

    // Critical: extraWhere containing OR must be wrapped in parentheses to preserve AND precedence
    expect(query).toHaveBeenNthCalledWith(
      2,
      'SELECT COUNT(*)::int AS cnt FROM "application_damages" WHERE "bank_id" = $1 AND (application_id IS NULL OR is_active = true)',
      ['bank-1'],
    );
  });

  it('aggregates all blocking dependency counts into a single ConflictException message', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ cnt: 3 }])
      .mockResolvedValueOnce([{ cnt: 0 }])
      .mockResolvedValueOnce([{ cnt: 2 }]);
    const manager = { query } as unknown as EntityManager;

    await expect(
      assertNoDependencies(manager, '«Click» provayderi', 'prov-1', [
        { table: 'transfers', column: 'payment_provider_id', label: "o'tkazma" },
        { table: 'transfer_custom_fields', column: 'payment_provider_id', label: 'maydon' },
        { table: 'application_damages', column: 'payment_provider_id', label: 'zarar bandi' },
      ]),
    ).rejects.toThrow(
      new ConflictException(
        "«Click» provayderi o'chirib bo'lmaydi: unga 3 ta o'tkazma, 2 ta zarar bandi bog'langan. Avval bog'langan yozuvlarni o'zgartiring yoki o'chiring.",
      ),
    );
  });
});
