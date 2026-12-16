import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import { readFile, stat } from 'fs/promises';
import * as path from 'path';
import { Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import { isPgUniqueViolation } from '../../common/utils/normalization.util';
import { User } from '../users/user.entity';
import {
  AdminCreateExtensionDto,
  AdminUpdateExtensionDto,
  UpdateMyExtensionDto,
} from './dto/extensions.dto';
import { Extension, type ExtensionConfigField, type ExtensionKind } from './extension.entity';
import { UserExtension } from './user-extension.entity';

export interface PublicExtensionModelAsset {
  id: string;
  name: string;
  kind: 'asr' | 'vad' | 'punct' | 'llm' | 'llm_runtime' | 'tts' | 'ort_runtime';
  filename: string;
  langs: string[];
  size_bytes: number | null;
  download_url: string;
  sha256: string | null;
  required: boolean;
}

export interface PublicExtensionRelease {
  code: string;
  name: string;
  version: string;
  download_url: string | null;
  sha256: string | null;
  signature_ed25519?: string | null;
  is_globally_enabled: boolean;
  models?: PublicExtensionModelAsset[];
}

export interface MyExtensionItem {
  id: string;
  code: string;
  name: string;
  description: string | null;
  kind: ExtensionKind;
  version: string;
  download_url: string | null;
  allowed_roles: Role[];
  default_config: Record<string, unknown>;
  config_schema: ExtensionConfigField[];
  sort_order: number;
  is_enabled: boolean;
  user_config: Record<string, unknown>;
  effective_config: Record<string, unknown>;
}

const SECRET_KEY_PATTERN = /(token|secret|password|api_?key|credential)/i;

const DEFAULT_VOICE_CONFIG_SCHEMA: ExtensionConfigField[] = [
  {
    key: 'lang',
    label: 'Nutq tili va alifbo',
    type: 'select',
    options: [
      { value: 'uz-Latn', label: "O'zbekcha (Lotin)" },
      { value: 'uz-Latin-Russian', label: "O'zbekcha + Ruscha (Aralash)" },
      { value: 'uz-Cyrl', label: "O'zbekcha (Kirill)" },
      { value: 'ru', label: 'Ruscha (Русский)' },
      { value: 'en', label: 'Inglizcha (English)' },
    ],
  },
  {
    key: 'port',
    label: 'Lokal port',
    type: 'number',
    min: 1024,
    max: 65535,
    placeholder: '18490',
  },
];

const DEFAULT_VOICE_MODELS: ReadonlyArray<PublicExtensionModelAsset> = [
  {
    id: 'silero_vad',
    name: 'Nutq detektori (Silero VAD)',
    kind: 'vad',
    filename: 'silero_vad.onnx.gz',
    langs: [],
    size_bytes: 1_936_861,
    download_url: '/downloads/models/silero_vad.onnx.gz',
    sha256: null,
    required: true,
  },
  {
    id: 'tinypar',
    name: 'Tinish belgilari (TinyPar)',
    kind: 'punct',
    filename: 'tinypar.tpar.gz',
    langs: [],
    size_bytes: 714_848,
    download_url: '/downloads/models/tinypar.tpar.gz',
    sha256: null,
    required: false,
  },
  {
    id: 'uz',
    name: "O'zbek tili (Lotin / Kirill / Aralash)",
    kind: 'asr',
    filename: 'uz.tzf.gz',
    langs: ['en', 'uz-Latn', 'uz-Latin-Russian', 'uz-Cyrl'],
    size_bytes: 34_192_850,
    download_url: '/downloads/models/uz.tzf.gz',
    sha256: null,
    required: true,
  },
  {
    id: 'en-ru-uk',
    name: 'Rus / Ingliz / Ukrain tillari',
    kind: 'asr',
    filename: 'en-ru-uk.tzf.gz',
    langs: ['en', 'ru', 'uk'],
    size_bytes: 33_397_145,
    download_url: '/downloads/models/en-ru-uk.tzf.gz',
    sha256: null,
    required: false,
  },
  {
    id: 'llama_server_cpu',
    name: 'Lokal AI dvigateli (CPU)',
    kind: 'llm_runtime',
    filename: 'llama-server.exe',
    langs: [],
    size_bytes: 16_000_000,
    download_url: '/downloads/models/llama-server-cpu.zip',
    sha256: null,
    required: false,
  },
  {
    id: 'llama_server_cuda',
    name: 'Lokal AI dvigateli (NVIDIA / GPU)',
    kind: 'llm_runtime',
    filename: 'llama-server.exe',
    langs: [],
    size_bytes: 28_000_000,
    download_url: '/downloads/models/llama-server-gpu.zip',
    sha256: null,
    required: false,
  },
  {
    id: 'e_cyber_qwen3_4b',
    name: "E-Cyber Qwen3-4B Maxsus AI (O'zbek/Rus · RTX/CPU)",
    kind: 'llm',
    filename: 'e-cyber-qwen3-4b-v2-q4_k_m.gguf',
    langs: ['uz', 'ru', 'en'],
    size_bytes: 2_497_280_768,
    download_url: '/downloads/models/e-cyber-qwen3-4b-v2-q4_k_m.gguf',
    sha256: 'aa6936c9b313ecf4fd0d9fbdca507b93f188b81a516a89ff83462977d1139bd9',
    required: false,
  },
  {
    id: 'qwen3_4b',
    name: "Qwen3-4B Lokal AI (O'zbek/Rus · RTX 8 GB)",
    kind: 'llm',
    filename: 'qwen3-4b-q4_k_m.gguf',
    langs: ['uz', 'ru', 'en'],
    size_bytes: 2_500_000_000,
    download_url: '/downloads/models/qwen3-4b-q4_k_m.gguf',
    sha256: null,
    required: false,
  },
  {
    id: 'qwen3_8b',
    name: 'Qwen3-8B Lokal AI (RTX 12 GB+)',
    kind: 'llm',
    filename: 'qwen3-8b-q4_k_m.gguf',
    langs: ['uz', 'ru', 'en'],
    size_bytes: 5_030_000_000,
    download_url: '/downloads/models/qwen3-8b-q4_k_m.gguf',
    sha256: null,
    required: false,
  },
  {
    id: 'gemma3_4b',
    name: "Gemma-3-4B Lokal AI (O'zbekcha · Tez CPU/GPU)",
    kind: 'llm',
    filename: 'gemma-3-4b-it-q4_k_m.gguf',
    langs: ['uz', 'ru', 'en'],
    size_bytes: 2_489_894_016,
    download_url: '/downloads/models/gemma-3-4b-it-q4_k_m.gguf',
    sha256: null,
    required: false,
  },
  {
    id: 'qwen25_1_5b',
    name: 'Qwen2.5-1.5B Lokal AI (16 GB CPU)',
    kind: 'llm',
    filename: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
    langs: ['uz', 'ru', 'en'],
    size_bytes: 1_117_320_000,
    download_url: '/downloads/models/qwen2.5-1.5b-instruct-q4_k_m.gguf',
    sha256: null,
    required: false,
  },
  {
    id: 'qwen25_7b',
    name: 'Qwen2.5-7B Lokal AI (RTX GPU)',
    kind: 'llm',
    filename: 'qwen2.5-7b-instruct-q4_k_m.gguf',
    langs: ['uz', 'ru', 'en'],
    size_bytes: 4_683_070_000,
    download_url: '/downloads/models/qwen2.5-7b-instruct-q4_k_m.gguf',
    sha256: null,
    required: false,
  },
  {
    id: 'tts_uz',
    name: "O'zbekcha ovoz (Ovoz TTS v1)",
    kind: 'tts',
    filename: 'ovoz-tts-v1.onnx',
    langs: ['uz'],
    size_bytes: 21_355_811,
    download_url: '/downloads/models/ovoz-tts-v1.onnx',
    sha256: '5dda4e4d24a0079c1c0fc4a0800e7ee87bffdfeb1cbb394a75830224f7806574',
    required: false,
  },
  {
    id: 'onnxruntime',
    name: 'ONNX Runtime (ovoz va semantik qidiruv uchun)',
    kind: 'ort_runtime',
    filename: 'onnxruntime.dll',
    langs: [],
    size_bytes: 17_253_728,
    download_url: '/downloads/models/onnxruntime.dll',
    sha256: 'cb2fa518b18356617f6f9f460c012501da2819ec7e5c1d80bd8f5de20492db0c',
    required: false,
  },
];

function semverParts(raw: string | null | undefined): [number, number, number] {
  const parts = String(raw ?? '')
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((p) => Number.parseInt(p, 10));
  return [0, 1, 2].map((i) => (Number.isFinite(parts[i]) ? parts[i] : 0)) as [
    number,
    number,
    number,
  ];
}

function isOlderSemver(current: string | null | undefined, next: string): boolean {
  const a = semverParts(current);
  const b = semverParts(next);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

const DEFAULT_EXTENSIONS: Array<Partial<Extension> & { code: string; name: string }> = [
  {
    code: 'local_voice_bridge',
    name: 'Ovozli yozish (Applications Agent)',
    description:
      'Windows kompyuterda lokal ishlaydigan ixcham yordamchi agent — ovozdan-matnga va kelajakdagi lokal modullar uchun.',
    kind: 'local_bridge',
    version: '0.4.12',
    download_url: '/downloads/applications-agent.exe',
    is_globally_enabled: true,
    allowed_roles: Object.values(Role),
    default_config: { port: 18490, lang: 'uz-Latn' },
    config_schema: DEFAULT_VOICE_CONFIG_SCHEMA,
    sort_order: 10,
  },
];

interface CachedAssetDigest {
  mtimeMs: number;
  size: number;
  sha256: string;
}

@Injectable()
export class ExtensionsService implements OnModuleInit {
  private readonly logger = new Logger(ExtensionsService.name);
  private readonly assetDigestCache = new Map<string, CachedAssetDigest>();
  private readonly inFlightDigests = new Map<string, Promise<string>>();

  constructor(
    @InjectRepository(Extension)
    private readonly extensionRepo: Repository<Extension>,
    @InjectRepository(UserExtension)
    private readonly userExtensionRepo: Repository<UserExtension>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.DISABLE_BACKGROUND_JOBS === 'true') return;
    try {
      await this.ensureDefaultExtensions();
    } catch (err) {
      this.logger.warn(
        `Default extensions seed o'tkazib yuborildi: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async ensureDefaultExtensions(): Promise<void> {
    for (const item of DEFAULT_EXTENSIONS) {
      const existing = await this.extensionRepo.findOne({ where: { code: item.code } });
      if (!existing) {
        const entity = this.extensionRepo.create(item);
        await this.extensionRepo.save(entity);
      } else {
        let changed = false;
        if (
          (!Array.isArray(existing.config_schema) || existing.config_schema.length === 0) &&
          Array.isArray(item.config_schema) &&
          item.config_schema.length > 0
        ) {
          existing.kind = item.kind ?? existing.kind ?? 'local_bridge';
          existing.config_schema = item.config_schema;
          changed = true;
        }
        // A new agent release ships with the server: only ever move the version forward.
        if (item.version && isOlderSemver(existing.version, item.version)) {
          existing.version = item.version;
          changed = true;
        }
        if (changed) await this.extensionRepo.save(existing);
      }
    }
  }

  private sanitizeFieldValue(field: ExtensionConfigField, rawVal: unknown): unknown {
    if (field.type === 'boolean') {
      return typeof rawVal === 'boolean' ? rawVal : undefined;
    }
    if (field.type === 'number') {
      if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) return undefined;
      const num = Math.trunc(rawVal);
      if (typeof field.min === 'number' && num < field.min) return undefined;
      if (typeof field.max === 'number' && num > field.max) return undefined;
      return num;
    }
    if (field.type === 'select') {
      if (typeof rawVal !== 'string') return undefined;
      const allowed = new Set((field.options ?? []).map((opt) => opt.value));
      return allowed.has(rawVal) ? rawVal : undefined;
    }
    if (field.type === 'string') {
      if (typeof rawVal !== 'string') return undefined;
      const trimmed = rawVal.trim();
      return trimmed.length <= 200 ? trimmed : trimmed.slice(0, 200);
    }
    return undefined;
  }

  private sanitizeUserConfig(
    ext: Extension,
    raw?: Record<string, unknown>,
  ): Record<string, unknown> {
    if (!raw || typeof raw !== 'object') return {};

    const clean: Record<string, unknown> = {};
    const schema = Array.isArray(ext.config_schema) ? ext.config_schema : [];

    if (schema.length > 0) {
      const fieldMap = new Map(schema.map((field) => [field.key, field]));
      for (const [key, val] of Object.entries(raw)) {
        if (SECRET_KEY_PATTERN.test(key)) continue;
        const field = fieldMap.get(key);
        if (!field) continue;
        const sanitized = this.sanitizeFieldValue(field, val);
        if (sanitized !== undefined) {
          clean[key] = sanitized;
        }
      }
      return clean;
    }

    // Fallback when config_schema is empty: only allow keys declared in default_config with matching primitive type
    const defaults = ext.default_config ?? {};
    for (const [key, val] of Object.entries(raw)) {
      if (SECRET_KEY_PATTERN.test(key)) continue;
      if (!Object.prototype.hasOwnProperty.call(defaults, key)) continue;
      const expectedType = typeof defaults[key];
      if (expectedType === 'boolean' && typeof val === 'boolean') {
        clean[key] = val;
      } else if (expectedType === 'number' && typeof val === 'number' && Number.isFinite(val)) {
        clean[key] = Math.trunc(val);
      } else if (expectedType === 'string' && typeof val === 'string') {
        clean[key] = val.trim().slice(0, 200);
      }
    }

    return clean;
  }

  private validateDownloadUrl(rawUrl: string | null | undefined): string | null {
    if (rawUrl === undefined || rawUrl === null) return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('/')) {
      if (
        trimmed.startsWith('//') ||
        trimmed.includes('..') ||
        !/^\/[a-zA-Z0-9._/-]+$/.test(trimmed)
      ) {
        throw new BadRequestException(
          "download_url nisbiy manzili faqat xavfsiz '/downloads/...' formatida bo'lishi kerak",
        );
      }
      return trimmed;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException("download_url noto'g'ri URL formatida");
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException(
        "download_url faqat http://, https:// yoki /... bo'lishi kerak",
      );
    }
    const host = parsed.hostname.toLowerCase();
    if (!host || host === '169.254.169.254' || host === 'metadata.google.internal') {
      throw new BadRequestException('download_url manzili ruxsat etilmagan');
    }
    return trimmed;
  }

  private sanitizeDefaultConfig(raw: Record<string, unknown> | undefined): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(raw)) {
      if (SECRET_KEY_PATTERN.test(key)) continue;
      out[key] = val;
    }
    return out;
  }

  private isRoleAllowed(ext: Extension, role: Role): boolean {
    return Array.isArray(ext.allowed_roles) && ext.allowed_roles.includes(role);
  }

  private toMyExtensionItem(ext: Extension, mine?: UserExtension): MyExtensionItem {
    const userConfig = mine?.user_config ?? {};
    const defaultConfig = ext.default_config ?? {};
    return {
      id: ext.id,
      code: ext.code,
      name: ext.name,
      description: ext.description,
      kind: ext.kind ?? 'local_bridge',
      version: ext.version,
      download_url: ext.download_url,
      allowed_roles: ext.allowed_roles,
      default_config: defaultConfig,
      config_schema: Array.isArray(ext.config_schema) ? ext.config_schema : [],
      sort_order: ext.sort_order,
      is_enabled: mine?.is_enabled ?? false,
      user_config: userConfig,
      effective_config: {
        ...defaultConfig,
        ...userConfig,
      },
    };
  }

  async getMyExtensions(authId: string, role: Role): Promise<MyExtensionItem[]> {
    const [allExtensions, user] = await Promise.all([
      this.extensionRepo.find({
        where: { is_globally_enabled: true },
        order: { sort_order: 'ASC', created_at: 'ASC' },
      }),
      this.userRepo.findOne({ where: { auth_id: authId } }),
    ]);

    const allowed = allExtensions.filter((ext) => this.isRoleAllowed(ext, role));
    if (allowed.length === 0) {
      return [];
    }

    const userRows = user ? await this.userExtensionRepo.find({ where: { user_id: user.id } }) : [];
    const byExtId = new Map(userRows.map((row) => [row.extension_id, row]));

    return allowed.map((ext) => this.toMyExtensionItem(ext, byExtId.get(ext.id)));
  }

  async updateMyExtension(
    authId: string,
    role: Role,
    code: string,
    dto: UpdateMyExtensionDto,
  ): Promise<MyExtensionItem> {
    const [ext, user] = await Promise.all([
      this.extensionRepo.findOne({ where: { code } }),
      this.userRepo.findOne({ where: { auth_id: authId } }),
    ]);

    if (!ext) {
      throw new NotFoundException(`Qo'shimcha imkoniyat topilmadi: ${code}`);
    }
    if (!ext.is_globally_enabled) {
      throw new ForbiddenException(`"${ext.name}" tizim bo'yicha vaqtincha o'chirilgan`);
    }
    if (!this.isRoleAllowed(ext, role)) {
      throw new ForbiddenException(
        `Ushbu qo'shimcha imkoniyat sizning rolingiz (${role}) uchun ruxsat etilmagan`,
      );
    }
    if (!user) {
      throw new NotFoundException('Foydalanuvchi profili topilmadi');
    }

    let row = await this.userExtensionRepo.findOne({
      where: { user_id: user.id, extension_id: ext.id },
    });

    if (!row) {
      row = this.userExtensionRepo.create({
        user_id: user.id,
        extension_id: ext.id,
        is_enabled: dto.is_enabled ?? false,
        user_config: this.sanitizeUserConfig(ext, dto.user_config),
      });
    } else {
      if (typeof dto.is_enabled === 'boolean') {
        row.is_enabled = dto.is_enabled;
      }
      if (dto.user_config !== undefined) {
        row.user_config = {
          ...(row.user_config ?? {}),
          ...this.sanitizeUserConfig(ext, dto.user_config),
        };
      }
    }

    try {
      const saved = await this.userExtensionRepo.save(row);
      return this.toMyExtensionItem(ext, saved);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const existingRow = await this.userExtensionRepo.findOne({
          where: { user_id: user.id, extension_id: ext.id },
        });
        if (existingRow) {
          if (typeof dto.is_enabled === 'boolean') {
            existingRow.is_enabled = dto.is_enabled;
          }
          if (dto.user_config !== undefined) {
            existingRow.user_config = {
              ...(existingRow.user_config ?? {}),
              ...this.sanitizeUserConfig(ext, dto.user_config),
            };
          }
          const saved = await this.userExtensionRepo.save(existingRow);
          return this.toMyExtensionItem(ext, saved);
        }
      }
      throw err;
    }
  }

  async listAllForAdmin(): Promise<Extension[]> {
    return this.extensionRepo.find({
      order: { sort_order: 'ASC', created_at: 'ASC' },
    });
  }

  async adminCreateExtension(dto: AdminCreateExtensionDto): Promise<Extension> {
    const code = dto.code.trim().toLowerCase();
    const name = dto.name.trim();
    if (!name) {
      throw new BadRequestException("Kengaytma nomi bo'sh bo'lishi mumkin emas");
    }
    const version = dto.version !== undefined ? dto.version.trim() : '0.1.0';
    if (!version) {
      throw new BadRequestException("Kengaytma versiyasi bo'sh bo'lishi mumkin emas");
    }
    const downloadUrl = this.validateDownloadUrl(dto.download_url);

    const existing = await this.extensionRepo.findOne({ where: { code } });
    if (existing) {
      throw new ConflictException(`"${code}" kodli qo'shimcha imkoniyat allaqachon mavjud`);
    }

    const entity = this.extensionRepo.create({
      code,
      name,
      description: dto.description ?? null,
      kind: dto.kind ?? 'local_bridge',
      version,
      download_url: downloadUrl,
      is_globally_enabled: dto.is_globally_enabled ?? true,
      allowed_roles: dto.allowed_roles ?? Object.values(Role),
      default_config: this.sanitizeDefaultConfig(dto.default_config),
      config_schema: dto.config_schema ?? [],
      sort_order: dto.sort_order ?? 100,
    });

    return this.extensionRepo.save(entity);
  }

  async adminUpdateExtension(code: string, dto: AdminUpdateExtensionDto): Promise<Extension> {
    const cleanCode = code.trim().toLowerCase();
    const ext = await this.extensionRepo.findOne({ where: { code: cleanCode } });
    if (!ext) {
      throw new NotFoundException(`Qo'shimcha imkoniyat topilmadi: ${cleanCode}`);
    }

    if (dto.name !== undefined) {
      const trimmedName = dto.name.trim();
      if (!trimmedName) {
        throw new BadRequestException("Kengaytma nomi bo'sh bo'lishi mumkin emas");
      }
      ext.name = trimmedName;
    }
    if (dto.description !== undefined) ext.description = dto.description;
    if (dto.kind !== undefined) ext.kind = dto.kind;
    if (dto.version !== undefined) {
      const trimmedVer = dto.version.trim();
      if (!trimmedVer) {
        throw new BadRequestException("Kengaytma versiyasi bo'sh bo'lishi mumkin emas");
      }
      ext.version = trimmedVer;
    }
    if (dto.download_url !== undefined) {
      ext.download_url = this.validateDownloadUrl(dto.download_url);
    }
    if (dto.is_globally_enabled !== undefined) {
      ext.is_globally_enabled = dto.is_globally_enabled;
    }
    if (dto.allowed_roles !== undefined) ext.allowed_roles = dto.allowed_roles;
    if (dto.default_config !== undefined) {
      ext.default_config = this.sanitizeDefaultConfig(dto.default_config);
    }
    if (dto.config_schema !== undefined) ext.config_schema = dto.config_schema;
    if (dto.sort_order !== undefined) ext.sort_order = dto.sort_order;

    return this.extensionRepo.save(ext);
  }

  private getCandidateDownloadDirs(): string[] {
    const dirs: string[] = [];
    if (process.env.DOWNLOADS_DIR?.trim()) {
      dirs.push(path.resolve(process.env.DOWNLOADS_DIR.trim()));
    }
    dirs.push(
      path.resolve(process.cwd(), '..', 'client', 'public', 'downloads'),
      path.resolve(process.cwd(), 'public', 'downloads'),
    );
    return dirs;
  }

  private async resolveLocalAssetMeta(
    downloadUrl: string | null | undefined,
  ): Promise<{ size: number; sha256: string; signature_ed25519: string | null } | null> {
    if (!downloadUrl || !downloadUrl.startsWith('/downloads/')) return null;
    const relPath = downloadUrl.slice('/downloads/'.length);
    if (!relPath || relPath.includes('..') || relPath.includes('\\') || relPath.startsWith('/')) {
      return null;
    }

    for (const rootDir of this.getCandidateDownloadDirs()) {
      const fullPath = path.resolve(rootDir, relPath);
      if (!fullPath.startsWith(rootDir + path.sep)) continue;
      try {
        const info = await stat(fullPath);
        if (!info.isFile()) continue;

        let signature: string | null = null;
        try {
          const rawSig = (await readFile(`${fullPath}.sig`, 'utf8')).trim();
          if (/^[a-fA-F0-9]{128}$/.test(rawSig)) {
            signature = rawSig.toLowerCase();
          }
        } catch {
          // Optional detached Ed25519 signature file (.sig) not present
        }

        const cached = this.assetDigestCache.get(fullPath);
        if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
          return { size: cached.size, sha256: cached.sha256, signature_ed25519: signature };
        }

        // 1. Katta GGUF/ZIP fayllarni HTTP so'rovda qayta xeshlamaslik uchun .sha256 sidecar faylni tekshiramiz
        let sha256: string | null = null;
        try {
          const rawSidecar = (await readFile(`${fullPath}.sha256`, 'utf8')).trim();
          const firstToken = rawSidecar.split(/\s+/)[0] ?? '';
          if (/^[a-fA-F0-9]{64}$/.test(firstToken)) {
            sha256 = firstToken.toLowerCase();
          }
        } catch {
          // Optional sidecar .sha256 not present — fall back to deduplicated streaming hash
        }

        if (!sha256) {
          const dedupKey = `${fullPath}:${info.mtimeMs}:${info.size}`;
          let pending = this.inFlightDigests.get(dedupKey);
          if (!pending) {
            pending = new Promise<string>((resolve, reject) => {
              const hash = createHash('sha256');
              const stream = createReadStream(fullPath);
              stream.on('data', (chunk) => hash.update(chunk));
              stream.on('end', () => resolve(hash.digest('hex')));
              stream.on('error', reject);
            }).finally(() => {
              this.inFlightDigests.delete(dedupKey);
            });
            this.inFlightDigests.set(dedupKey, pending);
          }
          sha256 = await pending;
        }

        this.assetDigestCache.set(fullPath, {
          mtimeMs: info.mtimeMs,
          size: info.size,
          sha256,
        });
        return { size: info.size, sha256, signature_ed25519: signature };
      } catch {
        // File does not exist in this candidate directory
      }
    }
    return null;
  }

  async getPublicRelease(code: string): Promise<PublicExtensionRelease> {
    const cleanCode = code.trim().toLowerCase();
    if (!/^[a-z0-9_]{2,80}$/.test(cleanCode)) {
      throw new NotFoundException(`Qo'shimcha imkoniyat topilmadi: ${code}`);
    }
    const lookupCode = cleanCode === 'applications_agent' ? 'local_voice_bridge' : cleanCode;
    const ext = await this.extensionRepo.findOne({
      where: { code: lookupCode, kind: 'local_bridge' },
    });
    if (!ext) {
      throw new NotFoundException(`Qo'shimcha imkoniyat topilmadi: ${cleanCode}`);
    }

    const exeMeta = await this.resolveLocalAssetMeta(ext.download_url);
    const release: PublicExtensionRelease = {
      code: ext.code,
      name: ext.name,
      version: ext.version,
      download_url: ext.download_url,
      sha256: exeMeta?.sha256 ?? null,
      signature_ed25519: exeMeta?.signature_ed25519 ?? null,
      is_globally_enabled: ext.is_globally_enabled,
    };

    if (ext.code === 'local_voice_bridge') {
      release.models = await Promise.all(
        DEFAULT_VOICE_MODELS.map(async (model) => {
          const fileMeta = await this.resolveLocalAssetMeta(model.download_url);
          return {
            ...model,
            langs: [...model.langs],
            size_bytes: fileMeta?.size ?? model.size_bytes,
            sha256: fileMeta?.sha256 ?? model.sha256,
          };
        }),
      );
    }

    return release;
  }
}
