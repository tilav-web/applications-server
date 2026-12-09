import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, ILike, Repository } from 'typeorm';

import { assertNoDependencies } from '../../../common/database/dependency-guard.util';
import type { PaginatedResult } from '../../../common/interfaces/pagination.interface';
import type { JwtAccessPayload } from '../../../common/types/jwt-payload.interface';
import {
  escapeLikePattern,
  getApostropheVariants,
  isPgUniqueViolation,
  normalizeApostrophes,
} from '../../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../../common/utils/uzbek-latin.util';
import { StatisticsCacheService } from '../../redis/statistics-cache.service';
import { District } from '../districts/district.entity';
import { DEFAULT_QASHQADARYO_NEIGHBORHOODS } from '../seeds/qashqadaryo-data';
import { DEFAULT_QASHQADARYO_NEIGHBORHOOD_COORDS } from '../seeds/qashqadaryo-geo-coords';
import type { CreateNeighborhoodDto } from './dto/create-neighborhood.dto';
import type { UpdateNeighborhoodDto } from './dto/update-neighborhood.dto';
import type { UpdateNeighborhoodBoundaryDto } from './dto/update-neighborhood-boundary.dto';
import { Neighborhood, type NeighborhoodGeoJsonPolygon } from './neighborhood.entity';

export interface NeighborhoodBoundaryItem {
  id: string;
  name: string;
  district_id: string;
  latitude: number | null;
  longitude: number | null;
  boundary_geojson: NeighborhoodGeoJsonPolygon | null;
  boundary_area_km2: number | null;
  boundary_updated_at: string | null;
}

const MAX_BOUNDARY_VERTICES = 500;
const UZ_MIN_LAT = 36.5;
const UZ_MAX_LAT = 46.0;
const UZ_MIN_LON = 55.5;
const UZ_MAX_LON = 74.0;
const KM_PER_DEG_LAT = 111.32;

function roundCoord(val: number): number {
  return Math.round(val * 1_000_000) / 1_000_000;
}

function isPointInLonLatRing(lon: number, lat: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function computePolygonMetrics(ring: [number, number][]): {
  areaKm2: number;
  centerLat: number;
  centerLon: number;
} {
  // O'rtacha kenglik bo'yicha equirectangular proyeksiya (O'zbekiston hududi uchun <0.1% xatolik)
  let sumLat = 0;
  let sumLon = 0;
  const n = ring.length - 1; // yopiq halqada oxirgi nuqta birinchisi bilan bir xil
  for (let i = 0; i < n; i++) {
    sumLon += ring[i][0];
    sumLat += ring[i][1];
  }
  const avgLat = sumLat / n;
  const avgLon = sumLon / n;
  const kmPerDegLon = KM_PER_DEG_LAT * Math.cos((avgLat * Math.PI) / 180);

  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const x1 = (ring[i][0] - avgLon) * kmPerDegLon;
    const y1 = (ring[i][1] - avgLat) * KM_PER_DEG_LAT;
    const x2 = (ring[i + 1][0] - avgLon) * kmPerDegLon;
    const y2 = (ring[i + 1][1] - avgLat) * KM_PER_DEG_LAT;
    const cross = x1 * y2 - x2 * y1;
    area2 += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }

  const areaKm2 = Math.abs(area2) / 2;
  let centerLon = avgLon;
  let centerLat = avgLat;
  if (Math.abs(area2) > 1e-10) {
    centerLon = avgLon + cx / (3 * area2) / kmPerDegLon;
    centerLat = avgLat + cy / (3 * area2) / KM_PER_DEG_LAT;
  }

  // Botiq (L-shakl) poligonlarda markaz tashqariga tushib qolsa, ichki grid nuqtasini tanlaymiz
  if (!isPointInLonLatRing(centerLon, centerLat, ring)) {
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (let i = 0; i < n; i++) {
      if (ring[i][0] < minLon) minLon = ring[i][0];
      if (ring[i][0] > maxLon) maxLon = ring[i][0];
      if (ring[i][1] < minLat) minLat = ring[i][1];
      if (ring[i][1] > maxLat) maxLat = ring[i][1];
    }
    let bestScore = -1;
    const steps = 10;
    for (let gx = 1; gx < steps; gx++) {
      for (let gy = 1; gy < steps; gy++) {
        const testLon = minLon + ((maxLon - minLon) * gx) / steps;
        const testLat = minLat + ((maxLat - minLat) * gy) / steps;
        if (!isPointInLonLatRing(testLon, testLat, ring)) continue;
        let minDistSq = Infinity;
        for (let i = 0; i < n; i++) {
          const dx = (testLon - ring[i][0]) * kmPerDegLon;
          const dy = (testLat - ring[i][1]) * KM_PER_DEG_LAT;
          const d2 = dx * dx + dy * dy;
          if (d2 < minDistSq) minDistSq = d2;
        }
        if (minDistSq > bestScore) {
          bestScore = minDistSq;
          centerLon = testLon;
          centerLat = testLat;
        }
      }
    }
  }

  return {
    areaKm2: Math.round(areaKm2 * 1000) / 1000,
    centerLat: roundCoord(centerLat),
    centerLon: roundCoord(centerLon),
  };
}

