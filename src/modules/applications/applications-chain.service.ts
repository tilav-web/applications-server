import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { ApplicationRepeatType } from '../../common/enums/appeal-classification.enum';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  assertDistrictAccess,
  getAllowedDistrictIds,
  isDistrictScopedRole,
} from '../../common/utils/district-scope.util';
import { captureDirectWrite } from '../audit/audit-change.capture';
import { User } from '../users/user.entity';
import { Application } from './application.entity';
import {
  assertNoChainCycle,
  computeNextRepeatSequence,
  resolveRootApplicationId,
} from './application-chain.util';

@Injectable()
export class ApplicationsChainService {
  constructor(
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  async resolveApplicationChain(
    txAppRepo: Repository<Application>,
    repeatType: ApplicationRepeatType | undefined,
    parentApplicationId: string | null | undefined,
    currentId?: string,
    allowedDistrictIds: string[] | null = null,
  ): Promise<{
    repeat_type: ApplicationRepeatType;
    parent_application_id: string | null;
    root_application_id: string | null;
    repeat_sequence: number;
  }> {
    const effectiveRepeatType = repeatType || ApplicationRepeatType.PRIMARY;
    if (effectiveRepeatType === ApplicationRepeatType.PRIMARY) {
      return {
        repeat_type: ApplicationRepeatType.PRIMARY,
        parent_application_id: null,
        root_application_id: null,
        repeat_sequence: 1,
      };
    }

    if (!parentApplicationId) {
      return {
        repeat_type: effectiveRepeatType,
        parent_application_id: null,
        root_application_id: null,
        repeat_sequence: 2,
      };
    }

    const parent = await txAppRepo.findOne({
      where: { id: parentApplicationId, is_deleted: false },
      select: {
        id: true,
        district_id: true,
        parent_application_id: true,
        root_application_id: true,
        repeat_sequence: true,
      },
    });
    if (!parent) {
      throw new NotFoundException("Bog'lanayotgan avvalgi ariza topilmadi");
    }
    if (allowedDistrictIds !== null) {
      assertDistrictAccess(
        allowedDistrictIds,
        parent.district_id,
        "Siz faqat o'zingizga biriktirilgan tuman(lar) arizalarini zanjir sifatida bog'lay olasiz",
      );
    }

    // Sikl himoyasi: ota zanjir bo'ylab yuqoriga yurib joriy ID uchramasligini tekshiramiz
    const ancestorIds = new Set<string>();
    let cursor: string | null | undefined = parent.parent_application_id;
    let hops = 0;
    while (cursor && hops < 30) {
      ancestorIds.add(cursor);
      const anc = await txAppRepo.findOne({
        where: { id: cursor },
        select: { id: true, parent_application_id: true },
      });
      cursor = anc?.parent_application_id || null;
      hops++;
    }
    assertNoChainCycle(currentId, parent.id, ancestorIds);

    const rootId = resolveRootApplicationId(parent);
    const maxSeqQb = txAppRepo
      .createQueryBuilder('a')
      .select('COALESCE(MAX(a.repeat_sequence), 1)', 'maxSeq')
      .where('a.is_deleted = false')
      .andWhere('(a.id = :rootId OR a.root_application_id = :rootId)', { rootId });
    if (currentId) {
      maxSeqQb.andWhere('a.id != :currentId', { currentId });
    }
    const maxSeqRaw = await maxSeqQb.getRawOne<{ maxSeq?: string | number }>();
    const nextSeq = computeNextRepeatSequence(Number(maxSeqRaw?.maxSeq || 1));

    return {
      repeat_type: effectiveRepeatType,
      parent_application_id: parent.id,
      root_application_id: rootId,
      repeat_sequence: nextSeq,
    };
  }

  async attachChainCounts(items: Application[]): Promise<void> {
    if (items.length === 0) return;
    const rootIds = Array.from(new Set(items.map((item) => item.root_application_id || item.id)));
    if (rootIds.length === 0) return;

    const rows = await this.applicationRepo
      .createQueryBuilder('a')
      .select('COALESCE(a.root_application_id, a.id)', 'rootId')
      .addSelect('COUNT(a.id)::int', 'cnt')
      .where('a.is_deleted = false')
      .andWhere('(a.id IN (:...rootIds) OR a.root_application_id IN (:...rootIds))', {
        rootIds,
      })
      .groupBy('COALESCE(a.root_application_id, a.id)')
      .getRawMany<{ rootId: string; cnt: string | number }>();

    const countMap = new Map<string, number>();
    for (const r of rows) {
      countMap.set(r.rootId, Number(r.cnt || 1));
    }

    for (const item of items) {
      const rootKey = item.root_application_id || item.id;
      item.chain_count = countMap.get(rootKey) ?? 1;
    }
  }

  async getApplicationChainForCurrent(current: Application, currentUser?: JwtAccessPayload) {
    const rootId = current.root_application_id || current.id;

    let assignedDistrictIds: string[] | null = null;
    if (currentUser && isDistrictScopedRole(currentUser.role)) {
      assignedDistrictIds = await getAllowedDistrictIds(this.userRepo, currentUser);
    }

    const qb = this.applicationRepo
      .createQueryBuilder('app')
      .leftJoinAndSelect('app.application_status', 'application_status')
      .leftJoinAndSelect('app.district', 'district')
      .leftJoinAndSelect('app.source', 'source')
      .leftJoinAndSelect('app.citizen', 'citizen')
      .leftJoinAndSelect('app.transfer', 'transfer')
      .where('app.is_deleted = false')
      .andWhere('(app.id = :rootId OR app.root_application_id = :rootId)', { rootId })
      .orderBy('app.repeat_sequence', 'ASC')
      .addOrderBy('app.date', 'ASC', 'NULLS LAST')
      .addOrderBy('app.created_at', 'ASC');

    if (assignedDistrictIds !== null) {
      if (assignedDistrictIds.length > 0) {
        qb.andWhere('app.district_id IN (:...userDistricts)', {
          userDistricts: assignedDistrictIds,
        });
      } else {
        qb.andWhere('app.id = :currentId', { currentId: current.id });
      }
    }

    const chainApps = await qb.getMany();

    return {
      root_application_id: rootId,
      current_application_id: current.id,
      total: chainApps.length,
      items: chainApps.map((a) => ({
        id: a.id,
        application_number: a.application_number,
        date: a.date || a.created_at,
        repeat_type: a.repeat_type,
        repeat_sequence: a.repeat_sequence,
        repeat_reason: a.repeat_reason,
        is_review_terminated: a.is_review_terminated,
        termination_note: a.termination_note,
        parent_application_id: a.parent_application_id,
        status: a.status,
        status_name: a.application_status?.name || a.status || 'Yangi',
        status_color: a.application_status?.color || 'blue',
        district_name: a.district?.name || null,
        source_name: a.source?.name || null,
        decision_date: a.decision_date,
        citizen_name: a.citizen?.full_name?.trim() || null,
        transfer_amount: a.transfer?.amount ? Number(a.transfer.amount) : 0,
        transfer_currency: a.transfer?.currency || 'UZS',
      })),
    };
  }

  async detachDeletedApplicationFromChain(deletedApp: Application): Promise<void> {
    if (typeof this.applicationRepo.find !== 'function') return;
    const deletedId = deletedApp.id;

    if (deletedApp.parent_application_id) {
      const where = { parent_application_id: deletedId, is_deleted: false };
      await captureDirectWrite(this.applicationRepo.manager, Application, where, () =>
        this.applicationRepo.update(where, {
          parent_application_id: deletedApp.parent_application_id,
        }),
      );
      return;
    }

    const descendants = await this.applicationRepo.find({
      where: [
        { root_application_id: deletedId, is_deleted: false },
        { parent_application_id: deletedId, is_deleted: false },
      ],
      order: { repeat_sequence: 'ASC', created_at: 'ASC' },
      select: { id: true, parent_application_id: true, repeat_sequence: true },
    });
    if (descendants.length === 0) return;

    const newRoot = descendants[0];
    const affected = { id: In(descendants.map((d) => d.id)) };
    await captureDirectWrite(this.applicationRepo.manager, Application, affected, async () => {
      await this.applicationRepo.update(newRoot.id, {
        parent_application_id: null,
        root_application_id: null,
        repeat_sequence: 1,
      });

      for (const desc of descendants.slice(1)) {
        await this.applicationRepo.update(desc.id, {
          root_application_id: newRoot.id,
          ...(desc.parent_application_id === deletedId
            ? { parent_application_id: newRoot.id }
            : {}),
        });
      }
    });
  }
}
