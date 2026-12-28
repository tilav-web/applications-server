import { BadRequestException } from '@nestjs/common';
import type { Repository } from 'typeorm';

import { Role } from '../../../common/enums/role.enum';
import type { StatisticsCacheService } from '../../redis/statistics-cache.service';
import type { District } from '../districts/district.entity';
import type { Neighborhood } from './neighborhood.entity';
import { NeighborhoodsService, validateAndNormalizeBoundaryGeoJson } from './neighborhoods.service';

const VALID_SQUARE = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [65.78, 38.84],
      [65.79, 38.84],
      [65.79, 38.85],
      [65.78, 38.85],
    ] as [number, number][],
  ],
};

describe('validateAndNormalizeBoundaryGeoJson', () => {
  it('auto-closes ring, rounds coordinates, and computes realistic area and center', () => {
    const res = validateAndNormalizeBoundaryGeoJson(VALID_SQUARE);
    expect(res.geojson.type).toBe('Polygon');
    expect(res.geojson.coordinates[0]).toHaveLength(5);
    expect(res.geojson.coordinates[0][0]).toEqual(res.geojson.coordinates[0][4]);
    expect(res.areaKm2).toBeGreaterThan(0.9);
    expect(res.areaKm2).toBeLessThan(1.05);
    expect(res.centerLat).toBeCloseTo(38.845, 3);
    expect(res.centerLon).toBeCloseTo(65.785, 3);
  });

  it('rejects non-Polygon, too few vertices, or coordinates outside Uzbekistan', () => {
    expect(() => validateAndNormalizeBoundaryGeoJson({ type: 'Point', coordinates: [] })).toThrow(
      BadRequestException,
    );
    expect(() =>
      validateAndNormalizeBoundaryGeoJson({
        type: 'Polygon',
        coordinates: [
          [
            [65.78, 38.84],
            [65.79, 38.84],
          ],
        ],
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      validateAndNormalizeBoundaryGeoJson({
        type: 'Polygon',
        coordinates: [
          [
            [10.0, 10.0],
            [10.1, 10.0],
            [10.1, 10.1],
            [10.0, 10.0],
          ],
        ],
      }),
    ).toThrow(BadRequestException);
  });
});

describe('NeighborhoodsService boundary mutations', () => {
  it('saves normalized boundary, updates centroid, and invalidates Redis stats cache', async () => {
    const existing: Partial<Neighborhood> = {
      id: 'n-1',
      name: 'Nuriston MFY',
      district_id: 'd-1',
      latitude: null,
      longitude: null,
      boundary_geojson: null,
      boundary_area_km2: null,
    };

    const neighborhoodRepo = {
      findOne: jest.fn(() => Promise.resolve(existing)),
      save: jest.fn((entity: Neighborhood) => Promise.resolve(entity)),
    };
    const districtRepo = {};
    const statsCache = {
      invalidate: jest.fn(() => Promise.resolve(undefined)),
    };

    const service = new NeighborhoodsService(
      neighborhoodRepo as unknown as Repository<Neighborhood>,
      districtRepo as unknown as Repository<District>,
      statsCache as unknown as StatisticsCacheService,
    );

    const updated = await service.updateBoundary(
      'n-1',
      { boundary_geojson: VALID_SQUARE, update_center: true },
      { sub: 'auth-1', username: 'officer', role: Role.DISTRICT_OFFICER, is_root: false },
    );

    expect(neighborhoodRepo.save).toHaveBeenCalledTimes(1);
    expect(updated.boundary_geojson?.coordinates[0]).toHaveLength(5);
    expect(updated.latitude).toBeCloseTo(38.845, 3);
    expect(updated.longitude).toBeCloseTo(65.785, 3);
    expect(updated.boundary_area_km2).toBeGreaterThan(0.9);
    expect(statsCache.invalidate).toHaveBeenCalledWith(
      ['applications', 'criminal_cases', 'detected_crimes'],
      { reason: 'boundary_update' },
    );

    const cleared = await service.deleteBoundary('n-1', {
      sub: 'auth-1',
      username: 'officer',
      role: Role.DISTRICT_OFFICER,
      is_root: false,
    });
    expect(cleared.boundary_geojson).toBeNull();
    expect(cleared.boundary_area_km2).toBeNull();
    expect(statsCache.invalidate).toHaveBeenCalledTimes(2);
  });
});
