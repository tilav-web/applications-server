import { ForbiddenException } from '@nestjs/common';
import type { Repository } from 'typeorm';

import type { Auth } from '../../modules/auth/auth.entity';
import { Role } from '../enums/role.enum';
import type { JwtAccessPayload } from '../types/jwt-payload.interface';

/** Hodimlarni boshqarish faqat Root Super Admin'ga ruxsat etilgan (JWT emas, baza tekshiriladi) */
export async function assertRootSuperAdmin(
  authRepo: Repository<Auth>,
  currentUser?: JwtAccessPayload,
): Promise<void> {
  const caller = currentUser?.sub
    ? await authRepo.findOne({
        where: { id: currentUser.sub },
        select: { id: true, role: true, is_root: true },
      })
    : null;
  if (!caller || caller.role !== Role.SUPER_ADMIN || !caller.is_root) {
    throw new ForbiddenException(
      'Hodimlarni boshqarish faqat Asosiy (Root) Super Admin ga ruxsat etilgan',
    );
  }
}
