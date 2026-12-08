import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';

import { runWithUniqueSavepoint } from '../../src/common/database/pg-savepoint.util';
import { Role } from '../../src/common/enums/role.enum';
import type { JwtAccessPayload } from '../../src/common/types/jwt-payload.interface';
import { Application } from '../../src/modules/applications/application.entity';
import { ApplicationsResolverService } from '../../src/modules/applications/applications-resolver.service';
import { Citizen } from '../../src/modules/applications/citizens/citizen.entity';
import { CitizensService } from '../../src/modules/applications/citizens/citizens.service';
import type { CitizensExcelService } from '../../src/modules/applications/citizens/export/citizens-excel.service';
import { District } from '../../src/modules/applications/districts/district.entity';
import { Bank } from '../../src/modules/applications/transfers/banks/bank.entity';
import { Card } from '../../src/modules/applications/transfers/cards/card.entity';
import { CardPhone } from '../../src/modules/applications/transfers/cards/card-phone.entity';
import { CardsService } from '../../src/modules/applications/transfers/cards/cards.service';
import type { CardsExcelService } from '../../src/modules/applications/transfers/cards/export/cards-excel.service';
import type { WorkplacesService } from '../../src/modules/applications/workplaces/workplaces.service';
import { PhoneEntity } from '../../src/modules/intelligence/entities/phone.entity';
import type { IntelligenceSyncService } from '../../src/modules/intelligence/intelligence-sync.service';
import { RedisService } from '../../src/modules/redis/redis.service';
import { User } from '../../src/modules/users/user.entity';
import {
  createIntegrationDataSource,
  getIntegrationRedisConfig,
  resetAndMigrateDatabase,
} from './pg-test-harness';