export function validateAndNormalizeBoundaryGeoJson(raw: unknown): {
  geojson: NeighborhoodGeoJsonPolygon;
  areaKm2: number;
  centerLat: number;
  centerLon: number;
} {
  if (!raw || typeof raw !== 'object') {
    throw new BadRequestException('Chegara GeoJSON ma’lumoti noto‘g‘ri');
  }
  const obj = raw as { type?: unknown; coordinates?: unknown };
  if (obj.type !== 'Polygon' || !Array.isArray(obj.coordinates) || obj.coordinates.length === 0) {
    throw new BadRequestException('Chegara faqat GeoJSON Polygon formatida bo‘lishi shart');
  }
  const outerRaw = obj.coordinates[0];
  if (!Array.isArray(outerRaw) || outerRaw.length < 3) {
    throw new BadRequestException('Mahalla chegarasi kamida 3 ta nuqtadan iborat bo‘lishi kerak');
  }
  if (outerRaw.length > MAX_BOUNDARY_VERTICES) {
    throw new BadRequestException(
      `Nuqtalar soni juda ko‘p (maksimal ${MAX_BOUNDARY_VERTICES} ta nuqtaga ruxsat etiladi)`,
    );
  }

  const ring: [number, number][] = [];
  for (const pt of outerRaw) {
    if (!Array.isArray(pt) || pt.length < 2) {
      throw new BadRequestException(
        'Har bir chegara nuqtasi [uzunlik, kenglik] juftligi bo‘lishi shart',
      );
    }
    const lon = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
      throw new BadRequestException('Chegara koordinatalarida noto‘g‘ri son aniqlandi');
    }
    if (lat < UZ_MIN_LAT || lat > UZ_MAX_LAT || lon < UZ_MIN_LON || lon > UZ_MAX_LON) {
      throw new BadRequestException(
        'Chegara koordinatalari O‘zbekiston hududi doirasidan tashqarida',
      );
    }
    const rounded: [number, number] = [roundCoord(lon), roundCoord(lat)];
    const prev = ring[ring.length - 1];
    if (!prev || prev[0] !== rounded[0] || prev[1] !== rounded[1]) {
      ring.push(rounded);
    }
  }

  // Yopiq halqa (birinchi va oxirgi nuqta bir xil bo'lishi kerak)
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (!first || !last) {
    throw new BadRequestException('Chegara nuqtalari yetarli emas');
  }
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  if (ring.length < 4) {
    throw new BadRequestException(
      'Mahalla chegarasi kamida 3 ta alohida nuqtadan iborat bo‘lishi kerak',
    );
  }

  const { areaKm2, centerLat, centerLon } = computePolygonMetrics(ring);
  if (areaKm2 <= 0) {
    throw new BadRequestException('Mahalla chegarasining yuzasi 0 dan katta bo‘lishi shart');
  }

  return {
    geojson: { type: 'Polygon', coordinates: [ring] },
    areaKm2,
    centerLat,
    centerLon,
  };
}

function buildNeighborhoodCoordLookup(): Map<string, [number, number]> {
  const map = new Map<string, [number, number]>();
  for (const [key, coords] of Object.entries(DEFAULT_QASHQADARYO_NEIGHBORHOOD_COORDS)) {
    map.set(key.toLowerCase().trim(), coords);
  }
  return map;
}

