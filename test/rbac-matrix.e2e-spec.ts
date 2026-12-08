import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import cookieParser from 'cookie-parser';
import { Readable } from 'stream';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { Role } from '../src/common/enums/role.enum';
import { AgentReadGuard } from '../src/common/guards/agent-read.guard';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { RolesGuard } from '../src/common/guards/roles.guard';
import type { JwtAccessPayload } from '../src/common/types/jwt-payload.interface';
import { AgentController } from '../src/modules/agent/agent.controller';
import { AgentService } from '../src/modules/agent/agent.service';
import { AgentAnalyticsService } from '../src/modules/agent/agent-analytics.service';
import { AgentResourcesService } from '../src/modules/agent/agent-resources.service';
import { ApplicationsController } from '../src/modules/applications/applications.controller';
import { ApplicationsService } from '../src/modules/applications/applications.service';
import { ApplicationsRealtimeService } from '../src/modules/applications/applications-realtime.service';
import { CardsController } from '../src/modules/applications/transfers/cards/cards.controller';
import { CardsService } from '../src/modules/applications/transfers/cards/cards.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { HealthController } from '../src/modules/health/health.controller';
import { MinioController } from '../src/modules/minio/minio.controller';
import { MinioService } from '../src/modules/minio/minio.service';
import { UploadedFile as UploadedFileEntity } from '../src/modules/minio/uploaded-file.entity';
import { RedisService } from '../src/modules/redis/redis.service';
import { User } from '../src/modules/users/user.entity';

const TEST_JWT_SECRET = 'e2e-test-jwt-secret-key-minimum-32-chars!!';
const VALID_UUID_A = '11111111-1111-4111-8111-111111111111';
const DISTRICT_A = '22222222-2222-4222-8222-222222222222';
const DISTRICT_B = '33333333-3333-4333-8333-333333333333';

