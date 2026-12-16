import { BadRequestException } from '@nestjs/common';

import { Role } from '../../common/enums/role.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import type { ApplicationsService } from '../applications/applications.service';
import type { ApplicationsReportsService } from '../applications/reports/applications-reports.service';
import type { AuditService } from '../audit/audit.service';
import type { CriminalCasesService } from '../criminal-cases/criminal-cases.service';
import type { IntelligenceService } from '../intelligence/intelligence.service';
import { AgentService } from './agent.service';
import { agentPeriodLabel } from './agent-period.util';

describe('AgentService', () => {
  const user: JwtAccessPayload = {
    sub: 'auth-1',
    username: 'officer1',
    role: Role.DISTRICT_OFFICER,
    is_root: false,
    scope: 'agent:read',
  };

  const applicationsService = {
    getStatistics: jest.fn(),
    getSlaOverview: jest.fn(),
    findOne: jest.fn(),
    getRelations: jest.fn(),
  };
  const reportsService = {
    getOperationalMatrix: jest.fn(),
  };
  const intelligenceService = {
    globalSearch: jest.fn(),
    getCardDossier: jest.fn(),
    getCitizenDossier: jest.fn(),
    getPhoneDossier: jest.fn(),
    getIdentifierDossier: jest.fn(),
  };
  const criminalCasesService = {
    getStats: jest.fn(),
  };
  const auditService = {
    getStats: jest.fn(),
    getTrafficOverview: jest.fn(),
  };

  let service: AgentService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AgentService(
      applicationsService as unknown as ApplicationsService,
      reportsService as unknown as ApplicationsReportsService,
      intelligenceService as unknown as IntelligenceService,
      criminalCasesService as unknown as CriminalCasesService,
      auditService as unknown as AuditService,
    );
  });

  it('returns compact overview KPIs and passes currentUser for district-scope enforcement', async () => {
    applicationsService.getStatistics.mockResolvedValue({
      summary: {
        totalApplications: 42,
        newApplications: 5,
        inProgressApplications: 20,
        resolvedApplications: 15,
        rejectedApplications: 2,
        resolutionRate: 35.7,
        totalLoss: 125_000_000,
        comparison: { totalPercentChange: 12.5 },
      },
      byDistrict: [{ id: 'd-1', name: 'Qarshi sh.', count: 18, totalLoss: 55_000_000 }],
      byCrime: [{ article: '168-modda', count: 30 }],
    });

    const res = await service.getOverview('month', user);
    expect(applicationsService.getStatistics).toHaveBeenCalledWith(
      'month',
      undefined,
      undefined,
      user,
    );
    expect(res.topic).toContain(agentPeriodLabel('month'));
    expect(res.kpis).toHaveLength(4);
    expect(res.kpis[0].value).toBe('42');
    expect(res.links.some((l) => l.route.includes('district_id=d-1'))).toBe(true);
    expect(res.facts.totalApplications).toBe(42);
  });

  it('passes a custom date range to statistics and labels it', async () => {
    applicationsService.getStatistics.mockResolvedValue({
      summary: { totalApplications: 7, totalLoss: 0 },
      byDistrict: [],
      byCrime: [],
    });
    const res = await service.getOverview('month', user, {
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
    });
    expect(applicationsService.getStatistics).toHaveBeenCalledWith(
      'custom',
      '2026-01-01',
      '2026-01-31',
      user,
    );
    expect(res.topic).toContain('2026-yil yanvar');
    expect(res.facts.date_from).toBe('2026-01-01');
    expect(res.facts.date_to).toBe('2026-01-31');
  });

  it('resolves card dossier in one call via getEntityBriefByQuery', async () => {
    intelligenceService.globalSearch.mockResolvedValue({
      totalCount: 1,
      items: [{ id: 'card-1', category: 'cards', title: '8600 1234 5678 9012' }],
    });
    intelligenceService.getCardDossier.mockResolvedValue({
      entityType: 'card',
      card: { card_number: '8600 1234 5678 9012', full_name: 'ALIYEV VALI' },
      citizen: null,
      multiHopChains: [{ id: 'c1' }],
      criminalCases: [{ id: 'cc1' }],
      stats: {
        totalApplications: 6,
        suspectOrDropperAppsCount: 5,
        victimAppsCount: 1,
        totalLossInLinkedApps: 45_000_000,
        totalIncomingAmount: 45_000_000,
        totalOutgoingAmount: 10_000_000,
        transactionsCount: 7,
        riskLevel: 'HIGH',
        riskLabel: 'Yuqori',
        riskScore: 82,
        byDistrict: [{ name: 'Qarshi sh.', count: 4 }],
      },
    });

    const res = await service.getEntityBriefByQuery('8600123456789012', user);
    expect(intelligenceService.globalSearch).toHaveBeenCalledWith(
      '8600123456789012',
      undefined,
      8,
      user,
    );
    expect(intelligenceService.getCardDossier).toHaveBeenCalledWith('card-1', user);
    expect(res.topic).toContain('8600 1234 5678 9012');
    expect(res.links[0].route).toBe('/cards/card-1');
    expect(res.facts.riskScore).toBe(82);
  });

  it('rejects unknown entity types in getEntityBriefById', async () => {
    await expect(service.getEntityBriefById('unknown_type', 'id-1', user)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('returns compact audit summary', async () => {
    auditService.getStats.mockResolvedValue({
      today_count: 150,
      failed_auth_24h: 2,
      critical_24h: 0,
      exports_24h: 4,
      deletes_24h: 1,
    });
    auditService.getTrafficOverview.mockResolvedValue({
      blocked_ips: [{ ip: '1.2.3.4' }],
      crowdsec: { connected: true, decisions: [] },
    });

    const res = await service.getAuditSummary();
    expect(res.topic).toContain('Audit');
    expect(res.kpis[0].value).toBe('150');
    expect(res.facts.blockedIpsCount).toBe(1);
  });

  it('instantLookup targets cards table directly for 16-digit card numbers', async () => {
    intelligenceService.globalSearch.mockResolvedValueOnce({
      items: [{ id: 'card-7', category: 'cards', title: '8600 1111 2222 3333' }],
      totalCount: 1,
    });
    intelligenceService.getCardDossier.mockResolvedValueOnce({
      entityType: 'card',
      card: { card_number: '8600 1111 2222 3333', full_name: 'KARIMOV S.' },
      citizen: null,
      multiHopChains: [],
      criminalCases: [],
      stats: {
        totalApplications: 2,
        suspectOrDropperAppsCount: 2,
        victimAppsCount: 0,
        totalLossInLinkedApps: 5_000_000,
        totalIncomingAmount: 5_000_000,
        totalOutgoingAmount: 0,
        transactionsCount: 2,
        riskLevel: 'MEDIUM',
        riskLabel: 'O‘rtacha',
        riskScore: 64,
        byDistrict: [],
      },
    });

    const res = await service.instantLookup('8600 1111 2222 3333', user);
    expect(intelligenceService.globalSearch).toHaveBeenCalledWith(
      '8600111122223333',
      'cards',
      5,
      user,
    );
    expect(res.facts.instant).toBe(true);
    expect(res.facts.lookup_kind).toBe('cards');
    expect(res.links[0].route).toBe('/cards/card-7');
  });

  it('instantLookup detects phone numbers and falls back to broad search when empty', async () => {
    intelligenceService.globalSearch
      .mockResolvedValueOnce({ items: [], totalCount: 0 })
      .mockResolvedValueOnce({
        items: [
          {
            id: 'app-5',
            category: 'applications',
            title: 'Ariza #501',
            subtitle: '+998901234567',
            targetRoute: '/applications/app-5',
          },
        ],
        totalCount: 1,
      });

    const res = await service.instantLookup('+998 90 123-45-67', user);
    expect(intelligenceService.globalSearch).toHaveBeenNthCalledWith(
      1,
      '998901234567',
      'phones',
      5,
      user,
    );
    expect(intelligenceService.globalSearch).toHaveBeenNthCalledWith(
      2,
      '+998 90 123-45-67',
      undefined,
      8,
      user,
    );
    expect(res.facts.instant).toBe(true);
    expect(res.links[0].route).toBe('/applications/app-5');
  });
  describe('getApplicationBrief fraudster card', () => {
    const base = {
      application_number: 'A-1',
      citizen: { full_name: 'Ali Valiyev' },
      district: { name: 'Chilonzor' },
      description: 'fabula',
    };

    it('lists receiver card, other-application count, link and summary', async () => {
      applicationsService.findOne.mockResolvedValue({
        ...base,
        transfer: {
          amount: 1000,
          receiver_card: {
            id: 'card-1',
            card_number: '8600123412341234',
            full_name: 'Ism Familiya',
            bank: { name: 'Xalq banki' },
          },
        },
      });
      applicationsService.getRelations.mockResolvedValue({
        stats: { total_linked_applications: 2, total_linked_loss: 5000, current_app_loss: 1000 },
        card_relations: [
          { card: { id: 'card-1' }, linked_applications: [{ id: 'x1' }, { id: 'x2' }] },
        ],
      });
      const res = await service.getApplicationBrief('app-1', user);
      expect(res.highlights).toContain(
        'Firibgar kartasi: 8600123412341234 (Ism Familiya, Xalq banki). Shu karta yana 2 ta boshqa arizada uchraydi.',
      );
      expect(res.summary).toContain(' Firibgar kartasi: 8600123412341234 (Ism Familiya).');
      expect(res.links.some((l) => l.route === '/cards/card-1')).toBe(true);
      expect(res.facts.fraudsterCards).toEqual([
        {
          id: 'card-1',
          cardNumber: '8600123412341234',
          holder: 'Ism Familiya',
          bank: 'Xalq banki',
          otherApplications: 2,
        },
      ]);
    });

    it('reports missing fraudster card', async () => {
      applicationsService.findOne.mockResolvedValue({ ...base, transfer: null });
      applicationsService.getRelations.mockResolvedValue(null);
      const res = await service.getApplicationBrief('app-2', user);
      expect(res.highlights).toContain('Firibgar kartasi kiritilmagan.');
      expect(res.summary).toContain('Firibgar kartasi kiritilmagan.');
      expect(res.facts.fraudsterCards).toEqual([]);
    });
  });
});
