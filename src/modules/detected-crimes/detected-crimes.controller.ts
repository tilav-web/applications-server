import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { normalizePagination } from '../../common/utils/pagination.util';
import { DetectedCrimeStatusesService } from './detected-crime-statuses.service';
import { DetectedCrimesService } from './detected-crimes.service';
import { DetectionSourcesService } from './detection-sources.service';
import {
  CreateDetectedCrimeStatusDto,
  CreateDetectionSourceDto,
  CreateInvestigatingOrganDto,
  CreateInvestigatorDto,
  ExtendDetectedCrimeDeadlineDto,
  UpdateDetectedCrimeDto,
  UpdateDetectedCrimeStatusDto,
  UpdateDetectionSourceDto,
  UpdateInvestigatingOrganDto,
  UpdateInvestigatorDto,
} from './dto/detected-crimes.dto';
import { InvestigatingOrgansService } from './investigating-organs.service';
import { InvestigatorsService } from './investigators.service';

const REF_WRITE_ROLES = [Role.SUPER_ADMIN, Role.ADMIN, Role.STAFF, Role.INSPECTOR];
const CRIME_WRITE_ROLES = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.STAFF,
  Role.INSPECTOR,
  Role.DISTRICT_OFFICER,
  Role.OPERATOR,
];

@Controller('detected-crime-statuses')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DetectedCrimeStatusesController {
  constructor(private readonly service: DetectedCrimeStatusesService) {}

  @Get()
  findAll(@Query('include_inactive') includeInactive?: string) {
    return this.service.findAll(includeInactive === 'true');
  }

  @Post()
  @Roles(...REF_WRITE_ROLES)
  create(@Body() body: CreateDetectedCrimeStatusDto) {
    return this.service.create(body);
  }

  @Patch(':id')
  @Roles(...REF_WRITE_ROLES)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateDetectedCrimeStatusDto) {
    return this.service.update(id, body);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(id);
  }
}

@Controller('detection-sources')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DetectionSourcesController {
  constructor(private readonly service: DetectionSourcesService) {}

  @Get()
  findAll(@Query('include_inactive') includeInactive?: string) {
    return this.service.findAll(includeInactive === 'true');
  }

  @Post()
  @Roles(...REF_WRITE_ROLES)
  create(@Body() body: CreateDetectionSourceDto) {
    return this.service.create(body);
  }

  @Patch(':id')
  @Roles(...REF_WRITE_ROLES)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateDetectionSourceDto) {
    return this.service.update(id, body);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(id);
  }
}

@Controller('investigating-organs')
@UseGuards(JwtAuthGuard, RolesGuard)
export class InvestigatingOrgansController {
  constructor(private readonly service: InvestigatingOrgansService) {}

  @Get()
  findAll(
    @Query('search') search?: string,
    @Query('district_id') district_id?: string,
    @Query('include_inactive') includeInactive?: string,
  ) {
    return this.service.findAll({
      search,
      district_id,
      include_inactive: includeInactive === 'true',
    });
  }

  @Post()
  @Roles(...CRIME_WRITE_ROLES)
  create(@Body() body: CreateInvestigatingOrganDto) {
    return this.service.create(body);
  }

  @Patch(':id')
  @Roles(...REF_WRITE_ROLES)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateInvestigatingOrganDto) {
    return this.service.update(id, body);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(id);
  }
}

@Controller('investigators')
@UseGuards(JwtAuthGuard, RolesGuard)
export class InvestigatorsController {
  constructor(private readonly service: InvestigatorsService) {}

  @Get()
  findAll(
    @Query('search') search?: string,
    @Query('district_id') district_id?: string,
    @Query('investigating_organ_id') investigating_organ_id?: string,
    @Query('include_inactive') includeInactive?: string,
  ) {
    return this.service.findAll({
      search,
      district_id,
      investigating_organ_id,
      include_inactive: includeInactive === 'true',
    });
  }

  @Post()
  @Roles(...CRIME_WRITE_ROLES)
  create(@Body() body: CreateInvestigatorDto) {
    return this.service.create(body);
  }

  @Patch(':id')
  @Roles(...REF_WRITE_ROLES)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateInvestigatorDto) {
    return this.service.update(id, body);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(id);
  }
}

