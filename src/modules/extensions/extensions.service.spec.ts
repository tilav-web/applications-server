import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Global,
  Module,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';

import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { SystemSetting } from '../audit/system-setting.entity';
import { Auth } from '../auth/auth.entity';
import { RedisService } from '../redis/redis.service';
import { User } from '../users/user.entity';
import { Extension } from './extension.entity';
import { ExtensionsController } from './extensions.controller';
import { ExtensionsModule } from './extensions.module';
import { ExtensionsService } from './extensions.service';
import { UserExtension } from './user-extension.entity';

function makeExtension(overrides: Partial<Extension> = {}): Extension {
  return {
    id: 'ext-1',
    code: 'local_voice_bridge',
    name: 'Ovozli yozish (Local Voice Bridge)',
    description: 'Voice helper',
    kind: 'local_bridge',
    version: '0.1.0',
    download_url: '/downloads/local-voice-bridge.exe',
    is_globally_enabled: true,
    allowed_roles: Object.values(Role),
    default_config: { port: 18490, lang: 'uz-Latn' },
    config_schema: [
      {
        key: 'lang',
        label: 'Nutq tili va alifbo',
        type: 'select',
        options: [
          { value: 'uz-Latn', label: "O'zbekcha (Lotin)" },
          { value: 'uz-Latin-Russian', label: "O'zbekcha + Ruscha (Aralash)" },
          { value: 'uz-Cyrl', label: "O'zbekcha (Kirill)" },
          { value: 'en', label: 'Inglizcha (English)' },
        ],
      },
      {
        key: 'port',
        label: 'Lokal port',
        type: 'number',
        min: 1024,
        max: 65535,
      },
    ],
    sort_order: 10,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  } as Extension;
}

