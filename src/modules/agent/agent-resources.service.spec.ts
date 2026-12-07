import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { IntelligenceService } from '../intelligence/intelligence.service';
import type { User } from '../users/user.entity';
import { AgentResourcesService } from './agent-resources.service';
import { AGENT_REFERENCE_TYPES, AGENT_TOOLS_CATALOG } from './agent-tools.catalog';

function createMockQb(rows: unknown[] = [], total = rows.length) {
  const qb = {
    leftJoin: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([rows, total]),
  };
  return qb;
}

describe('AgentResourcesService', () => {
  const districtOfficer: JwtAccessPayload = {
    sub: 'auth-officer',
    username: 'officer1',
    role: Role.DISTRICT_OFFICER,
    is_root: false,
    scope: 'agent:read',
  };

  const bossUser: JwtAccessPayload = {
    sub: 'auth-boss',
    username: 'boss1',
    role: Role.BOSS,
    is_root: false,
    scope: 'agent:read',
  };

  const userRepo = {
    findOne: jest.fn(),
  };
  const intelligenceService = {
    getCitizenDossier: jest.fn(),
    getCardDossier: jest.fn(),
    getPhoneDossier: jest.fn(),
    getIdentifierDossier: jest.fn(),
  };

  let mockRepo: { createQueryBuilder: jest.Mock; findOne: jest.Mock; find: jest.Mock };
  let dataSource: { getRepository: jest.Mock };
  let service: AgentResourcesService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockRepo = {
      createQueryBuilder: jest.fn(),
      findOne: jest.fn(),
      find: jest.fn(),
    };
    dataSource = {
      getRepository: jest.fn().mockReturnValue(mockRepo),
    };
    service = new AgentResourcesService(
      dataSource as unknown as DataSource,
      userRepo as unknown as Repository<User>,
      intelligenceService as unknown as IntelligenceService,
    );
  });

  it('enforces district-scope filtering on findAllApplications for DISTRICT_OFFICER', async () => {
    userRepo.findOne.mockResolvedValue({
      auth_id: 'auth-officer',
      assigned_districts: [{ id: 'dist-1' }],
    });
    const qb = createMockQb([
      {
        id: 'app-1',
        application_number: '101/2026',
        created_at: new Date('2026-12-01T00:00:00Z'),
        deadline_at: null,
        status: 'IN_PROGRESS',
        application_status: { name: 'Jarayonda' },
        citizen_id: 'cit-1',
        citizen: { full_name: 'ALIYEV VALI' },
        district_id: 'dist-1',
        district: { name: 'Qarshi sh.' },
        crime_id: 'cr-1',
        crime: { article: '168-modda' },
        crime_method: { name: 'Telegram firibgarlik' },
        source: { name: '102' },
        transfer: { amount: 55_000_000, currency: 'UZS', payment_provider: { name: 'Click' } },
        criminal_case_id: null,
        description: 'Qisqa fabula matni',
      },
    ]);
    mockRepo.createQueryBuilder.mockReturnValue(qb);

    const res = await service.findAllApplications(
      { district_id: 'dist-1', min_loss: 50_000_000, unresolved_only: true },
      districtOfficer,
    );

    expect(res.resource).toBe('applications');
    expect(res.total).toBe(1);
    expect(res.items[0].route).toBe('/applications/app-1');
    expect(res.items[0].loss_amount).toBe(55_000_000);
    expect(qb.andWhere).toHaveBeenCalledWith('a.district_id IN (:...allowedDistricts)', {
      allowedDistricts: ['dist-1'],
    });
    expect(qb.andWhere).toHaveBeenCalledWith('COALESCE(transfer.amount, 0) >= :minLoss', {
      minLoss: 50_000_000,
    });
  });

  it('returns empty list immediately when DISTRICT_OFFICER has no assigned districts', async () => {
    userRepo.findOne.mockResolvedValue({ auth_id: 'auth-officer', assigned_districts: [] });

    const res = await service.findAllApplications({}, districtOfficer);
    expect(res.total).toBe(0);
    expect(res.items).toEqual([]);
    expect(dataSource.getRepository).not.toHaveBeenCalled();
  });

  it('blocks cross-district findOneApplication with ForbiddenException', async () => {
    userRepo.findOne.mockResolvedValue({
      auth_id: 'auth-officer',
      assigned_districts: [{ id: 'dist-1' }],
    });
    mockRepo.findOne.mockResolvedValue({
      id: 'app-other',
      district_id: 'dist-999',
      is_deleted: false,
    });

    await expect(service.findOneApplication('app-other', districtOfficer)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('throws NotFoundException when application does not exist', async () => {
    mockRepo.findOne.mockResolvedValue(null);
    await expect(service.findOneApplication('missing-id', bossUser)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('resolves reference lookups (districts, crimes) and rejects unknown reference types', async () => {
    const qb = createMockQb([{ id: 'd-1', name: 'Qarshi sh.' }], 1);
    mockRepo.createQueryBuilder.mockReturnValue(qb);

    const distRes = await service.lookupReference('districts', { search: 'Qarshi' }, bossUser);
    expect(distRes.type).toBe('districts');
    expect(distRes.items[0]).toEqual({ id: 'd-1', name: 'Qarshi sh.' });

    await expect(service.lookupReference('passwords', {}, bossUser)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('exposes complete read-only tools catalog for multi-step agent chaining', () => {
    expect(AGENT_REFERENCE_TYPES).toContain('districts');
    expect(AGENT_REFERENCE_TYPES).toContain('payment-providers');
    expect(AGENT_TOOLS_CATALOG.every((t) => t.method === 'GET')).toBe(true);
    expect(AGENT_TOOLS_CATALOG.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        'lookup_reference',
        'list_applications',
        'get_application',
        'list_citizens',
        'list_cards',
        'list_transfers',
        'list_criminal_cases',
        'list_detected_crimes',
        'list_phones',
        'list_identifiers',
      ]),
    );
  });
});
