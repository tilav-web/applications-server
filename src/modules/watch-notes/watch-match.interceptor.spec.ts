import { lastValueFrom, of, throwError } from 'rxjs';

import { WatchMatchInterceptor } from './watch-match.interceptor';

describe('WatchMatchInterceptor', () => {
  const run = async (method: string, url: string, body = of({})) => {
    const schedule = jest.fn();
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => ({ method, originalUrl: url }) }),
    };
    await lastValueFrom(
      new WatchMatchInterceptor({ schedule } as never).intercept(context as never, {
        handle: () => body,
      }),
    ).catch(() => undefined);
    return schedule.mock.calls.length;
  };

  it('schedules a comparison only after a successful save of a record', async () => {
    expect(await run('POST', '/api/applications')).toBe(1);
    expect(await run('PATCH', '/detected-crimes/1?x=1')).toBe(1);
    expect(await run('GET', '/applications')).toBe(0);
    expect(await run('POST', '/api/auth/login')).toBe(0);
    expect(await run('POST', '/watch-notes')).toBe(0);
    expect(await run('POST', '/applications', throwError(() => new Error('x')) as never)).toBe(0);
  });
});
