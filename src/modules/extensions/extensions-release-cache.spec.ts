import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { Repository } from 'typeorm';

import type { User } from '../users/user.entity';
import type { Extension } from './extension.entity';
import { ExtensionsService } from './extensions.service';
import type { UserExtension } from './user-extension.entity';

describe('Bo‘lim 3 — ExtensionsService .sha256 sidecar & in-flight hash deduplication', () => {
  let tmpDir: string;
  let originalEnv: string | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ext-release-test-'));
    originalEnv = process.env.DOWNLOADS_DIR;
    process.env.DOWNLOADS_DIR = tmpDir;
  });

  afterEach(async () => {
    if (originalEnv === undefined) {
      delete process.env.DOWNLOADS_DIR;
    } else {
      process.env.DOWNLOADS_DIR = originalEnv;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('reads precomputed .sha256 sidecar file without hashing the binary on the HTTP request path', async () => {
    const exePath = path.join(tmpDir, 'applications-agent.exe');
    const precomputedHash = 'a'.repeat(64);
    await fs.writeFile(exePath, Buffer.from('MZ-binary-placeholder'));
    await fs.writeFile(`${exePath}.sha256`, `${precomputedHash}  applications-agent.exe\n`, 'utf8');

    const service = new ExtensionsService(
      {
        findOne: jest.fn().mockResolvedValue({
          code: 'custom_bridge',
          name: 'Custom Bridge',
          version: '1.0.0',
          download_url: '/downloads/applications-agent.exe',
          is_globally_enabled: true,
        }),
      } as unknown as Repository<Extension>,
      {} as unknown as Repository<UserExtension>,
      {} as unknown as Repository<User>,
    );

    const release = await service.getPublicRelease('custom_bridge');
    expect(release.sha256).toBe(precomputedHash);
  });

  it('deduplicates concurrent in-flight SHA-256 calculations for the same asset when no sidecar exists', async () => {
    const exePath = path.join(tmpDir, 'agent-dedup.exe');
    await fs.writeFile(exePath, Buffer.alloc(128 * 1024, 0x42));

    const service = new ExtensionsService(
      {
        findOne: jest.fn().mockResolvedValue({
          code: 'dedup_bridge',
          name: 'Dedup Bridge',
          version: '1.0.0',
          download_url: '/downloads/agent-dedup.exe',
          is_globally_enabled: true,
        }),
      } as unknown as Repository<Extension>,
      {} as unknown as Repository<UserExtension>,
      {} as unknown as Repository<User>,
    );

    const [r1, r2, r3] = await Promise.all([
      service.getPublicRelease('dedup_bridge'),
      service.getPublicRelease('dedup_bridge'),
      service.getPublicRelease('dedup_bridge'),
    ]);

    expect(r1.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(r2.sha256).toBe(r1.sha256);
    expect(r3.sha256).toBe(r1.sha256);
    expect(
      (service as unknown as { inFlightDigests: Map<string, Promise<string>> }).inFlightDigests
        .size,
    ).toBe(0);
  });
});