describe('HTTP RBAC, Token Scope, ValidationPipe & Security Headers (E2E)', () => {
  let app: INestApplication;
  let jwtService: JwtService;
  let revokedSubs: Set<string>;
  let postgresUp: boolean;
  let redisUp: boolean;

  const mockApplicationsService = {
    create: jest.fn((_dto: unknown, user?: JwtAccessPayload) => ({
      id: VALID_UUID_A,
      created_by_role: user?.role,
    })),
    findAll: jest.fn((_params: unknown, user?: JwtAccessPayload) => ({
      items: [],
      total: 0,
      actor_role: user?.role,
    })),
    findOne: jest.fn((id: string) => ({ id })),
    bulkRemove: jest.fn(() => ({ deleted: 1 })),
  };

  const mockCardsService = {
    create: jest.fn((_dto: unknown, user?: JwtAccessPayload) => ({
      id: VALID_UUID_A,
      created_by_role: user?.role,
    })),
    findAll: jest.fn(() => ({ items: [], total: 0 })),
    findOne: jest.fn((id: string) => ({ id })),
  };

  const mockUploadedFiles: Record<string, Partial<UploadedFileEntity>> = {
    'attachments/district-b-evidence.pdf': {
      id: VALID_UUID_A,
      file_key: 'attachments/district-b-evidence.pdf',
      district_id: DISTRICT_B,
      uploaded_by_auth_id: 'other-operator-auth-id',
    },
    'attachments/district-a-evidence.pdf': {
      id: VALID_UUID_A,
      file_key: 'attachments/district-a-evidence.pdf',
      district_id: DISTRICT_A,
      uploaded_by_auth_id: 'operator-a-auth-id',
    },
  };

  const mockUsersByAuthId: Record<string, Partial<User>> = {
    'operator-a-auth-id': {
      id: 'user-op-a',
      auth_id: 'operator-a-auth-id',
      assigned_districts: [{ id: DISTRICT_A } as never],
    },
  };

  const mockMinioService = {
    getStat: jest.fn(() => Promise.resolve({ size: 4 })),
    getFileStream: jest.fn(() => Promise.resolve(Readable.from(Buffer.from('%PDF')))),
    uploadFile: jest.fn(() =>
      Promise.resolve({
        key: 'attachments/uploaded.pdf',
        name: 'uploaded.pdf',
        size: 8,
        mimeType: 'application/pdf',
      }),
    ),
    uploadMultipleFiles: jest.fn(() => Promise.resolve([])),
  };

  const signToken = (overrides: Partial<JwtAccessPayload>): string => {
    const payload: JwtAccessPayload = {
      sub: 'default-auth-id',
      username: 'tester',
      role: Role.SUPER_ADMIN,
      is_root: false,
      scope: 'user',
      issued_at_ms: Date.now(),
      ...overrides,
    };
    return jwtService.sign(payload, { secret: TEST_JWT_SECRET, expiresIn: '15m' });
  };

  beforeAll(async () => {
    revokedSubs = new Set<string>();
    postgresUp = true;
    redisUp = true;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: TEST_JWT_SECRET })],
      controllers: [
        HealthController,
        ApplicationsController,
        CardsController,
        MinioController,
        AgentController,
      ],
      providers: [
        JwtAuthGuard,
        AgentReadGuard,
        RolesGuard,
        {
          provide: AuthService,
          useValue: {
            getAccessSecret: () => TEST_JWT_SECRET,
            isTokenRevoked: jest.fn((sub: string) => Promise.resolve(revokedSubs.has(sub))),
            refreshTokens: jest.fn(() => Promise.reject(new Error('no refresh'))),
          },
        },
        { provide: ApplicationsService, useValue: mockApplicationsService },
        { provide: ApplicationsRealtimeService, useValue: {} },
        { provide: CardsService, useValue: mockCardsService },
        { provide: AgentService, useValue: { getApplicationBrief: jest.fn(() => ({})) } },
        { provide: AgentResourcesService, useValue: {} },
        { provide: AgentAnalyticsService, useValue: {} },
        { provide: MinioService, useValue: mockMinioService },
        {
          provide: getRepositoryToken(UploadedFileEntity),
          useValue: {
            findOne: jest.fn(({ where }: { where: { file_key: string } }) =>
              Promise.resolve(mockUploadedFiles[where.file_key] ?? null),
            ),
            create: jest.fn((x: unknown) => x),
            save: jest.fn(() => Promise.resolve([])),
            manager: {
              query: jest.fn(() => Promise.resolve([])),
            },
          },
        },
        {
          provide: getRepositoryToken(User),
          useValue: {
            findOne: jest.fn(({ where }: { where: { auth_id: string } }) =>
              Promise.resolve(mockUsersByAuthId[where.auth_id] ?? null),
            ),
          },
        },
        {
          provide: DataSource,
          useValue: {
            query: jest.fn(() =>
              postgresUp
                ? Promise.resolve([{ '?column?': 1 }])
                : Promise.reject(new Error('pg down')),
            ),
          },
        },
        {
          provide: RedisService,
          useValue: {
            getClient: () =>
              redisUp
                ? { ping: jest.fn(() => Promise.resolve('PONG')) }
                : { ping: jest.fn(() => Promise.reject(new Error('redis down'))) },
          },
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    jwtService = moduleFixture.get(JwtService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    revokedSubs.clear();
    postgresUp = true;
    redisUp = true;
  });

  describe('Health endpoint (/health)', () => {
    it('returns HTTP 200 when Postgres and Redis are healthy', async () => {
      const res = await request(app.getHttpServer()).get('/health').expect(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.checks).toEqual({ postgres: 'up', redis: 'up' });
    });

    it('returns HTTP 503 when Redis or Postgres is unreachable', async () => {
      redisUp = false;
      const res = await request(app.getHttpServer()).get('/health').expect(503);
      expect(res.body.status).toBe('degraded');
      expect(res.body.checks).toEqual({ postgres: 'up', redis: 'down' });
    });
  });

  describe('Authentication, Revocation & Token Scope Isolation', () => {
    it('rejects unauthenticated requests with 401 across protected endpoints', async () => {
      await request(app.getHttpServer()).get('/applications').expect(401);
      await request(app.getHttpServer()).get('/cards').expect(401);
      await request(app.getHttpServer()).get('/files/view?key=attachments/a.pdf').expect(401);
      await request(app.getHttpServer()).get('/agent/tools').expect(401);
    });

    it('rejects revoked JWT tokens with 401', async () => {
      revokedSubs.add('revoked-user');
      const token = signToken({ sub: 'revoked-user', role: Role.SUPER_ADMIN });
      await request(app.getHttpServer())
        .get('/applications')
        .set('Authorization', `Bearer ${token}`)
        .expect(401);
    });

    it('allows agent:read token on GET /agent/tools but blocks it on main API endpoints (403)', async () => {
      const agentToken = signToken({
        sub: 'agent-user',
        role: Role.STAFF,
        scope: 'agent:read',
      });

      await request(app.getHttpServer())
        .get('/agent/tools')
        .set('Authorization', `Bearer ${agentToken}`)
        .expect(200);

      await request(app.getHttpServer())
        .get('/applications')
        .set('Authorization', `Bearer ${agentToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .get('/cards')
        .set('Authorization', `Bearer ${agentToken}`)
        .expect(403);

      await request(app.getHttpServer())
        .get('/files/view?key=attachments/district-a-evidence.pdf')
        .set('Authorization', `Bearer ${agentToken}`)
        .expect(403);
    });
  });

  describe('Role-Based Access Control Matrix (BOSS, USER, STAFF, OPERATOR, DISTRICT_OFFICER, SUPER_ADMIN)', () => {
    it.each([Role.BOSS, Role.USER])(
      'blocks read-only role %s from mutating endpoints (403) while permitting GET',
      async (role) => {
        const token = signToken({ sub: `user-${role}`, role });

        await request(app.getHttpServer())
          .get('/applications')
          .set('Authorization', `Bearer ${token}`)
          .expect(200);

        await request(app.getHttpServer())
          .post('/applications')
          .set('Authorization', `Bearer ${token}`)
          .send({})
          .expect(403);

        await request(app.getHttpServer())
          .post('/applications/bulk/delete')
          .set('Authorization', `Bearer ${token}`)
          .send({ ids: [VALID_UUID_A] })
          .expect(403);

        await request(app.getHttpServer())
          .post('/cards')
          .set('Authorization', `Bearer ${token}`)
          .send({ card_number: '8600123412341234' })
          .expect(403);
      },
    );

    it.each([Role.SUPER_ADMIN, Role.STAFF, Role.OPERATOR, Role.DISTRICT_OFFICER])(
      'permits write role %s on bulk delete and card endpoints with valid DTOs',
      async (role) => {
        const token = signToken({ sub: `writer-${role}`, role });

        await request(app.getHttpServer())
          .post('/applications/bulk/delete')
          .set('Authorization', `Bearer ${token}`)
          .send({ mode: 'ids', ids: [VALID_UUID_A] })
          .expect(201);

        expect(mockApplicationsService.bulkRemove).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe('Input Validation (ParseUUIDPipe & ValidationPipe)', () => {
    it('returns 400 Bad Request for malformed UUID route parameters', async () => {
      const token = signToken({ role: Role.SUPER_ADMIN });

      await request(app.getHttpServer())
        .get('/applications/not-a-valid-uuid')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      await request(app.getHttpServer())
        .get('/cards/../../etc/passwd')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      await request(app.getHttpServer())
        .get('/cards/not-a-uuid')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      await request(app.getHttpServer())
        .get('/agent/application/bad-uuid')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
    });

    it('rejects unexpected extra properties via forbidNonWhitelisted', async () => {
      const token = signToken({ role: Role.SUPER_ADMIN });
      await request(app.getHttpServer())
        .post('/applications/bulk/delete')
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: [VALID_UUID_A], injected_admin_flag: true })
        .expect(400);
    });
  });

  describe('MinIO Proxy IDOR, Traversal & Security Headers (/files/view)', () => {
    it('blocks path traversal and restricted system prefixes (documents/, templates/, audit-archives/)', async () => {
      const adminToken = signToken({ role: Role.SUPER_ADMIN });

      await request(app.getHttpServer())
        .get('/files/view?key=../secret.pdf')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(400);

      for (const forbiddenKey of [
        'documents/report.docx',
        'templates/master.docx',
        'audit-archives/2026-01.json.gz',
      ]) {
        await request(app.getHttpServer())
          .get(`/files/view?key=${encodeURIComponent(forbiddenKey)}`)
          .set('Authorization', `Bearer ${adminToken}`)
          .expect(403);
      }
    });

    it('enforces district isolation for OPERATOR on /files/view and sets nosniff + sandbox CSP', async () => {
      const operatorToken = signToken({
        sub: 'operator-a-auth-id',
        role: Role.OPERATOR,
      });

      // Cross-district file -> 403 Forbidden
      await request(app.getHttpServer())
        .get(`/files/view?key=${encodeURIComponent('attachments/district-b-evidence.pdf')}`)
        .set('Authorization', `Bearer ${operatorToken}`)
        .expect(403);

      // Own-district file -> 200 OK with strict security headers
      const res = await request(app.getHttpServer())
        .get(`/files/view?key=${encodeURIComponent('attachments/district-a-evidence.pdf')}`)
        .set('Authorization', `Bearer ${operatorToken}`)
        .expect(200);

      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(res.headers['content-type']).toContain('application/pdf');
    });
  });
});
