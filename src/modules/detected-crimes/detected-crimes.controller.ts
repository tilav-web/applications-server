import * as path from 'node:path';

import {
  BadRequestException,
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
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { memoryStorage } from 'multer';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { normalizePagination } from '../../common/utils/pagination.util';
import { toTashkentYmd } from '../../common/utils/tashkent-date.util';
import { DetectedCrimeStatusesService } from './detected-crime-statuses.service';
import { DetectedCrimesService } from './detected-crimes.service';
import { DetectedCrimesImportService } from './detected-crimes-import.service';
import { DetectedCrimesImportTemplateService } from './detected-crimes-import-template.service';
import { DetectionSourcesService } from './detection-sources.service';
import {
  BulkDetectedCrimeSelectionDto,
  BulkDetectedCrimeSolvedDto,
  CreateDetectedCrimeStatusDto,
  CreateDetectionSourceDto,
  CreateInvestigatingOrganDto,
  CreateInvestigatorDto,
  ExtendDetectedCrimeDeadlineDto,
  SaveDetectedCrimeDto,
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

const EXCEL_UPLOAD_OPTIONS = {
  storage: memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB
    files: 1,
  },
  fileFilter: (
    _req: unknown,
    file: Express.Multer.File,
    cb: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext !== '.xlsx') {
      cb(
        new BadRequestException('Faqat .xlsx (Excel) formatidagi fayllarni yuklash mumkin'),
        false,
      );
      return;
    }
    cb(null, true);
  },
};

function assertValidXlsxBuffer(file?: Express.Multer.File): Buffer {
  if (!file || !file.buffer || file.buffer.length < 4) {
    throw new BadRequestException('Excel fayli yuklanmadi yoki fayl bo‘sh');
  }
  const isZipMagic =
    file.buffer[0] === 0x50 &&
    file.buffer[1] === 0x4b &&
    file.buffer[2] === 0x03 &&
    file.buffer[3] === 0x04;
  if (!isZipMagic) {
    throw new BadRequestException(
      'Fayl tarkibi haqiqiy .xlsx (Excel) formatiga mos kelmadi. Iltimos, faylni qayta saqlab yuklang.',
    );
  }
  return file.buffer;
}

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
  constructor(
    private readonly service: DetectedCrimesService,
    private readonly importService: DetectedCrimesImportService,
    private readonly importTemplateService: DetectedCrimesImportTemplateService,
  ) {}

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
    @Query('is_solved') is_solved?: string,
    @Query('investigator_id') investigator_id?: string,
    @Query('investigating_organ_id') investigating_organ_id?: string,
    @Query('crime_gravity') crime_gravity?: string,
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
        is_solved,
        investigator_id,
        investigating_organ_id,
        crime_gravity,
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
    @Query('is_solved') is_solved?: string,
    @Query('investigator_id') investigator_id?: string,
    @Query('investigating_organ_id') investigating_organ_id?: string,
    @Query('crime_gravity') crime_gravity?: string,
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
      is_solved,
      investigator_id,
      investigating_organ_id,
      crime_gravity,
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
    @Query('is_solved') is_solved?: string,
    @Query('investigator_id') investigator_id?: string,
    @Query('investigating_organ_id') investigating_organ_id?: string,
    @Query('crime_gravity') crime_gravity?: string,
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
        is_solved,
        investigator_id,
        investigating_organ_id,
        crime_gravity,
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

  @Get('import/template')
  @Roles(...CRIME_WRITE_ROLES)
  async downloadImportTemplate(
    @Res() res: Response,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const workbook = await this.importTemplateService.generateTemplateWorkbook(currentUser);
    const dateStr = toTashkentYmd(new Date());
    const fileName = `Aniqlangan_Jinoyatlar_Import_Shabloni_${dateStr}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    await workbook.xlsx.write(res);
    res.end();
  }

  @Post('import/preview')
  @Roles(...CRIME_WRITE_ROLES)
  @UseInterceptors(FileInterceptor('file', EXCEL_UPLOAD_OPTIONS))
  previewImport(
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const buffer = assertValidXlsxBuffer(file);
    return this.importService.preview(buffer, currentUser);
  }

  @Post('import/commit')
  @Roles(...CRIME_WRITE_ROLES)
  @UseInterceptors(FileInterceptor('file', EXCEL_UPLOAD_OPTIONS))
  commitImport(
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const buffer = assertValidXlsxBuffer(file);
    return this.importService.commit(buffer, currentUser);
  }

  @Post('bulk-delete')
  @Roles(...CRIME_WRITE_ROLES)
  bulkRemove(
    @Body() dto: BulkDetectedCrimeSelectionDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.bulkRemove(dto, currentUser);
  }

  @Patch('bulk-solved')
  @Roles(...CRIME_WRITE_ROLES)
  bulkUpdateSolved(
    @Body() dto: BulkDetectedCrimeSolvedDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.bulkUpdateSolved(dto, dto.is_solved, currentUser);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.findOne(id, currentUser);
  }

  @Post()
  @Roles(...CRIME_WRITE_ROLES)
  create(@Body() body: SaveDetectedCrimeDto, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.create(body, currentUser);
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

  @Delete(':id')
  @Roles(...CRIME_WRITE_ROLES)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.remove(id, currentUser);
  }
}
