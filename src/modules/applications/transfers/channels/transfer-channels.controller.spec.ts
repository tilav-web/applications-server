import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { Repository } from 'typeorm';

import { normalizeUzPhone } from '../../../../common/utils/normalization.util';
import { normalizePhoneDigits } from '../../../intelligence/utils/identifier-normalizer.util';
import { ToggleExternalSystemDto } from '../../dto/toggle-external-system.dto';
import { CreateRejectionReasonDto } from '../../rejection-reasons/dto/rejection-reason.dto';
import { CreateApplicationSourceDto } from '../../sources/dto/application-source.dto';
import { UpdateTransferChannelDto } from './dto/update-transfer-channel.dto';
import type { TransferChannel } from './transfer-channel.entity';
import { TransferChannelsController } from './transfer-channels.controller';
import { TransferChannelsService } from './transfer-channels.service';

describe('Bo‘lim 2 — Pagination bounds, ILike escaping, DTO validation & Phone normalization', () => {
  it('clamps huge/negative pagination limits in TransferChannelsController and escapes ILike wildcards in service', async () => {
    const channelRepo = {
      findAndCount: jest.fn().mockResolvedValue([[], 0]),
    };
    const service = new TransferChannelsService(
      channelRepo as unknown as Repository<TransferChannel>,
    );
    const controller = new TransferChannelsController(service);

    const high = await controller.findAll('0', '999999', '100%_test');
    expect(high.meta.page).toBe(1);
    expect(high.meta.limit).toBe(200);

    const findArgs = (
      channelRepo.findAndCount.mock.calls[0] as [
        { take: number; skip: number; where: Array<Record<string, { _value: string }>> },
      ]
    )[0];
    expect(findArgs.take).toBe(200);
    expect(findArgs.skip).toBe(0);
    expect(findArgs.where[0].name._value).toBe('%100\\%\\_test%');

    const negative = await controller.findAll('-5', '-10');
    expect(negative.meta.page).toBe(1);
    expect(negative.meta.limit).toBe(100);
  });

  it('validates UpdateTransferChannelDto, ToggleExternalSystemDto, RejectionReasonDto and ApplicationSourceDto', async () => {
    const badToggle = plainToInstance(ToggleExternalSystemDto, {
      external_system_id: 'not-a-uuid',
      entered: 'yes',
    });
    const toggleErrors = await validate(badToggle);
    expect(toggleErrors.length).toBe(2);

    const okToggle = plainToInstance(ToggleExternalSystemDto, {
      external_system_id: '11111111-1111-4111-8111-111111111111',
      entered: true,
    });
    expect(await validate(okToggle)).toHaveLength(0);

    const badChannel = plainToInstance(UpdateTransferChannelDto, {
      sort_order: 'invalid-int',
      is_active: 'not-bool',
    });
    expect((await validate(badChannel)).length).toBe(2);

    const badReason = plainToInstance(CreateRejectionReasonDto, { name: '' });
    expect((await validate(badReason)).length).toBeGreaterThan(0);

    const badSource = plainToInstance(CreateApplicationSourceDto, { name: '' });
    expect((await validate(badSource)).length).toBeGreaterThan(0);
  });

  it('aligns normalizeUzPhone and normalizePhoneDigits to the same 20-digit maximum', () => {
    const longInput = '+998 (90) 123-45-67-8901234567890';
    expect(normalizeUzPhone(longInput)).toBe(normalizePhoneDigits(longInput));
    expect(normalizeUzPhone(longInput)?.length).toBe(20);
  });
});
