import { type EntityManager, type FindOptionsWhere, In } from 'typeorm';

import { ApplicationDamageType } from '../../../common/enums/damage-type.enum';
import { captureDirectWrite } from '../../audit/audit-change.capture';
import { ApplicationDamage } from './application-damage.entity';

const COMPARED = [
  'damage_type',
  'organization_name',
  'bank_id',
  'payment_provider_id',
  'amount',
  'currency',
  'contract_number',
  'damage_date',
  'description',
  'recipient_info',
  'order',
] as const satisfies ReadonlyArray<keyof ApplicationDamage>;

/** Berilmagan maydon bazadagi standart qiymatini oladi (yangi qator qo'shilgandagi kabi) */
const DEFAULTS: Partial<Record<(typeof COMPARED)[number], unknown>> = {
  damage_type: ApplicationDamageType.ONLINE_CREDIT,
  currency: 'UZS',
  order: 0,
};
const valueOf = (d: ApplicationDamage, c: (typeof COMPARED)[number]) => d[c] ?? DEFAULTS[c] ?? null;

const keyOf = (d: ApplicationDamage) =>
  JSON.stringify(COMPARED.map((c) => (c === 'amount' ? Number(d.amount) : valueOf(d, c))));

/**
 * Yozuvning zararlar ro'yxatini yangisiga keltiradi. Ro'yxat har saqlashda to'liq keladi, shuning
 * uchun o'zgarmaganlariga tegilmaydi, o'zgargani o'z qatorida yangilanadi: tarixda "o'chirildi va
 * yaratildi" emas, aynan nima o'zgargani ko'rinadi.
 */
export async function replaceDamages(
  manager: EntityManager,
  where: FindOptionsWhere<ApplicationDamage>,
  next: ApplicationDamage[],
): Promise<void> {
  const repo = manager.getRepository(ApplicationDamage);
  const existing = await repo.find({ where, order: { order: 'ASC', created_at: 'ASC' } });

  const added = [...next];
  const stale: ApplicationDamage[] = [];
  for (const row of existing) {
    const key = keyOf(row);
    const at = added.findIndex((d) => keyOf(d) === key);
    if (at >= 0) added.splice(at, 1);
    else stale.push(row);
  }

  const changed = stale.splice(0, added.length);
  const updates = changed.map((row, i) => {
    const source = added[i];
    const patch = Object.fromEntries(COMPARED.map((c) => [c, valueOf(source, c)]));
    return Object.assign(row, patch);
  });
  const inserts = added.slice(changed.length);

  if (stale.length > 0) {
    const byId = { id: In(stale.map((d) => d.id)) };
    await captureDirectWrite(manager, ApplicationDamage, byId, () => repo.delete(byId));
  }
  const toSave = [...updates, ...inserts];
  if (toSave.length > 0) await repo.save(toSave);
}
