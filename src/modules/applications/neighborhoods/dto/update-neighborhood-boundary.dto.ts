import { IsBoolean, IsObject, IsOptional } from 'class-validator';

import type { NeighborhoodGeoJsonPolygon } from '../neighborhood.entity';

export class UpdateNeighborhoodBoundaryDto {
  @IsObject({ message: 'Chegara GeoJSON obyekti bo‘lishi shart' })
  boundary_geojson: NeighborhoodGeoJsonPolygon;

  @IsOptional()
  @IsBoolean()
  update_center?: boolean;
}
