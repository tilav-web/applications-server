import { StaffDirectory, SYSTEM_ACTOR_NAME } from './staff-identity.util';

describe('StaffDirectory', () => {
  const ali = {
    auth_id: 'auth-1',
    user_id: 'user-1',
    username: 'Ali01',
    role: 'STAFF',
    name: 'Karimov Ali',
  };
  const dir = new StaffDirectory([ali]);

  it('auth.id va users.id ni aralashtirmaydi', () => {
    expect(dir.fromUserId('user-1')).toBe(ali);
    expect(dir.fromUserId('auth-1')).toBeNull();
    expect(dir.fromLog('auth-1')).toBe(ali);
    expect(dir.fromLog('user-1')).toBeNull();
  });

  it("ID siz eski kirish qatori login orqali topiladi, ID bor bo'lsa login ishlatilmaydi", () => {
    expect(dir.fromLog(null, ' ali01 ')).toBe(ali);
    expect(dir.fromLog('auth-gone', 'ali01')).toBeNull();
  });

  it('ism: hodim, o‘chirilgan, tizim', () => {
    expect(dir.displayName('auth-1', 'ali01')).toBe('Karimov Ali');
    expect(dir.displayName('auth-gone', 'vali')).toBe('vali (o‘chirilgan)');
    expect(dir.displayName(null)).toBe(SYSTEM_ACTOR_NAME);
  });
});