describe('ExtensionsService', () => {
  const createService = () => {
    const extensionRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn((v: Record<string, unknown>) => v),
      save: jest.fn((v: Record<string, unknown>) => Promise.resolve(v)),
    };
    const userExtensionRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn((v: Record<string, unknown>) => ({ id: 'ue-1', ...v })),
      save: jest.fn((v: Record<string, unknown>) => Promise.resolve(v)),
    };
    const userRepo = {
      findOne: jest.fn(),
    };

    const service = new ExtensionsService(
      extensionRepo as never,
      userExtensionRepo as never,
      userRepo as never,
    );

    return { service, extensionRepo, userExtensionRepo, userRepo };
  };

  it('moves an existing agent extension version forward on seed, never backward', async () => {
    const { service, extensionRepo } = createService();
    const older = makeExtension({ version: '0.4.0' });
    extensionRepo.findOne.mockResolvedValueOnce(older);
    await service.ensureDefaultExtensions();
    expect(extensionRepo.save).toHaveBeenCalledWith(expect.objectContaining({ version: '0.4.14' }));

    extensionRepo.save.mockClear();
    const newer = makeExtension({ version: '9.0.0' });
    extensionRepo.findOne.mockResolvedValueOnce(newer);
    await service.ensureDefaultExtensions();
    expect(extensionRepo.save).not.toHaveBeenCalled();
    expect(newer.version).toBe('9.0.0');
  });

  it('returns only extensions allowed for the user role and merges user config', async () => {
    const { service, extensionRepo, userExtensionRepo, userRepo } = createService();
    const voiceExt = makeExtension();
    const restrictedExt = makeExtension({
      id: 'ext-2',
      code: 'admin_scanner',
      allowed_roles: [Role.SUPER_ADMIN],
    });

    extensionRepo.find.mockResolvedValue([voiceExt, restrictedExt]);
    userRepo.findOne.mockResolvedValue({ id: 'user-1', auth_id: 'auth-1' });
    userExtensionRepo.find.mockResolvedValue([
      {
        id: 'ue-1',
        user_id: 'user-1',
        extension_id: 'ext-1',
        is_enabled: true,
        user_config: { lang: 'uz-Latin-Russian' },
      },
    ]);

    const res = await service.getMyExtensions('auth-1', Role.BOSS);
    expect(res).toHaveLength(1);
    expect(res[0].code).toBe('local_voice_bridge');
    expect(res[0].kind).toBe('local_bridge');
    expect(res[0].config_schema).toHaveLength(2);
    expect(res[0].is_enabled).toBe(true);
    expect(res[0].effective_config).toEqual({ port: 18490, lang: 'uz-Latin-Russian' });
  });

  it('rejects updateMyExtension when user role is not allowed', async () => {
    const { service, extensionRepo, userRepo } = createService();
    extensionRepo.findOne.mockResolvedValue(
      makeExtension({ allowed_roles: [Role.SUPER_ADMIN, Role.STAFF] }),
    );
    userRepo.findOne.mockResolvedValue({ id: 'user-1', auth_id: 'auth-1' });

    await expect(
      service.updateMyExtension('auth-1', Role.BOSS, 'local_voice_bridge', { is_enabled: true }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws NotFoundException for unknown extension code', async () => {
    const { service, extensionRepo, userRepo } = createService();
    extensionRepo.findOne.mockResolvedValue(null);
    userRepo.findOne.mockResolvedValue({ id: 'user-1', auth_id: 'auth-1' });

    await expect(
      service.updateMyExtension('auth-1', Role.STAFF, 'missing_ext', { is_enabled: true }),
    ).rejects.toThrow(NotFoundException);
  });

  it('sanitizes user_config dynamically using config_schema and strips secrets/out-of-range values', async () => {
    const { service, extensionRepo, userExtensionRepo, userRepo } = createService();
    const pdfExt = makeExtension({
      id: 'ext-pdf',
      code: 'pdf_transfer_parser',
      name: 'PDF O‘tkazma Analizatori',
      kind: 'server_tool',
      default_config: { auto_create_cards: false, max_pages: 50 },
      config_schema: [
        { key: 'auto_create_cards', label: 'Kartalarni avto-yaratish', type: 'boolean' },
        { key: 'max_pages', label: 'Maksimal sahifa', type: 'number', min: 1, max: 200 },
      ],
    });
    extensionRepo.findOne.mockResolvedValue(pdfExt);
    userRepo.findOne.mockResolvedValue({ id: 'user-1', auth_id: 'auth-1' });
    userExtensionRepo.findOne.mockResolvedValue(null);

    const res = await service.updateMyExtension('auth-1', Role.STAFF, 'pdf_transfer_parser', {
      is_enabled: true,
      user_config: {
        auto_create_cards: true,
        max_pages: 100,
        auth_token: 'secret-should-not-persist',
        unknown_key: 'strip-me',
      },
    });

    expect(res.is_enabled).toBe(true);
    expect(res.user_config).toEqual({ auto_create_cards: true, max_pages: 100 });
    expect(res.effective_config).toEqual({ auto_create_cards: true, max_pages: 100 });
  });

  it('creates a new extension via adminCreateExtension and rejects duplicate code', async () => {
    const { service, extensionRepo } = createService();
    extensionRepo.findOne.mockResolvedValueOnce(null);

    const created = await service.adminCreateExtension({
      code: 'pdf_transfer_parser',
      name: 'PDF Analizator',
      kind: 'server_tool',
      allowed_roles: [Role.SUPER_ADMIN, Role.STAFF],
      default_config: { auto_match_cards: true },
    });

    expect(created.code).toBe('pdf_transfer_parser');
    expect(created.kind).toBe('server_tool');

    extensionRepo.findOne.mockResolvedValueOnce(created);
    await expect(
      service.adminCreateExtension({
        code: 'pdf_transfer_parser',
        name: 'Duplicate',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('allows admin to update allowed_roles and global flag', async () => {
    const { service, extensionRepo } = createService();
    const ext = makeExtension();
    extensionRepo.findOne.mockResolvedValue(ext);

    const updated = await service.adminUpdateExtension('local_voice_bridge', {
      is_globally_enabled: false,
      allowed_roles: [Role.SUPER_ADMIN, Role.STAFF],
    });

    expect(updated.is_globally_enabled).toBe(false);
    expect(updated.allowed_roles).toEqual([Role.SUPER_ADMIN, Role.STAFF]);
  });

  it('compiles ExtensionsModule DI graph including JwtAuthGuard and AuthService', async () => {
    const mockRepo = { find: jest.fn(), findOne: jest.fn(), create: jest.fn(), save: jest.fn() };

    @Global()
    @Module({
      providers: [
        {
          provide: RedisService,
          useValue: { get: jest.fn(), set: jest.fn(), del: jest.fn() },
        },
      ],
      exports: [RedisService],
    })
    class MockGlobalRedisModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [MockGlobalRedisModule, ExtensionsModule],
    })
      .overrideProvider(getRepositoryToken(Extension))
      .useValue(mockRepo)
      .overrideProvider(getRepositoryToken(UserExtension))
      .useValue(mockRepo)
      .overrideProvider(getRepositoryToken(User))
      .useValue(mockRepo)
      .overrideProvider(getRepositoryToken(Auth))
      .useValue(mockRepo)
      .overrideProvider(getRepositoryToken(SystemSetting))
      .useValue(mockRepo)
      .compile();

    expect(moduleRef.get(ExtensionsController)).toBeDefined();
    expect(moduleRef.get(ExtensionsService)).toBeDefined();
    expect(moduleRef.get(JwtAuthGuard)).toBeDefined();
    await moduleRef.close();
  });

  it('returns public release metadata with models catalog without sensitive fields and hides non-bridge tools', async () => {
    const { service, extensionRepo } = createService();
    extensionRepo.findOne.mockResolvedValueOnce(
      makeExtension({ version: '0.2.0', download_url: '/downloads/applications-agent.exe' }),
    );

    const release = await service.getPublicRelease('local_voice_bridge');
    expect(release.code).toBe('local_voice_bridge');
    expect(release.name).toBe('Ovozli yozish (Local Voice Bridge)');
    expect(release.version).toBe('0.2.0');
    expect(release.download_url).toBe('/downloads/applications-agent.exe');
    expect(release.is_globally_enabled).toBe(true);
    expect(release).toHaveProperty('sha256');
    expect(release.models).toBeDefined();
    expect(release.models?.map((m) => m.id)).toEqual([
      'silero_vad',
      'tinypar',
      'uz',
      'en-ru-uk',
      'llama_server_cpu',
      'llama_server_cuda',
      'e_cyber_qwen3_4b',
      'qwen3_4b',
      'qwen3_8b',
      'gemma3_4b',
      'qwen25_1_5b',
      'qwen25_7b',
      'tts_uz',
      'onnxruntime',
    ]);
    expect(release.models?.find((m) => m.id === 'uz')?.download_url).toBe(
      '/downloads/models/uz.tzf.gz',
    );
    expect(extensionRepo.findOne).toHaveBeenCalledWith({
      where: { code: 'local_voice_bridge', kind: 'local_bridge' },
    });

    // Supports applications_agent alias
    extensionRepo.findOne.mockResolvedValueOnce(
      makeExtension({ version: '0.2.0', download_url: '/downloads/applications-agent.exe' }),
    );
    const aliased = await service.getPublicRelease('applications_agent');
    expect(aliased.code).toBe('local_voice_bridge');
    expect(aliased.models).toHaveLength(14);
    expect(extensionRepo.findOne).toHaveBeenLastCalledWith({
      where: { code: 'local_voice_bridge', kind: 'local_bridge' },
    });

    extensionRepo.findOne.mockResolvedValueOnce(null);
    await expect(service.getPublicRelease('internal_server_tool')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('rejects dangerous download_url schemes and path traversal on admin create/update', async () => {
    const { service, extensionRepo } = createService();
    extensionRepo.findOne.mockResolvedValue(null);

    await expect(
      service.adminCreateExtension({
        code: 'bad_ext_1',
        name: 'Bad Ext',
        download_url: 'javascript:alert(1)',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.adminCreateExtension({
        code: 'bad_ext_2',
        name: 'Bad Ext',
        download_url: '/downloads/../../etc/passwd',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.adminCreateExtension({
        code: 'bad_ext_3',
        name: 'Bad Ext',
        download_url: 'http://169.254.169.254/latest/meta-data/',
      }),
    ).rejects.toThrow(BadRequestException);

    const ok = await service.adminCreateExtension({
      code: 'good_ext',
      name: 'Good Ext',
      download_url: '/downloads/local-voice-bridge.exe',
    });
    expect(ok.download_url).toBe('/downloads/local-voice-bridge.exe');
  });

  it('recovers gracefully from concurrent 23505 unique violation in updateMyExtension', async () => {
    const { service, extensionRepo, userExtensionRepo, userRepo } = createService();
    extensionRepo.findOne.mockResolvedValue(makeExtension());
    userRepo.findOne.mockResolvedValue({ id: 'user-1', auth_id: 'auth-1' });
    userExtensionRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'ue-existing',
      user_id: 'user-1',
      extension_id: 'ext-1',
      is_enabled: false,
      user_config: {},
    });
    userExtensionRepo.save
      .mockRejectedValueOnce({ code: '23505' })
      .mockImplementationOnce((v: Record<string, unknown>) => Promise.resolve(v));

    const res = await service.updateMyExtension('auth-1', Role.STAFF, 'local_voice_bridge', {
      is_enabled: true,
    });
    expect(res.is_enabled).toBe(true);
  });
});