@Injectable()
export class NeighborhoodsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NeighborhoodsService.name);

  constructor(
    @InjectRepository(Neighborhood)
    private readonly neighborhoodRepo: Repository<Neighborhood>,
    @InjectRepository(District)
    private readonly districtRepo: Repository<District>,
    @Optional()
    private readonly statsCache?: StatisticsCacheService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.seedDefaultNeighborhoods();
  }

  async seedDefaultNeighborhoods(): Promise<void> {
    try {
      const districts = await this.districtRepo.find();
      const districtMap = new Map<string, string>();
      const districtNameById = new Map<string, string>();
      for (const d of districts) {
        if (d.name) {
          districtMap.set(d.name.toLowerCase().trim(), d.id);
          districtNameById.set(d.id, d.name.trim());
        }
      }

      if (districtMap.size === 0) {
        this.logger.warn('Tumanlar topilmadi, mahallalarni kiritish keyinga qoldirildi');
        return;
      }

      const coordLookup = buildNeighborhoodCoordLookup();

      const totalNeighborhoods = await this.neighborhoodRepo.count();
      if (totalNeighborhoods === 0) {
        const existingNeighborhoods = await this.neighborhoodRepo.find({
          select: { name: true, district_id: true },
        });
        const existingKeySet = new Set(
          existingNeighborhoods.map((n) => `${n.district_id}_${n.name.toLowerCase().trim()}`),
        );

        const toInsert: Partial<Neighborhood>[] = [];
        for (const item of DEFAULT_QASHQADARYO_NEIGHBORHOODS) {
          const dId = districtMap.get(item.district.toLowerCase().trim());
          if (!dId) continue;

          const key = `${dId}_${item.name.toLowerCase().trim()}`;
          if (!existingKeySet.has(key)) {
            const coordKey = `${item.district.trim()}__${item.name.trim()}`.toLowerCase();
            const coords = coordLookup.get(coordKey);
            toInsert.push({
              name: item.name.trim(),
              district_id: dId,
              tracking_id: item.tracking_id || null,
              latitude: coords ? coords[0] : null,
              longitude: coords ? coords[1] : null,
            });
            existingKeySet.add(key);
          }
        }

        if (toInsert.length > 0) {
          const batchSize = 100;
          for (let i = 0; i < toInsert.length; i += batchSize) {
            const chunk = toInsert.slice(i, i + batchSize);
            await this.neighborhoodRepo.save(this.neighborhoodRepo.create(chunk));
          }
          this.logger.log(`Boshlang'ich ${toInsert.length} ta mahalla bazaga kiritildi`);
        }
      }

      // Mavjud mahallalarning bo'sh koordinatalarini to'ldirish (backfill)
      const missingCoords = await this.neighborhoodRepo
        .createQueryBuilder('n')
        .where('n.latitude IS NULL OR n.longitude IS NULL')
        .getMany();

      if (missingCoords.length > 0) {
        const toUpdate: Neighborhood[] = [];
        for (const n of missingCoords) {
          const dName = districtNameById.get(n.district_id);
          if (!dName) continue;
          const coordKey = `${dName}__${n.name.trim()}`.toLowerCase();
          const coords = coordLookup.get(coordKey);
          if (coords) {
            if (n.latitude == null) n.latitude = coords[0];
            if (n.longitude == null) n.longitude = coords[1];
            toUpdate.push(n);
          }
        }
        if (toUpdate.length > 0) {
          const batchSize = 100;
          for (let i = 0; i < toUpdate.length; i += batchSize) {
            await this.neighborhoodRepo.save(toUpdate.slice(i, i + batchSize));
          }
          this.logger.log(`Mavjud ${toUpdate.length} ta mahalla koordinatalari bazaga yozildi`);
        }
      }
    } catch (error) {
      this.logger.error('Boshlang‘ich mahallalarni kiritishda xatolik:', error);
    }
  }

  async create(dto: CreateNeighborhoodDto): Promise<Neighborhood> {
    const cleanName = normalizeApostrophes(cyrillicToLatinNormalized(dto.name || '')).trim();
    if (!cleanName) throw new BadRequestException('Mahalla nomi kiritilishi shart');
    const variants = getApostropheVariants(cleanName);
    const findExisting = () =>
      this.neighborhoodRepo.findOne({
        where: variants.map((v) => ({
          district_id: dto.district_id,
          name: ILike(escapeLikePattern(v)),
        })),
        relations: { district: { region: true } },
      });
    const existing = await findExisting();
    if (existing) return existing;

    const neighborhood = this.neighborhoodRepo.create({
      name: cleanName,
      district_id: dto.district_id,
      sector: dto.sector ?? null,
      latitude: dto.latitude ?? null,
      longitude: dto.longitude ?? null,
    });
    try {
      const saved = await this.neighborhoodRepo.save(neighborhood);
      return this.findOne(saved.id);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        const raceExisting = await findExisting();
        if (raceExisting) return raceExisting;
      }
      throw err;
    }
  }

  async findAll(
    page = 1,
    limit = 200,
    districtId?: string,
    search?: string,
  ): Promise<PaginatedResult<Neighborhood>> {
    const take = limit;
    const skip = (page - 1) * limit;

    let where: FindOptionsWhere<Neighborhood> | FindOptionsWhere<Neighborhood>[] = {};

    if (districtId && search && search.trim()) {
      const variants = getApostropheVariants(
        normalizeApostrophes(cyrillicToLatinNormalized(search.trim())),
      );
      where = variants.map((v) => ({
        district_id: districtId,
        name: ILike(`%${escapeLikePattern(v)}%`),
      }));
    } else if (districtId) {
      where = {
        district_id: districtId,
      };
    } else if (search && search.trim()) {
      const variants = getApostropheVariants(
        normalizeApostrophes(cyrillicToLatinNormalized(search.trim())),
      );
      where = variants.map((v) => ({
        name: ILike(`%${escapeLikePattern(v)}%`),
      }));
    }

    const [items, total] = await this.neighborhoodRepo.findAndCount({
      where,
      relations: {
        district: { region: true },
      },
      order: { name: 'ASC' },
      skip,
      take,
    });

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      items,
      meta: {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  async findOne(id: string): Promise<Neighborhood> {
    const neighborhood = await this.neighborhoodRepo.findOne({
      where: { id },
      relations: { district: { region: true } },
    });

    if (!neighborhood) {
      throw new NotFoundException(`Mahalla (ID: ${id}) topilmadi`);
    }

    return neighborhood;
  }

  async update(id: string, dto: UpdateNeighborhoodDto): Promise<Neighborhood> {
    const neighborhood = await this.findOne(id);
    const nextName =
      dto.name !== undefined
        ? normalizeApostrophes(cyrillicToLatinNormalized(dto.name)).trim()
        : neighborhood.name;
    const nextDistrictId =
      dto.district_id !== undefined ? dto.district_id : neighborhood.district_id;
    if (!nextName) throw new BadRequestException("Mahalla nomi bo'sh bo'lishi mumkin emas");

    const variants = getApostropheVariants(nextName);
    const existing = await this.neighborhoodRepo.findOne({
      where: variants.map((v) => ({
        district_id: nextDistrictId,
        name: ILike(escapeLikePattern(v)),
      })),
    });
    if (existing && existing.id !== id) {
      throw new BadRequestException(`Bu tumanda "${nextName}" mahallasi allaqachon mavjud`);
    }

    if (dto.name !== undefined) {
      neighborhood.name = nextName;
    }
    if (dto.district_id !== undefined) {
      neighborhood.district_id = nextDistrictId;
      delete (neighborhood as unknown as Record<string, unknown>).district;
    }
    if (dto.sector !== undefined) {
      neighborhood.sector = dto.sector;
    }
    if (dto.latitude !== undefined) {
      neighborhood.latitude = dto.latitude;
    }
    if (dto.longitude !== undefined) {
      neighborhood.longitude = dto.longitude;
    }
    await this.neighborhoodRepo.save(neighborhood);
    return this.findOne(id);
  }

  async remove(id: string): Promise<{ success: boolean; message: string }> {
    const neighborhood = await this.findOne(id);
    await assertNoDependencies(
      this.neighborhoodRepo.manager,
      `«${neighborhood.name}» mahallasi`,
      neighborhood.id,
      [
        { table: 'citizens', column: 'neighborhood_id', label: 'fuqaro' },
        { table: 'workplaces', column: 'neighborhood_id', label: 'ish joyi / tashkilot' },
        {
          table: 'detected_crimes',
          column: 'neighborhood_id',
          label: 'aniqlangan jinoyat',
          extraWhere: 'is_deleted = false',
        },
      ],
    );
    await this.neighborhoodRepo.remove(neighborhood);
    return { success: true, message: "Mahalla muvaffaqiyatli o'chirildi" };
  }

  async getBoundaries(districtId?: string): Promise<NeighborhoodBoundaryItem[]> {
    const load = async (): Promise<NeighborhoodBoundaryItem[]> => {
      const qb = this.neighborhoodRepo
        .createQueryBuilder('n')
        .select([
          'n.id',
          'n.name',
          'n.district_id',
          'n.latitude',
          'n.longitude',
          'n.boundary_geojson',
          'n.boundary_area_km2',
          'n.boundary_updated_at',
        ])
        .orderBy('n.name', 'ASC');

      if (districtId) {
        qb.where('n.district_id = :districtId', { districtId });
      }

      const rows = await qb.getMany();
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        district_id: r.district_id,
        latitude: r.latitude ?? null,
        longitude: r.longitude ?? null,
        boundary_geojson: r.boundary_geojson ?? null,
        boundary_area_km2: r.boundary_area_km2 ?? null,
        boundary_updated_at: r.boundary_updated_at ? r.boundary_updated_at.toISOString() : null,
      }));
    };

    if (!this.statsCache) {
      return load();
    }

    return this.statsCache.getOrCompute({
      domains: ['applications'],
      endpoint: 'neighborhood-boundaries',
      scopeKey: 'all',
      params: { districtId: districtId || 'all' },
      includeDayBucket: false,
      ttlSeconds: 300,
      compute: load,
    });
  }

  async updateBoundary(
    id: string,
    dto: UpdateNeighborhoodBoundaryDto,
    currentUser?: JwtAccessPayload,
  ): Promise<NeighborhoodBoundaryItem> {
    const neighborhood = await this.findOne(id);
    const { geojson, areaKm2, centerLat, centerLon } = validateAndNormalizeBoundaryGeoJson(
      dto.boundary_geojson,
    );

    const now = new Date();
    neighborhood.boundary_geojson = geojson;
    neighborhood.boundary_area_km2 = areaKm2;
    neighborhood.boundary_updated_at = now;
    neighborhood.boundary_updated_by = currentUser?.sub || null;

    if (dto.update_center !== false) {
      neighborhood.latitude = centerLat;
      neighborhood.longitude = centerLon;
    }

    await this.neighborhoodRepo.save(neighborhood);

    if (this.statsCache) {
      await this.statsCache.invalidate(['applications', 'criminal_cases', 'detected_crimes'], {
        reason: 'boundary_update',
      });
    }

    return {
      id: neighborhood.id,
      name: neighborhood.name,
      district_id: neighborhood.district_id,
      latitude: neighborhood.latitude ?? null,
      longitude: neighborhood.longitude ?? null,
      boundary_geojson: geojson,
      boundary_area_km2: areaKm2,
      boundary_updated_at: now.toISOString(),
    };
  }

  async deleteBoundary(
    id: string,
    currentUser?: JwtAccessPayload,
  ): Promise<NeighborhoodBoundaryItem> {
    const neighborhood = await this.findOne(id);
    const now = new Date();
    neighborhood.boundary_geojson = null;
    neighborhood.boundary_area_km2 = null;
    neighborhood.boundary_updated_at = now;
    neighborhood.boundary_updated_by = currentUser?.sub || null;

    await this.neighborhoodRepo.save(neighborhood);

    if (this.statsCache) {
      await this.statsCache.invalidate(['applications', 'criminal_cases', 'detected_crimes'], {
        reason: 'boundary_update',
      });
    }

    return {
      id: neighborhood.id,
      name: neighborhood.name,
      district_id: neighborhood.district_id,
      latitude: neighborhood.latitude ?? null,
      longitude: neighborhood.longitude ?? null,
      boundary_geojson: null,
      boundary_area_km2: null,
      boundary_updated_at: now.toISOString(),
    };
  }
}
