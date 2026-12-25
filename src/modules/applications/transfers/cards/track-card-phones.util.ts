import type { EntityManager } from 'typeorm';

import { trackChildItems } from '../../../audit/audit-change.capture';
import { CardPhone } from './card-phone.entity';

/**
 * Kartaga bog'langan telefonlar (va ularning egasi) o'zgarishi karta tarixiga tushadi.
 * Ishdan oldin chaqiriladi, qaytargan funksiyasi — saqlangandan keyin.
 */
export function trackCardPhones(manager: EntityManager | null | undefined, cardId: string) {
  return trackChildItems(
    manager,
    CardPhone,
    { card_id: cardId },
    { entity_type: 'card', entity_id: cardId, field: 'linked_numbers' },
    (l) => ({
      phone_id: l.phone_id,
      is_active: l.is_active,
      link_type: l.link_type,
      note: l.note,
      owner_id: l.phone?.citizen_id,
    }),
    { phone: true },
  );
}