@Controller('detected-crimes')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DetectedCrimesController {
  constructor(private readonly service: DetectedCrimesService) {}

  @Get()
  findAll(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('district_id') district_id?: string,
    @Query('neighborhood_id') neighborhood_id?: string,
    @Query('crime_id') crime_id?: string,
    @Query('detection_source_id') detection_source_id?: string,
    @Query('crime_status_id') crime_status_id?: string,
    @Query('status_id') status_id?: string,
    @Query('qualification_type') qualification_type?: string,
    @Query('investigator_id') investigator_id?: string,
    @Query('investigating_organ_id') investigating_organ_id?: string,
    @Query('date_from') date_from?: string,
    @Query('date_to') date_to?: string,
    @Query('mine') mine?: string,
    @Query('sort_by') sort_by?: string,
    @Query('sort_order') sort_order?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const pagination = normalizePagination(page, limit, 15, 200);
    return this.service.findAll(
      {
        page: pagination.page,
        limit: pagination.limit,
        search,
        district_id,
        neighborhood_id,
        crime_id,
        detection_source_id,
        crime_status_id: crime_status_id || status_id,
        qualification_type,
        investigator_id,
        investigating_organ_id,
        date_from,
        date_to,
        mine,
        sort_by,
        sort_order,
      },
      currentUser,
    );
  }

  @Get('stats')
  getStats(
    @Query('search') search?: string,
    @Query('district_id') district_id?: string,
    @Query('neighborhood_id') neighborhood_id?: string,
    @Query('crime_id') crime_id?: string,
    @Query('detection_source_id') detection_source_id?: string,
    @Query('crime_status_id') crime_status_id?: string,
    @Query('status_id') status_id?: string,
    @Query('qualification_type') qualification_type?: string,
    @Query('investigator_id') investigator_id?: string,
    @Query('investigating_organ_id') investigating_organ_id?: string,
    @Query('date_from') date_from?: string,
    @Query('date_to') date_to?: string,
    @Query('mine') mine?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.getStats(currentUser, {
      search,
      district_id,
      neighborhood_id,
      crime_id,
      detection_source_id,
      crime_status_id: crime_status_id || status_id,
      qualification_type,
      investigator_id,
      investigating_organ_id,
      date_from,
      date_to,
      mine,
    });
  }

  @Get('officers')
  getOfficers() {
    return this.service.getOfficersList();
  }

  @Get('map-stats')
  getMapStats(
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('crime_method_id') crimeMethodId?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.getMapStats(
      { period, startDate, endDate, crimeMethodId: crimeMethodId?.trim() || undefined },
      currentUser,
    );
  }

  @Get('by-neighborhood/:neighborhoodId')
  findByNeighborhood(
    @Param('neighborhoodId', ParseUUIDPipe) neighborhoodId: string,
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('crime_category') crimeCategory?: string,
    @Query('crime_method_id') crimeMethodId?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.getNeighborhoodCrimes(
      neighborhoodId,
      {
        period,
        startDate,
        endDate,
        crimeCategory,
        crimeMethodId: crimeMethodId?.trim() || undefined,
      },
      currentUser,
    );
  }

  @Get('citizen/:citizenId')
  getByCitizen(
    @Param('citizenId', ParseUUIDPipe) citizenId: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.findByCitizenId(citizenId, currentUser);
  }

  @Get('citizen/:citizenId/repeat-check')
  checkRepeat(
    @Param('citizenId', ParseUUIDPipe) citizenId: string,
    @Query('exclude_id') excludeId?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.checkCitizenRepeatHistory(citizenId, excludeId, currentUser);
  }

  @Get('export/excel')
  exportExcel(
    @Res() res: Response,
    @Query('search') search?: string,
    @Query('district_id') district_id?: string,
    @Query('neighborhood_id') neighborhood_id?: string,
    @Query('crime_id') crime_id?: string,
    @Query('detection_source_id') detection_source_id?: string,
    @Query('crime_status_id') crime_status_id?: string,
    @Query('status_id') status_id?: string,
    @Query('qualification_type') qualification_type?: string,
    @Query('investigator_id') investigator_id?: string,
    @Query('investigating_organ_id') investigating_organ_id?: string,
    @Query('date_from') date_from?: string,
    @Query('date_to') date_to?: string,
    @Query('mine') mine?: string,
    @Query('sort_by') sort_by?: string,
    @Query('sort_order') sort_order?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.exportExcel(
      {
        search,
        district_id,
        neighborhood_id,
        crime_id,
        detection_source_id,
        crime_status_id: crime_status_id || status_id,
        qualification_type,
        investigator_id,
        investigating_organ_id,
        date_from,
        date_to,
        mine,
        sort_by,
        sort_order,
      },
      res,
      currentUser,
    );
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.findOne(id, currentUser);
  }

  @Patch(':id')
  @Roles(...CRIME_WRITE_ROLES)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateDetectedCrimeDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.update(id, body, currentUser);
  }

  @Post(':id/extend-deadline')
  @Roles(...CRIME_WRITE_ROLES)
  extendDeadline(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ExtendDetectedCrimeDeadlineDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.extendDeadline(id, body, currentUser);
  }
}
