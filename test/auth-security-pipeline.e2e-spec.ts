import {
  Body,
  Controller,
  Get,
  type INestApplication,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import request from 'supertest';

import { Roles } from '../src/common/decorators/roles.decorator';
import { Role } from '../src/common/enums/role.enum';
import { AppThrottlerGuard } from '../src/common/guards/app-throttler.guard';
import { JwtAuthGuard } from '../src/common/guards/jwt-auth.guard';
import { RolesGuard } from '../src/common/guards/roles.guard';
import { LatinNormalizePipe } from '../src/common/pipes/latin-normalize.pipe';
import { AuditInterceptor } from '../src/modules/audit/audit.interceptor';
import { AuditService } from '../src/modules/audit/audit.service';
import { IpBlockMiddleware } from '../src/modules/audit/ip-block.middleware';
import { SecurityExceptionFilter } from '../src/modules/audit/security-exception.filter';
import { AuthService } from '../src/modules/auth/auth.service';

const TEST_SECRET = 'security_pipeline_e2e_jwt_secret_key_0123456789';

@Controller('applications')
@UseGuards(JwtAuthGuard, RolesGuard)
class PipelineTestController {
  @Get('protected')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  getProtected() {
    return { ok: true };
  }

  @Post('submit')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN, Role.STAFF)
  submit(@Body() body: Record<string, unknown>) {
    return { received: body };
  }
}

describe('HTTP Security Pipeline (E2E)', () => {
  let app: INestApplication;
  let jwtService: JwtService;
  let isIpBlockedMock: jest.Mock<Promise<boolean>, [string]>;
  let auditLogMock: jest.Mock<Promise<void>, [Record<string, unknown>]>;
  let recordTrafficMock: jest.Mock<Promise<void>, [string, string, string, number]>;

  beforeAll(async () => {
    isIpBlockedMock = jest.fn().mockResolvedValue(false);
    auditLogMock = jest.fn().mockResolvedValue(undefined);
    recordTrafficMock = jest.fn().mockResolvedValue(undefined);

    const auditServiceStub = {
      isIpBlocked: isIpBlockedMock,
      log: auditLogMock,
      recordTraffic: recordTrafficMock,
    };

    const configStub = {
      get: (key: string, fallback?: string) => {
        if (key === 'JWT_ACCESS_SECRET') return TEST_SECRET;
        return fallback;
      },
    };

    const authServiceStub = {
      getAccessSecret: () => TEST_SECRET,
      isTokenRevoked: jest.fn().mockResolvedValue(false),
      refreshTokens: jest.fn(),
    };

    @Module({
      imports: [
        JwtModule.register({ secret: TEST_SECRET }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 4 }]),
      ],
      controllers: [PipelineTestController],
      providers: [
        { provide: ConfigService, useValue: configStub },
        { provide: AuthService, useValue: authServiceStub },
        { provide: AuditService, useValue: auditServiceStub },
        { provide: APP_GUARD, useClass: AppThrottlerGuard },
        { provide: APP_FILTER, useClass: SecurityExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
      ],
    })
    class PipelineTestModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(IpBlockMiddleware).forRoutes('*');
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [PipelineTestModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new LatinNormalizePipe());
    await app.init();

    jwtService = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    isIpBlockedMock.mockReset().mockResolvedValue(false);
    auditLogMock.mockClear();
    recordTrafficMock.mockClear();
  });

  const signToken = (sub: string, role: Role, username = 'tester') =>
    jwtService.sign({
      sub,
      username,
      role,
      is_root: role === Role.SUPER_ADMIN,
      scope: 'user',
      issued_at_ms: Date.now(),
    });

  it('blocks blacklisted IP addresses at IpBlockMiddleware with 403 and records traffic', async () => {
    isIpBlockedMock.mockResolvedValueOnce(true);

    const res = await request(app.getHttpServer()).get('/applications/protected').expect(403);
    expect(String(res.body.message)).toContain('bloklangan');
    expect(recordTrafficMock).toHaveBeenCalledWith(
      expect.any(String),
      'GET',
      '/applications/protected',
      403,
    );
  });

  it('captures guard-level 401 and 403 errors via SecurityExceptionFilter and writes audit logs', async () => {
    // 401 Unauthorized (missing JWT)
    await request(app.getHttpServer()).get('/applications/protected').expect(401);
    expect(auditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ACCESS_DENIED',
        status_code: 401,
        severity: 'WARNING',
        is_success: false,
      }),
    );

    auditLogMock.mockClear();

    // 403 Forbidden (role mismatch)
    const userToken = signToken('u-role-403', Role.USER, 'readonly_user');
    await request(app.getHttpServer())
      .get('/applications/protected')
      .set('Authorization', `Bearer ${userToken}`)
      .expect(403);
    expect(auditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ACCESS_DENIED',
        status_code: 403,
        severity: 'CRITICAL',
        username: 'readonly_user',
      }),
    );
  });

  it('normalizes Cyrillic input via LatinNormalizePipe and redacts sensitive PII in AuditInterceptor', async () => {
    const adminToken = signToken('u-audit-post', Role.ADMIN, 'admin_audit');

    const res = await request(app.getHttpServer())
      .post('/applications/submit')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        full_name: 'Ғуломов Сардор',
        password: 'SuperSecretPassword!',
        passport: 'AB1234567',
        pinfl: '31001901234567',
        card_number: '8600123456789012',
        note: 'Қарши шаҳар',
      })
      .expect(201);

    // LatinNormalizePipe normalized Cyrillic -> Uzbek Latin
    expect(res.body.received.full_name).toBe("G'ulomov Sardor");
    expect(res.body.received.note).toBe('Qarshi shahar');

    // AuditInterceptor recorded mutation AND redacted all sensitive fields
    expect(auditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'application',
        username: 'admin_audit',
        is_success: true,
        details: expect.objectContaining({
          password: '[REDACTED]',
          passport: '[REDACTED]',
          pinfl: '[REDACTED]',
          card_number: '[REDACTED]',
        }),
      }),
    );
  });

  it('enforces per-user rate limit via AppThrottlerGuard (429) and audits RATE_LIMIT_BLOCKED', async () => {
    const throttleToken = signToken('u-throttle-1', Role.ADMIN, 'fast_user');

    // Limit is 4 requests per 60s -> first 4 succeed, 5th returns 429
    for (let i = 0; i < 4; i++) {
      await request(app.getHttpServer())
        .get('/applications/protected')
        .set('Authorization', `Bearer ${throttleToken}`)
        .expect(200);
    }

    auditLogMock.mockClear();
    const res429 = await request(app.getHttpServer())
      .get('/applications/protected')
      .set('Authorization', `Bearer ${throttleToken}`)
      .expect(429);

    expect(String(res429.body.message)).toContain('so‘rov');
    expect(auditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'RATE_LIMIT_BLOCKED',
        status_code: 429,
        severity: 'WARNING',
      }),
    );
  });
});
