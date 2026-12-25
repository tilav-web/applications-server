import { extractLoginActor } from '../audit/audit.interceptor';
import { isNoiseAuditEvent } from '../audit/audit-noise.util';
import { normalizeSection } from './activity-sections';

describe('faol vaqt', () => {
  it("noma'lum bo'lim bazaga yozilmaydi", () => {
    expect(normalizeSection('applications')).toBe('applications');
    for (const bad of ['/applications/123?q=ali', '', null, undefined, 5, {}]) {
      expect(normalizeSection(bad)).toBe('other');
    }
  });

  it('ping audit jurnaliga tushmaydi, boshqa staff-activity so‘rovlari shovqin emas', () => {
    expect(isNoiseAuditEvent('POST', '/staff-activity/ping', 204)).toBe(true);
    expect(isNoiseAuditEvent('POST', '/staff-activity/ping', 401)).toBe(true);
    expect(isNoiseAuditEvent('GET', '/staff-activity/overview', 200)).toBe(false);
  });

  it('kirish javobidan hodim ID si olinadi', () => {
    expect(extractLoginActor({ user: { id: 'auth-1', role: 'BOSS' } })).toEqual({
      id: 'auth-1',
      role: 'BOSS',
    });
    expect(extractLoginActor({ message: 'x' })).toBeNull();
    expect(extractLoginActor(null)).toBeNull();
  });
});
