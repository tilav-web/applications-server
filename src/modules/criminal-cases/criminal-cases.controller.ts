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
import {
  parseOptionalBooleanFlag,
  parseOptionalReportNumber,
  parseOptionalTrimmed,
} from '../../common/utils/report-filter.util';
import { CriminalCasesService } from './criminal-cases.service';
import { CriminalCasesEnrichmentService } from './criminal-cases-enrichment.service';
import { CriminalCasesImportService, parseDetectedArticles } from './criminal-cases-import.service';
import {
  type CriminalCasesDistrictReportFilters,
  CriminalCasesStatisticsService,
} from './criminal-cases-statistics.service';
import {
  BulkCriminalCaseIdsDto,
  BulkCriminalCaseSolvedDto,
  CreateCriminalCaseDto,
  LinkApplicationsDto,
  UpdateCriminalCaseDto,
} from './dto/criminal-case.dto';

const WRITE_ROLES = [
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
    fileSize: 25 * 1024 * 1024, // 25 MB (import-jobs bilan bir xil)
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

@Controller('criminal-cases')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CriminalCasesController {
  constructor(
    private readonly service: CriminalCasesService,
    private readonly importService: CriminalCasesImportService,
    private readonly enrichmentService: CriminalCasesEnrichmentService,
    private readonly statisticsService: CriminalCasesStatisticsService,
  ) {}

  @Get()
  findAll(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('district_id') district_id?: string,
    @Query('crime_id') crime_id?: string,
    @Query('crime_method_id') crime_method_id?: string,
    @Query('crime_part') crime_part?: string,
    @Query('crime_band') crime_band?: string,
    @Query('procedural_stage') procedural_stage?: string,
    @Query('platform') platform?: string,
    @Query('has_data_quality_warning') has_data_quality_warning?: string,
    @Query('link_state') link_state?: 'all' | 'linked' | 'unlinked',
    @Query('is_solved') is_solved?: string,
    @Query('date_from') date_from?: string,
    @Query('date_to') date_to?: string,
    @Query('committed_from') committed_from?: string,
    @Query('committed_to') committed_to?: string,
    @Query('min_amount') min_amount?: string,
    @Query('max_amount') max_amount?: string,
    @Query('mine') mine?: string,
    @Query('sort_by') sort_by?: string,
    @Query('sort_order') sort_order?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const pagination = normalizePagination(page, limit, 25);
    return this.service.findAll(
      {
        ...pagination,
        search,
        district_id,
        crime_id,
        crime_method_id,
        crime_part,
        crime_band,
        procedural_stage,
        platform,
        has_data_quality_warning,
        link_state,
        is_solved,
        date_from,
        date_to,
        committed_from,
        committed_to,
        min_amount,
        max_amount,
        mine,
        sort_by,
        sort_order,
      },
      currentUser,
    );
  }

  @Get('export/excel')
  exportExcel(
    @Res() res: Response,
    @Query('search') search?: string,
    @Query('district_id') district_id?: string,
    @Query('crime_id') crime_id?: string,
    @Query('crime_method_id') crime_method_id?: string,
    @Query('crime_part') crime_part?: string,
    @Query('crime_band') crime_band?: string,
    @Query('procedural_stage') procedural_stage?: string,
    @Query('platform') platform?: string,
    @Query('has_data_quality_warning') has_data_quality_warning?: string,
    @Query('link_state') link_state?: 'all' | 'linked' | 'unlinked',
    @Query('is_solved') is_solved?: string,
    @Query('date_from') date_from?: string,
    @Query('date_to') date_to?: string,
    @Query('committed_from') committed_from?: string,
    @Query('committed_to') committed_to?: string,
    @Query('min_amount') min_amount?: string,
    @Query('max_amount') max_amount?: string,
    @Query('mine') mine?: string,
    @Query('sort_by') sort_by?: string,
    @Query('sort_order') sort_order?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.exportExcel(
      {
        search,
        district_id,
        crime_id,
        crime_method_id,
        crime_part,
        crime_band,
        procedural_stage,
        platform,
        has_data_quality_warning,
        link_state,
        is_solved,
        date_from,
        date_to,
        committed_from,
        committed_to,
        min_amount,
        max_amount,
        mine,
        sort_by,
        sort_order,
      },
      res,
      currentUser,
    );
  }

  private buildDistrictReportFilters(query: {
    min_amount?: string;
    max_amount?: string;
    crime_id?: string;
    crime_method_id?: string;
    procedural_stage?: string;
    platform?: string;
    is_solved?: string;
    link_state?: string;
  }): CriminalCasesDistrictReportFilters {
    const rawLink = query.link_state?.trim();
    const linkState = rawLink === 'linked' || rawLink === 'unlinked' ? rawLink : undefined;
    return {
      minAmount: parseOptionalReportNumber(query.min_amount),
      maxAmount: parseOptionalReportNumber(query.max_amount),
      crimeId: parseOptionalTrimmed(query.crime_id),
      crimeMethodId: parseOptionalTrimmed(query.crime_method_id),
      proceduralStage: parseOptionalTrimmed(query.procedural_stage),
      platform: parseOptionalTrimmed(query.platform),
      isSolved: parseOptionalBooleanFlag(query.is_solved),
      linkState,
    };
  }

  @Get('stats')
  getStats(
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('district_id') district_id?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.getStats({ period, startDate, endDate, district_id }, currentUser);
  }

  @Get('map-stats')
  getMapStats(
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('crime_method_id') crimeMethodId?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.statisticsService.getMapStats(
      { period, startDate, endDate, crimeMethodId: parseOptionalTrimmed(crimeMethodId) },
      currentUser,
    );
  }

  @Get('by-victim/:citizenId')
  findByVictimCitizen(
    @Param('citizenId', ParseUUIDPipe) citizenId: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.findByVictimCitizenId(citizenId, currentUser);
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
    return this.statisticsService.getNeighborhoodCases(
      neighborhoodId,
      {
        period,
        startDate,
        endDate,
        crimeCategory,
        crimeMethodId: parseOptionalTrimmed(crimeMethodId),
      },
      currentUser,
    );
  }

  @Get('district-report')
  getDistrictReport(
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('min_amount') min_amount?: string,
    @Query('max_amount') max_amount?: string,
    @Query('crime_id') crime_id?: string,
    @Query('crime_method_id') crime_method_id?: string,
    @Query('procedural_stage') procedural_stage?: string,
    @Query('platform') platform?: string,
    @Query('is_solved') is_solved?: string,
    @Query('link_state') link_state?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.statisticsService.getDistrictReport(
      period,
      startDate,
      endDate,
      currentUser,
      this.buildDistrictReportFilters({
        min_amount,
        max_amount,
        crime_id,
        crime_method_id,
        procedural_stage,
        platform,
        is_solved,
        link_state,
      }),
    );
  }

  @Get('district-report/export')
  exportDistrictReportExcel(
    @Res() res: Response,
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('min_amount') min_amount?: string,
    @Query('max_amount') max_amount?: string,
    @Query('crime_id') crime_id?: string,
    @Query('crime_method_id') crime_method_id?: string,
    @Query('procedural_stage') procedural_stage?: string,
    @Query('platform') platform?: string,
    @Query('is_solved') is_solved?: string,
    @Query('link_state') link_state?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.statisticsService.exportDistrictReportExcel({
      period,
      startDate,
      endDate,
      filters: this.buildDistrictReportFilters({
        min_amount,
        max_amount,
        crime_id,
        crime_method_id,
        procedural_stage,
        platform,
        is_solved,
        link_state,
      }),
      res,
      currentUser,
    });
  }

  @Post('import/preview')
  @Roles(...WRITE_ROLES)
  @UseInterceptors(FileInterceptor('file', EXCEL_UPLOAD_OPTIONS))
  previewImportExcel(@UploadedFile() file: Express.Multer.File) {
    const buffer = assertValidXlsxBuffer(file);
    return this.importService.previewArticles(buffer);
  }

  @Post('import')
  @Roles(...WRITE_ROLES)
  @UseInterceptors(FileInterceptor('file', EXCEL_UPLOAD_OPTIONS))
  importExcel(
    @UploadedFile() file: Express.Multer.File,
    @Body('detected_articles') detectedArticlesRaw?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const buffer = assertValidXlsxBuffer(file);
    return this.importService.importExcel(buffer, currentUser, undefined, {
      detectedArticles: parseDetectedArticles(detectedArticlesRaw),
    });
  }

  @Post('reanalyze')
  @Roles(Role.SUPER_ADMIN, Role.ADMIN)
  reanalyzeAll() {
    return this.enrichmentService.reanalyzeAll();
  }

  @Post('bulk-delete')
  @Roles(...WRITE_ROLES)
  bulkRemove(@Body() dto: BulkCriminalCaseIdsDto, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.bulkRemove(dto, currentUser);
  }

  @Patch('bulk-solved')
  @Roles(...WRITE_ROLES)
  bulkUpdateSolved(
    @Body() dto: BulkCriminalCaseSolvedDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.bulkUpdateSolved(dto, dto.is_solved, currentUser);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.findOne(id, currentUser);
  }

  @Get(':id/suggested-applications')
  getSuggestedApplications(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.getSuggestedApplications(id, currentUser);
  }

  @Get(':id/search-applications')
  searchLinkableApplications(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('search') search?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.searchLinkableApplications(id, search, currentUser);
  }

  @Post()
  @Roles(...WRITE_ROLES)
  create(@Body() dto: CreateCriminalCaseDto, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.create(dto, currentUser);
  }

  @Patch(':id')
  @Roles(...WRITE_ROLES)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCriminalCaseDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.update(id, dto, currentUser);
  }

  @Delete(':id')
  @Roles(...WRITE_ROLES)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.remove(id, currentUser);
  }

  @Post(':id/applications')
  @Roles(...WRITE_ROLES)
  linkApplications(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LinkApplicationsDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.linkApplications(id, dto.application_ids, currentUser);
  }

  @Delete(':id/applications/:applicationId')
  @Roles(...WRITE_ROLES)
  unlinkApplication(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.unlinkApplication(id, applicationId, currentUser);
  }
}
