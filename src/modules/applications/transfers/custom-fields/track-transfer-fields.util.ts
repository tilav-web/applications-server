import type { EntityManager } from 'typeorm';

import { trackChildItems } from '../../../audit/audit-change.capture';
import { TransferCustomField } from './transfer-custom-field.entity';

/** O'tkazmaning qo'shimcha maydonlari har saqlashda qayta yoziladi — farqi o'tkazma tarixiga tushadi */
export function trackTransferFields(manager: EntityManager, transferId: string) {
  return trackChildItems(
    manager,
    TransferCustomField,
    { transfer_id: transferId },
    { entity_type: 'transfer', entity_id: transferId, field: 'custom_fields' },
    (f) => ({
      label: f.label,
      type: f.type,
      value: f.value,
      card_id: f.card_id,
      citizen_id: f.citizen_id,
      bank_id: f.bank_id,
      payment_provider_id: f.payment_provider_id,
    }),
  );
}