describe('Real PostgreSQL Concurrent Deduplication, Savepoints & Redis Lock Integration', () => {
  let dataSource: DataSource;
  let district: District;
  const adminUser: JwtAccessPayload = {
    sub: '00000000-0000-4000-8000-000000000001',
    username: 'admin_int',
    role: Role.SUPER_ADMIN,
  };

  beforeAll(async () => {
    dataSource = createIntegrationDataSource();
    await dataSource.initialize();
    await resetAndMigrateDatabase(dataSource);

    const districtRepo = dataSource.getRepository(District);
    district = await districtRepo.save(
      districtRepo.create({
        name: 'Qarshi sh.',
      }),
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('deduplicates 10 concurrent CardsService.create calls on real PostgreSQL with 0 duplicates and 0 25P02 errors', async () => {
    const cardsService = new CardsService(
      dataSource.getRepository(Card),
      dataSource.getRepository(User),
      {} as unknown as CardsExcelService,
      undefined,
      dataSource.getRepository(CardPhone),
      dataSource.getRepository(PhoneEntity),
      dataSource.getRepository(Citizen),
    );

    const variants = [
      '9860 1234 5678 9012',
      '9860-1234-5678-9012',
      '9860123456789012',
      ' 9860 1234 5678 9012 ',
      '9860.1234.5678.9012',
      '9860123456789012',
      '9860 1234-5678 9012',
      '9860123456789012',
      '9860 1234 5678 9012',
      '9860-1234-5678-9012',
    ];

    const results = await Promise.all(
      variants.map((card_number) =>
        cardsService.create({ card_number, full_name: 'Karimov Jasur' }, adminUser),
      ),
    );

    const uniqueIds = new Set(results.map((c) => c.id));
    expect(uniqueIds.size).toBe(1);
    expect(results.every((c) => c.card_number === '9860123456789012')).toBe(true);

    const rowsInDb = await dataSource
      .getRepository(Card)
      .count({ where: { card_number: '9860123456789012' } });
    expect(rowsInDb).toBe(1);
  });

  it('deduplicates 10 concurrent CitizensService.create calls on real PostgreSQL with 0 duplicates', async () => {
    const syncStub = {
      syncCitizenEntity: jest.fn().mockResolvedValue(undefined),
    } as unknown as IntelligenceSyncService;

    const citizensService = new CitizensService(
      dataSource.getRepository(Citizen),
      dataSource.getRepository(User),
      {} as unknown as CitizensExcelService,
      syncStub,
    );

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        citizensService.create(
          {
            full_name: 'Toshmatov Alisher Bekmurodovich',
            passport: 'AD 7778899',
            pinfl: '31102951234567',
            phone_number: '+998 91 555-66-77',
            district_id: district.id,
          },
          adminUser,
        ),
      ),
    );

    const uniqueIds = new Set(results.map((c) => c.id));
    expect(uniqueIds.size).toBe(1);

    const rowsInDb = await dataSource
      .getRepository(Citizen)
      .count({ where: { passport: 'AD7778899' } });
    expect(rowsInDb).toBe(1);
  });

  it('deduplicates 10 concurrent ApplicationsResolverService.resolvePrimaryModels transactions (citizen + card + bank)', async () => {
    const workplacesStub = {
      resolveOrCreate: jest.fn().mockResolvedValue(null),
    } as unknown as WorkplacesService;

    const resolver = new ApplicationsResolverService(
      dataSource.getRepository(Application),
      workplacesStub,
    );

    const resolvedList = await Promise.all(
      Array.from({ length: 10 }, () =>
        dataSource.transaction((manager) =>
          resolver.resolvePrimaryModels(
            {
              district_id: district.id,
              citizen_data: {
                full_name: 'Rahimov Rustamjon',
                passport: 'AC1112233',
                pinfl: '32203961234567',
                phone_number: '+998931234567',
                district_id: district.id,
              },
              card_data: {
                card_number: '8600 9999 8888 7777',
                bank_name: "Ipak Yo'li Banki",
              },
            },
            undefined,
            manager,
          ),
        ),
      ),
    );

    const citizenIds = new Set(resolvedList.map((r) => r.citizen_id));
    const cardIds = new Set(resolvedList.map((r) => r.card_id));
    expect(citizenIds.size).toBe(1);
    expect(cardIds.size).toBe(1);

    const [cardCount, citizenCount, bankCount] = await Promise.all([
      dataSource.getRepository(Card).count({ where: { card_number: '8600999988887777' } }),
      dataSource.getRepository(Citizen).count({ where: { passport: 'AC1112233' } }),
      dataSource
        .getRepository(Bank)
        .createQueryBuilder('b')
        .where("LOWER(b.name) LIKE '%ipak%'")
        .getCount(),
    ]);

    expect(cardCount).toBe(1);
    expect(citizenCount).toBe(1);
    expect(bankCount).toBe(1);
  });

  it('recovers from a real PostgreSQL 23505 unique violation inside a transaction via SAVEPOINT without 25P02 abort', async () => {
    const cardRepo = dataSource.getRepository(Card);
    const existingCard = await cardRepo.save(
      cardRepo.create({ card_number: '8600555544443333', full_name: 'Initial Owner' }),
    );

    const result = await dataSource.transaction(async (manager) => {
      const txCardRepo = manager.getRepository(Card);
      const txBankRepo = manager.getRepository(Bank);

      const recovered = await runWithUniqueSavepoint(
        manager,
        async () => {
          await txCardRepo.insert({
            card_number: '8600555544443333',
            full_name: 'Duplicate Owner',
          });
          return null;
        },
        async () =>
          txCardRepo.findOneOrFail({
            where: { card_number: '8600555544443333' },
          }),
      );

      // Subsequent write in the SAME transaction must succeed (proving no PostgreSQL 25P02 state)
      const createdBank = await txBankRepo.save(
        txBankRepo.create({ name: 'Savepoint Recovery Test Bank', mfo: '00998' }),
      );

      return { recovered, createdBank };
    });

    expect(result.recovered?.id).toBe(existingCard.id);
    expect(result.createdBank.id).toBeTruthy();

    const persistedBank = await dataSource.getRepository(Bank).findOne({ where: { mfo: '00998' } });
    expect(persistedBank?.name).toBe('Savepoint Recovery Test Bank');
  });

  it('connects RedisService to real Redis 7.4 and guarantees single winner across 10 concurrent setNx calls', async () => {
    const redisCfg = getIntegrationRedisConfig();
    const configService = new ConfigService({
      REDIS_HOST: redisCfg.host,
      REDIS_PORT: String(redisCfg.port),
      REDIS_PASSWORD: redisCfg.password,
    });
    const redisService = new RedisService(configService);
    redisService.onModuleInit();

    try {
      // Wait for real Redis connection ready event (up to 5s)
      const deadline = Date.now() + 5000;
      while (!redisService.getClient() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(redisService.getClient()).not.toBeNull();

      const keyPrefix = `int_test:${Date.now()}`;
      expect(await redisService.set(`${keyPrefix}:str`, 'hello', 30)).toBe('OK');
      expect(await redisService.get(`${keyPrefix}:str`)).toBe('hello');

      expect(await redisService.setJson(`${keyPrefix}:json`, { ok: true, count: 42 }, 30)).toBe(
        'OK',
      );
      expect(
        await redisService.getJson<{ ok: boolean; count: number }>(`${keyPrefix}:json`),
      ).toEqual({ ok: true, count: 42 });

      // 10 parallel atomic NX lock acquisitions -> strictly 1 winner
      const lockKey = `${keyPrefix}:lock`;
      const winners = await Promise.all(
        Array.from({ length: 10 }, (_, idx) => redisService.setNx(lockKey, `worker-${idx}`, 30)),
      );
      expect(winners.filter(Boolean)).toHaveLength(1);

      expect(await redisService.del(`${keyPrefix}:str`)).toBe(1);
      expect(await redisService.del(`${keyPrefix}:json`)).toBe(1);
      expect(await redisService.del(lockKey)).toBe(1);
    } finally {
      await redisService.onModuleDestroy();
    }
  });
});
