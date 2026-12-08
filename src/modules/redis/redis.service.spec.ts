import type { ConfigService } from '@nestjs/config';

import { RedisService } from './redis.service';

describe('RedisService', () => {
  let service: RedisService;
  let mockClient: {
    get: jest.Mock;
    set: jest.Mock;
    del: jest.Mock;
    quit: jest.Mock;
  };

  beforeEach(() => {
    const configService = {
      get: jest.fn((_key: string, fallback?: string) => fallback),
    } as unknown as ConfigService;

    service = new RedisService(configService);
    mockClient = {
      get: jest.fn(),
      set: jest.fn(),
      del: jest.fn(),
      quit: jest.fn().mockResolvedValue('OK'),
    };
  });

  const attachClient = (connected: boolean) => {
    (service as unknown as { client: unknown; isConnected: boolean }).client = mockClient;
    (service as unknown as { client: unknown; isConnected: boolean }).isConnected = connected;
  };

  it('degrades safely (returns null / false / 0) when disconnected', async () => {
    attachClient(false);

    expect(service.getClient()).toBeNull();
    expect(await service.get('k')).toBeNull();
    expect(await service.set('k', 'v', 30)).toBeNull();
    expect(await service.setNx('k', 'v', 30)).toBe(false);
    expect(await service.del('k')).toBe(0);
    expect(await service.getJson('k')).toBeNull();
    expect(await service.setJson('k', { ok: true })).toBeNull();
    expect(mockClient.get).not.toHaveBeenCalled();
  });

  it('executes get, set (with/without TTL), setNx, del, and JSON helpers when connected', async () => {
    attachClient(true);
    mockClient.get.mockResolvedValueOnce('val-1');
    mockClient.set.mockResolvedValueOnce('OK').mockResolvedValueOnce('OK');
    mockClient.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    mockClient.del.mockResolvedValueOnce(1);

    expect(service.getClient()).toBe(mockClient);
    expect(await service.get('k1')).toBe('val-1');
    expect(await service.set('k2', 'v2', 60)).toBe('OK');
    expect(mockClient.set).toHaveBeenCalledWith('k2', 'v2', 'EX', 60);

    expect(await service.set('k3', 'v3')).toBe('OK');
    expect(mockClient.set).toHaveBeenCalledWith('k3', 'v3');

    expect(await service.setNx('lock', '1', 15)).toBe(true);
    expect(await service.setNx('lock', '2', 15)).toBe(false);
    expect(await service.del('k1')).toBe(1);
  });

  it('handles corrupt JSON in getJson and unserializable circular values in setJson without throwing', async () => {
    attachClient(true);
    mockClient.get.mockResolvedValueOnce('{broken-json');
    expect(await service.getJson('bad')).toBeNull();

    mockClient.get.mockResolvedValueOnce('{"id":7,"ok":true}');
    expect(await service.getJson<{ id: number; ok: boolean }>('good')).toEqual({
      id: 7,
      ok: true,
    });

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(await service.setJson('circ', circular)).toBeNull();
  });

  it('catches Redis runtime errors gracefully and quits cleanly onModuleDestroy', async () => {
    attachClient(true);
    mockClient.get.mockRejectedValueOnce(new Error('READONLY'));
    mockClient.set.mockRejectedValueOnce(new Error('OOM'));
    mockClient.set.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    mockClient.del.mockRejectedValueOnce(new Error('ECONNRESET'));

    expect(await service.get('k')).toBeNull();
    expect(await service.set('k', 'v', 10)).toBeNull();
    expect(await service.setNx('k', 'v', 10)).toBe(false);
    expect(await service.del('k')).toBe(0);

    await service.onModuleDestroy();
    expect(mockClient.quit).toHaveBeenCalledTimes(1);
  });
});
