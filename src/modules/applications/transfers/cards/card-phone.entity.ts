import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

import { BaseEntity } from '../../../../common/database/base.entity';
import { PhoneEntity } from '../../../intelligence/entities/phone.entity';
import { Card } from './card.entity';

export type CardPhoneLinkType = 'SMS_INFORMING' | 'MOBILE_BANKING' | 'CONTACT' | 'OTHER';

@Entity('card_phones')
@Index('UQ_card_phones_card_phone', ['card_id', 'phone_id'], { unique: true })
@Index('IDX_card_phones_card_id', ['card_id'])
@Index('IDX_card_phones_phone_id', ['phone_id'])
@Index('UQ_card_phones_one_active_per_card', ['card_id'], {
  unique: true,
  where: '"is_active" = true',
})
export class CardPhone extends BaseEntity {
  @Column({ name: 'card_id', type: 'uuid' })
  card_id: string;

  @ManyToOne(() => Card, (card) => card.card_phones, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'card_id' })
  card: Card;

  @Column({ name: 'phone_id', type: 'uuid' })
  phone_id: string;

  @ManyToOne(() => PhoneEntity, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'phone_id' })
  phone: PhoneEntity;

  @Column({ name: 'is_active', type: 'boolean', default: false })
  is_active: boolean;

  @Column({
    name: 'link_type',
    type: 'varchar',
    length: 30,
    default: 'SMS_INFORMING',
  })
  link_type: CardPhoneLinkType;

  @Column({ name: 'note', type: 'varchar', length: 255, nullable: true })
  note: string | null;
}
