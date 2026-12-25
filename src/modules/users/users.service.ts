import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { DataSource, In, Repository } from 'typeorm';

import { Role } from '../../common/enums/role.enum';
import type { PaginatedResult } from '../../common/interfaces/pagination.interface';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import {
  buildDualScriptLikeParam,
  normalizeForDualScriptSearch,
  sqlDualScriptLike,
} from '../../common/utils/dual-script-search.util';
import { escapeLikePattern, isPgUniqueViolation } from '../../common/utils/normalization.util';
import { normalizePagination } from '../../common/utils/pagination.util';
import { assertRootSuperAdmin } from '../../common/utils/root-admin.util';
import { District } from '../applications/districts/district.entity';
import { Auth } from '../auth/auth.entity';
import { AuthService } from '../auth/auth.service';
import { ResponsibilitiesService } from '../responsibilities/responsibilities.service';
import { UserResponsibility } from '../responsibilities/user-responsibility.entity';
import type { CreateUserDto } from './dto/create-user.dto';
import type { UpdateUserDto } from './dto/update-user.dto';
import { User } from './user.entity';

export interface UserView {
  id: string;
  username: string;
  role: Role;
  is_root: boolean;
  first_name: string | null;
  last_name: string | null;
  phone_number: string | null;
  assigned_districts?: { id: string; name: string | null }[];
  assigned_crime_methods?: { id: string; name: string; group_name?: string }[];
  created_at: Date;
  updated_at: Date;
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Auth)
    private readonly authRepository: Repository<Auth>,
    @InjectRepository(District)
    private readonly districtRepository: Repository<District>,
    private readonly dataSource: DataSource,
    private readonly authService: AuthService,
    private readonly responsibilities: ResponsibilitiesService,
  ) {}

  private async assertRootSuperAdmin(currentUser?: JwtAccessPayload): Promise<void> {
    await assertRootSuperAdmin(this.authRepository, currentUser);
  }

  private mapAuthToUserView(
    auth: Auth,
    methods: NonNullable<UserView['assigned_crime_methods']> = [],
  ): UserView {
    return {
      id: auth.id,
      username: auth.username,
      role: auth.role,
      is_root: Boolean(auth.is_root),
      first_name: auth.user?.first_name || null,
      last_name: auth.user?.last_name || null,
      phone_number: auth.user?.phone_number || null,
      assigned_districts:
        auth.user?.assigned_districts?.map((d) => ({ id: d.id, name: d.name })) || [],
      assigned_crime_methods: methods,
      created_at: auth.created_at,
      updated_at: auth.updated_at,
    };
  }

  private async getUserViewById(id: string): Promise<UserView> {
    const auth = await this.authRepository.findOne({
      where: { id },
      relations: { user: { assigned_districts: true } },
    });
    if (!auth) {
      throw new NotFoundException('Hodim topilmadi');
    }
    const methods = await this.loadApplicationMethods([auth]);
    return this.mapAuthToUserView(auth, methods.get(auth.user?.id ?? ''));
  }

  /** Murojaatlar bo'yicha mas'ul bo'lgan jinoyat usullari (user_responsibilities — yagona manba) */
  private async loadApplicationMethods(
    auths: Auth[],
  ): Promise<Map<string, NonNullable<UserView['assigned_crime_methods']>>> {
    const out = new Map<string, NonNullable<UserView['assigned_crime_methods']>>();
    const userIds = auths.flatMap((a) => a.user?.id ?? []);
    if (userIds.length === 0) return out;
    const rows = await this.dataSource.getRepository(UserResponsibility).find({
      where: { user_id: In(userIds), entity_type: 'APPLICATION', criterion: 'CRIME_METHOD' },
      relations: { crime_method: true },
    });
    for (const { user_id, crime_method: m } of rows) {
      if (!m) continue;
      out.set(user_id, [
        ...(out.get(user_id) ?? []),
        { id: m.id, name: m.name, group_name: m.group_name },
      ]);
    }
    return out;
  }

  async findByAuthId(authId: string): Promise<User | null> {
    return this.userRepository.findOne({
      where: { auth_id: authId },
      relations: { assigned_districts: true },
    });
  }

  async createProfile(authId: string, profileData: Partial<User>): Promise<User> {
    const user = this.userRepository.create({
      ...profileData,
      auth_id: authId,
    });
    return this.userRepository.save(user);
  }

  async findAll(
    page = 1,
    limit = 10,
    search?: string,
    filters?: {
      role?: string;
      fullName?: string;
      username?: string;
      phoneNumber?: string;
      districtId?: string;
      crimeMethodId?: string;
    },
    currentUser?: JwtAccessPayload,
  ): Promise<PaginatedResult<UserView>> {
    await this.assertRootSuperAdmin(currentUser);

    const { page: safePage, limit: safeLimit } = normalizePagination(page, limit, 10, 100);
    const take = safeLimit;
    const skip = (safePage - 1) * safeLimit;

    const query = this.authRepository
      .createQueryBuilder('auth')
      .leftJoinAndSelect('auth.user', 'user')
      .leftJoinAndSelect('user.assigned_districts', 'districts')
      .orderBy('auth.is_root', 'DESC')
      .addOrderBy('auth.created_at', 'DESC')
      .skip(skip)
      .take(take);

    if (filters?.role?.trim()) {
      query.andWhere('auth.role = :role', { role: filters.role.trim() });
    }
    if (filters?.fullName?.trim()) {
      const hasDual = normalizeForDualScriptSearch(filters.fullName.trim()).length > 0;
      query.andWhere(
        `(CONCAT_WS(' ', user.last_name, user.first_name) ILIKE :fullName${
          hasDual
            ? ` OR ${sqlDualScriptLike("CONCAT_WS(' ', user.last_name, user.first_name)", 'fullNameDual')}`
            : ''
        })`,
        {
          fullName: `%${escapeLikePattern(filters.fullName.trim())}%`,
          fullNameDual: buildDualScriptLikeParam(filters.fullName.trim()),
        },
      );
    }
    if (filters?.username?.trim()) {
      const cleanU = filters.username.trim().replace(/^@/, '');
      if (cleanU) {
        query.andWhere('auth.username ILIKE :uName', {
          uName: `%${escapeLikePattern(cleanU)}%`,
        });
      }
    }
    if (filters?.phoneNumber?.trim()) {
      const cleanP = filters.phoneNumber.replace(/\D/g, '') || filters.phoneNumber.trim();
      query.andWhere('user.phone_number ILIKE :uPhone', {
        uPhone: `%${escapeLikePattern(cleanP)}%`,
      });
    }
    if (filters?.districtId?.trim()) {
      query.andWhere(
        'EXISTS (SELECT 1 FROM user_assigned_districts uad WHERE uad.user_id = user.id AND uad.district_id = :uDistrictId)',
        {
          uDistrictId: filters.districtId.trim(),
        },
      );
    }
    if (filters?.crimeMethodId?.trim()) {
      query.andWhere(
        'EXISTS (SELECT 1 FROM user_responsibilities ur WHERE ur.user_id = user.id AND ur.crime_method_id = :uCrimeMethodId)',
        {
          uCrimeMethodId: filters.crimeMethodId.trim(),
        },
      );
    }

    if (search && search.trim()) {
      const q = `%${escapeLikePattern(search.trim())}%`;
      const hasDual = normalizeForDualScriptSearch(search.trim()).length > 0;
      const qDual = buildDualScriptLikeParam(search.trim());
      query.andWhere(
        `(auth.username ILIKE :q OR user.first_name ILIKE :q OR user.last_name ILIKE :q OR user.phone_number ILIKE :q${
          hasDual
            ? ` OR ${sqlDualScriptLike('user.first_name', 'qDual')} OR ${sqlDualScriptLike('user.last_name', 'qDual')} OR ${sqlDualScriptLike("CONCAT_WS(' ', user.last_name, user.first_name)", 'qDual')}`
            : ''
        })`,
        { q, qDual },
      );
    }

    const [authList, total] = await query.getManyAndCount();

    const methods = await this.loadApplicationMethods(authList);
    const items: UserView[] = authList.map((auth) =>
      this.mapAuthToUserView(auth, methods.get(auth.user?.id ?? '')),
    );

    const totalPages = Math.ceil(total / safeLimit) || 1;

    return {
      items,
      meta: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages,
        hasNextPage: safePage < totalPages,
        hasPreviousPage: safePage > 1,
      },
    };
  }

  async findOne(id: string, currentUser?: JwtAccessPayload): Promise<UserView> {
    await this.assertRootSuperAdmin(currentUser);
    return this.getUserViewById(id);
  }

  async create(dto: CreateUserDto, currentUser?: JwtAccessPayload): Promise<UserView> {
    await this.assertRootSuperAdmin(currentUser);

    const username = dto.username?.trim();
    if (!username) {
      throw new BadRequestException("Login (username) bo'sh bo'lishi mumkin emas");
    }

    const existing = await this.authRepository.findOne({ where: { username } });
    if (existing) {
      throw new BadRequestException('Bunday loginli (username) hodim allaqachon mavjud');
    }

    const hashedPassword = await bcrypt.hash(dto.password, 10);

    let savedAuthId: string;
    try {
      savedAuthId = await this.dataSource.transaction(async (manager) => {
        const authRepo = manager.getRepository(Auth);
        const userRepo = manager.getRepository(User);
        const districtRepo = manager.getRepository(District);

        const auth = authRepo.create({
          username,
          password: hashedPassword,
          role: dto.role || Role.STAFF,
          is_root: false,
        });
        const savedAuth = await authRepo.save(auth);

        let assignedDistricts: District[] = [];
        if (dto.assigned_district_ids && dto.assigned_district_ids.length > 0) {
          assignedDistricts = await districtRepo.findBy({
            id: In(dto.assigned_district_ids),
          });
        }

        const user = userRepo.create({
          auth_id: savedAuth.id,
          first_name: dto.first_name || null,
          last_name: dto.last_name || null,
          phone_number: dto.phone_number || null,
          assigned_districts: assignedDistricts,
        });
        await userRepo.save(user);

        return savedAuth.id;
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new BadRequestException('Bunday loginli (username) hodim allaqachon mavjud');
      }
      throw err;
    }

    if (dto.assigned_crime_method_ids?.length) {
      await this.responsibilities.replaceApplicationMethods(
        savedAuthId,
        dto.assigned_crime_method_ids,
        currentUser!.sub,
        'ADMIN',
      );
    }
    return this.getUserViewById(savedAuthId);
  }

  async update(id: string, dto: UpdateUserDto, currentUser?: JwtAccessPayload): Promise<UserView> {
    await this.assertRootSuperAdmin(currentUser);

    const auth = await this.authRepository.findOne({
      where: { id },
      relations: { user: { assigned_districts: true } },
    });
    if (!auth) {
      throw new NotFoundException('Hodim topilmadi');
    }

    if (auth.is_root) {
      if (currentUser?.sub !== auth.id) {
        throw new ForbiddenException(
          'Asosiy (Root) Super Admin hisobini boshqa hodim tahrirlay olmaydi',
        );
      }
      if (dto.role && dto.role !== Role.SUPER_ADMIN) {
        throw new ForbiddenException("Asosiy (Root) Super Admin rolini o'zgartirib bo'lmaydi");
      }
    }

    let shouldRevokeSessions = false;

    if (dto.username !== undefined) {
      const nextUsername = dto.username.trim();
      if (!nextUsername) {
        throw new BadRequestException("Login (username) bo'sh bo'lishi mumkin emas");
      }
      if (nextUsername !== auth.username) {
        const existing = await this.authRepository.findOne({ where: { username: nextUsername } });
        if (existing) {
          throw new BadRequestException('Ushbu login band');
        }
        auth.username = nextUsername;
        shouldRevokeSessions = true;
      }
    }

    if (dto.password) {
      auth.password = await bcrypt.hash(dto.password, 10);
      auth.hashed_refresh_token = null;
      shouldRevokeSessions = true;
    }

    if (dto.role && dto.role !== auth.role) {
      auth.role = dto.role;
      auth.hashed_refresh_token = null;
      shouldRevokeSessions = true;
    }

    if (shouldRevokeSessions) {
      auth.hashed_refresh_token = null;
    }

    const persistUpdate = async (
      txAuthRepo: Repository<Auth>,
      txUserRepo: Repository<User>,
      txDistrictRepo: Repository<District>,
    ) => {
      await txAuthRepo.save(auth);

      let user = auth.user;
      if (!user) {
        user = txUserRepo.create({
          auth_id: auth.id,
        });
      }

      if (dto.first_name !== undefined) user.first_name = dto.first_name;
      if (dto.last_name !== undefined) user.last_name = dto.last_name;
      if (dto.phone_number !== undefined) user.phone_number = dto.phone_number;

      if (dto.assigned_district_ids !== undefined) {
        if (dto.assigned_district_ids.length > 0) {
          user.assigned_districts = await txDistrictRepo.findBy({
            id: In(dto.assigned_district_ids),
          });
        } else {
          user.assigned_districts = [];
        }
      }

      await txUserRepo.save(user);
    };

    try {
      if (typeof this.dataSource?.transaction === 'function') {
        await this.dataSource.transaction(async (manager) => {
          await persistUpdate(
            manager.getRepository(Auth),
            manager.getRepository(User),
            manager.getRepository(District),
          );
        });
      } else {
        await persistUpdate(this.authRepository, this.userRepository, this.districtRepository);
      }
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new BadRequestException('Ushbu login band');
      }
      throw err;
    }

    if (dto.assigned_crime_method_ids !== undefined) {
      await this.responsibilities.replaceApplicationMethods(
        auth.id,
        dto.assigned_crime_method_ids,
        currentUser!.sub,
        'ADMIN',
      );
    }

    if (shouldRevokeSessions) {
      await this.authService.revokeUserTokens(auth.id);
    } else {
      await this.authService.invalidateProfileCache(auth.id);
    }

    return this.getUserViewById(auth.id);
  }

  async remove(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<{ success: boolean; message: string }> {
    await this.assertRootSuperAdmin(currentUser);

    const auth = await this.authRepository.findOne({ where: { id } });
    if (!auth) {
      throw new NotFoundException('Hodim topilmadi');
    }
    if (auth.is_root) {
      throw new ForbiddenException("Asosiy (Root) Super Admin hisobini o'chirib bo'lmaydi");
    }
    if (currentUser?.sub === auth.id) {
      throw new ForbiddenException("O'zingizning hisobingizni o'chira olmaysiz");
    }
    await this.authRepository.remove(auth);
    await this.authService.revokeUserTokens(id);
    return { success: true, message: "Hodim o'chirildi" };
  }

  async getStats(currentUser?: JwtAccessPayload): Promise<{
    total: number;
    withDistrictsCount: number;
    rootCount: number;
    byRole: Array<{ role: string; count: number; percent: number }>;
  }> {
    await this.assertRootSuperAdmin(currentUser);

    const auths = await this.authRepository.find({
      relations: { user: { assigned_districts: true } },
    });

    const total = auths.length;
    let withDistrictsCount = 0;
    let rootCount = 0;
    const roleCounts = new Map<string, number>();

    for (const a of auths) {
      if (a.is_root) rootCount += 1;
      if ((a.user?.assigned_districts?.length || 0) > 0) withDistrictsCount += 1;
      const r = a.role || 'STAFF';
      roleCounts.set(r, (roleCounts.get(r) || 0) + 1);
    }

    const byRole = Array.from(roleCounts.entries())
      .map(([role, count]) => ({
        role,
        count,
        percent: total > 0 ? Math.round((count / total) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    return {
      total,
      withDistrictsCount,
      rootCount,
      byRole,
    };
  }
}
