import { ConflictException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';

import type { CrimeMethod } from '../applications/crimes/methods/crime-method.entity';
import type { Card } from '../applications/transfers/cards/card.entity';
import type { Investigator } from '../detected-crimes/entities/investigator.entity';
import type { PhoneEntity } from '../intelligence/entities/phone.entity';
import { CriminalCasesEnrichmentService } from './criminal-cases-enrichment.service';
import type { CriminalCase } from './entities/criminal-case.entity';
import type { CriminalCaseCard } from './entities/criminal-case-card.entity';
import type { CriminalCasePhone } from './entities/criminal-case-phone.entity';

describe('CriminalCasesEnrichmentService', () => {
  let service: CriminalCasesEnrichmentService;
  let criminalCaseRepo: { count: jest.Mock; find: jest.Mock; save: jest.Mock };
  let cardRepo: { find: jest.Mock };
  let phoneRepo: { find: jest.Mock };
  let crimeMethodRepo: { find: jest.Mock };
  let investigatorRepo: { find: jest.Mock; save: jest.Mock; delete: jest.Mock };
  let txManagerQuery: jest.Mock;
  let dataSource: { query: jest.Mock; transaction: jest.Mock; manager: { query: jest.Mock } };

  beforeEach(() => {
    criminalCaseRepo = {
      count: jest.fn().mockResolvedValue(0),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue([]),
    };
    cardRepo = { find: jest.fn().mockResolvedValue([]) };
    phoneRepo = { find: jest.fn().mockResolvedValue([]) };
    crimeMethodRepo = { find: jest.fn().mockResolvedValue([]) };
    investigatorRepo = {
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn((v: unknown) => Promise.resolve(v)),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    txManagerQuery = jest.fn();
    dataSource = {
      manager: { query: jest.fn().mockResolvedValue([]) },
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn(async (cb: (m: { query: jest.Mock }) => Promise<unknown>) =>
        cb({ query: txManagerQuery }),
      ),
    };

    service = new CriminalCasesEnrichmentService(
      criminalCaseRepo as unknown as Repository<CriminalCase>,
      {} as unknown as Repository<CriminalCaseCard>,
      {} as unknown as Repository<CriminalCasePhone>,
      cardRepo as unknown as Repository<Card>,
      phoneRepo as unknown as Repository<PhoneEntity>,
      crimeMethodRepo as unknown as Repository<CrimeMethod>,
      investigatorRepo as unknown as Repository<Investigator>,
      dataSource as unknown as DataSource,
    );
  });

  it('builds a case-insensitive map of active crime method codes', async () => {
    crimeMethodRepo.find.mockResolvedValueOnce([
      { id: 'm-1', code: '  TELEGRAM_SCAM ' },
      { id: 'm-2', code: '   ' },
      { id: 'm-3', code: 'APK_TROJAN' },
    ]);

    const map = await service.getCrimeMethodCodeMap();
    expect(map.size).toBe(2);
    expect(map.get('telegram_scam')).toBe('m-1');
    expect(map.get('apk_trojan')).toBe('m-3');
  });

  it('upserts cards and phones via ON CONFLICT, upgrades UNKNOWN card role to VICTIM, and skips empty entries', async () => {
    expect(await service.syncCardsAndPhonesForCases([])).toEqual({
      linkedCardsCount: 0,
      linkedPhonesCount: 0,
    });
    expect(dataSource.query).not.toHaveBeenCalled();

    cardRepo.find.mockResolvedValueOnce([{ id: 'card-id-1', card_number: '8600123456789012' }]);
    phoneRepo.find.mockResolvedValueOnce([{ id: 'phone-id-1', phone_number: '998901234567' }]);

    const res = await service.syncCardsAndPhonesForCases([
      {
        criminalCaseId: 'cc-1',
        cards: [
          { cardNumber: '8600123456789012', role: 'UNKNOWN' },
          { cardNumber: '8600123456789012', role: 'VICTIM' },
        ],
        phoneNumbers: ['998901234567', '998901234567'],
      },
    ]);

    expect(res).toEqual({ linkedCardsCount: 1, linkedPhonesCount: 1 });
    // 4 SQL calls: cards upsert, criminal_case_cards upsert, phones upsert, criminal_case_phones upsert
    expect(dataSource.query).toHaveBeenCalledTimes(4);
    // Upgraded role 'VICTIM' should be passed to criminal_case_cards insert
    const ccCardCallArgs = dataSource.query.mock.calls[1] as [string, unknown[]];
    expect(ccCardCallArgs[0]).toContain('ON CONFLICT ("criminal_case_id", "card_id")');
    expect(ccCardCallArgs[1]).toContain('VICTIM');
  });

  it('removes bogus role-only investigators, merges duplicates into canonical record, and normalizes labels', async () => {
    investigatorRepo.find.mockResolvedValueOnce([
      {
        id: 'inv-bogus',
        full_name: 'Surishtiruvchi',
        investigating_organ_id: 'org-1',
        district_id: 'd-1',
      },
      {
        id: 'inv-canon',
        full_name: 'Tergovchi Karimov A.',
        position: null,
        investigating_organ_id: 'org-1',
        district_id: 'd-1',
      },
      {
        id: 'inv-dup',
        full_name: 'Karimov A.',
        position: 'Katta tergovchi',
        investigating_organ_id: 'org-1',
        district_id: 'd-1',
      },
    ]);

    const res = await service.cleanInvestigators();
    expect(res.removedBogusCount).toBe(1);
    expect(res.cleanedCount).toBe(2);

    // Bogus record nullified on criminal_cases + detected_crimes and deleted
    expect(investigatorRepo.delete).toHaveBeenCalledWith('inv-bogus');
    // Duplicate reassigned to inv-canon and deleted
    expect(investigatorRepo.delete).toHaveBeenCalledWith('inv-dup');
    expect(dataSource.query).toHaveBeenCalledWith(
      expect.stringContaining(
        'UPDATE "criminal_cases" SET "investigator_id" = $1 WHERE "investigator_id" = $2',
      ),
      ['inv-canon', 'inv-dup'],
    );
  });

  it('resets and recalculates copy-paste data quality warnings inside a single transaction', async () => {
    txManagerQuery
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([{ id: 'cc-1' }, { id: 'cc-2' }, { id: 'cc-3' }]);

    const flaggedCount = await service.refreshDataQualityWarnings();
    expect(flaggedCount).toBe(3);
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(txManagerQuery).toHaveBeenCalledTimes(2);
    expect(String(txManagerQuery.mock.calls[1][0])).toContain('HAVING COUNT(DISTINCT cc.id) >= 3');
  });

  it('reanalyze re-resolves victim citizen when parsed victim changed', async () => {
    const manager = {
      createQueryBuilder: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      }),
    };
    (criminalCaseRepo as unknown as { manager: unknown }).manager = manager;
    criminalCaseRepo.count.mockResolvedValue(1);
    const cc = {
      id: 'cc-1',
      fabula: 'фуқаро Каримов Азиз Баходирович 14.09.1990 йилда туғилган, ва бошқа',
      victim_full_name: 'Eski Nom Boshqa',
      victim_birth_date: '1980-01-01',
      victim_citizen_id: 'old-citizen',
      previous_case_numbers: [],
    };
    criminalCaseRepo.find.mockResolvedValueOnce([cc]).mockResolvedValue([]);
    txManagerQuery.mockResolvedValue([]);

    await service.reanalyzeAll();

    expect(cc.victim_full_name).not.toBe('Eski Nom Boshqa');
    expect(manager.createQueryBuilder).toHaveBeenCalled();
    expect(cc.victim_citizen_id).toBeNull();
  });

  it('prevents concurrent reanalyzeAll runs with ConflictException and releases lock in finally', async () => {
    let releaseFirst!: () => void;
    investigatorRepo.find.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFirst = () => resolve([]);
        }),
    );
    txManagerQuery.mockResolvedValue([]);

    const firstRun = service.reanalyzeAll();
    await expect(service.reanalyzeAll()).rejects.toThrow(ConflictException);

    releaseFirst();
    const summary = await firstRun;
    expect(summary.totalAnalyzed).toBe(0);

    // Lock released -> subsequent run succeeds
    investigatorRepo.find.mockResolvedValueOnce([]);
    const secondSummary = await service.reanalyzeAll();
    expect(secondSummary.totalAnalyzed).toBe(0);
  });
});
