import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';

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
import { extractDamageFromText } from '../criminal-cases/criminal-cases.utils';
import { ApplicationsService } from './applications.service';
import { ApplicationsRealtimeService } from './applications-realtime.service';
import type { ApplicationsDistrictReportFilters } from './applications-statistics.service';
import { BulkUpdateStatusDto } from './dto/bulk-update-status.dto';
import { CreateApplicationDto } from './dto/create-application.dto';
import { ExportCyberControlDto } from './dto/export-cybercontrol.dto';
import { ExtendDeadlineDto } from './dto/extend-deadline.dto';
import { ExtractDamageDto } from './dto/extract-damage.dto';
import { ToggleExternalSystemDto } from './dto/toggle-external-system.dto';
import { UpdateApplicationDto } from './dto/update-application.dto';
import {
  BulkApplicationSelectionDto,
  BulkUpdateRowColorDto,
  UpdateRowColorDto,
} from './dto/update-row-color.dto';
import { APPLICATION_MASTER_TEMPLATE } from './schemas/default-application-template.schema';

@Controller('applications')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ApplicationsController {
  constructor(
    private readonly applicationsService: ApplicationsService,
    private readonly realtimeService: ApplicationsRealtimeService,
  ) {}

  @Post()
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  create(@Body() dto: CreateApplicationDto, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.applicationsService.create(dto, currentUser);
  }

  /** Fabuladan zarar summasi. Matnda shaxsiy ma'lumot bor: auditga yozilmaydi */
  @Post('extract-damage')
  @HttpCode(200)
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  extractDamage(@Body() body: ExtractDamageDto) {
    const { damageAmount, damageCurrency } = extractDamageFromText(body.text);
    return { amount: damageAmount, currency: damageCurrency };
  }

  @Get()
  findAll(
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('status_id') status_id?: string,
    @Query('district_id') district_id?: string,
    @Query('crime_id') crime_id?: string,
    @Query('crime_method_id') crime_method_id?: string,
    @Query('application_number') application_number?: string,
    @Query('citizen_name') citizen_name?: string,
    @Query('card_number') card_number?: string,
    @Query('phone_number') phone_number?: string,
    @Query('description') description?: string,
    @Query('date') date?: string,
    @Query('date_from') date_from?: string,
    @Query('date_to') date_to?: string,
    @Query('min_amount') min_amount?: string,
    @Query('max_amount') max_amount?: string,
    @Query('relations_filter') relations_filter?: string,
    @Query('sla_filter') sla_filter?: string,
    @Query('repeat_type') repeat_type?: string,
    @Query('awareness_status_id') awareness_status_id?: string,
    @Query('external_system_id') external_system_id?: string,
    @Query('external_system_status') external_system_status?: string,
    @Query('missing_external_system_id') missing_external_system_id?: string,
    @Query('row_color') row_color?: string,
    @Query('has_criminal_case') has_criminal_case?: string,
    @Query('informed') informed?: string,
    @Query('mine') mine?: string,
    @Query('quality_issue') quality_issue?: string,
    @Query('sort_by') sort_by?: string,
    @Query('sort_order') sort_order?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const pagination = normalizePagination(page, limit, 10);
    return this.applicationsService.findAll(
      {
        page: pagination.page,
        limit: pagination.limit,
        search,
        status,
        status_id,
        district_id,
        crime_id,
        crime_method_id,
        application_number,
        citizen_name,
        card_number,
        phone_number,
        description,
        date,
        date_from,
        date_to,
        min_amount,
        max_amount,
        relations_filter,
        sla_filter,
        repeat_type,
        awareness_status_id,
        external_system_id,
        external_system_status,
        missing_external_system_id,
        row_color,
        has_criminal_case,
        informed,
        mine,
        quality_issue,
        sort_by,
        sort_order,
      },
      10,
      undefined,
      undefined,
      currentUser,
    );
  }

  /**
   * Real-vaqt SSE oqimi: arizalar qatori rangi o'zgarganda barcha online hodimlarga
   * darhol yetkazish va online hodimlar sonini yuborish.
   */
  @Get('events/stream')
  @SkipThrottle()
  async streamEvents(
    @Req() req: Request,
    @Res() res: Response,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const allowedDistrictIds = await this.applicationsService.getRealtimeDistrictScope(currentUser);
    const unregister = this.realtimeService.registerClient(
      res,
      currentUser?.sub || 'anonymous',
      allowedDistrictIds,
    );
    req.on('close', unregister);
    res.on('close', unregister);
  }

  @Get('sla/overview')
  getSlaOverview(@CurrentUser() currentUser?: JwtAccessPayload) {
    return this.applicationsService.getSlaOverview(currentUser);
  }

  @Post(':id/extend-deadline')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  extendDeadline(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ExtendDeadlineDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.extendDeadline(id, body, currentUser);
  }

  /**
   * Frontend Form Builder / Dynamic Template uchun sxemani olish:
   * Master shablon va uning barcha sub-shablonlari (Fuqarolar, Jinoyatlar, Kartalar, O'tkazmalar)
   */
  @Get('template/schema')
  getTemplateSchema() {
    return APPLICATION_MASTER_TEMPLATE;
  }

  @Get('statistics')
  getStatistics(
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('crime_method_id') crimeMethodId?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.getStatistics(
      period,
      startDate,
      endDate,
      currentUser,
      parseOptionalTrimmed(crimeMethodId),
    );
  }

  /**
   * Faqat xarita uchun yengil javob (tuman/mahalla kesimi). To'liq `statistics` bilan bir xil
   * server keshidan foydalanadi, lekin timeline, providerlar, oxirgi arizalar kabi og'ir
   * bo'limlarni qaytarmaydi.
   */
  @Get('map-stats')
  getMapStats(
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('crime_method_id') crimeMethodId?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.getMapStats(
      period,
      startDate,
      endDate,
      currentUser,
      parseOptionalTrimmed(crimeMethodId),
    );
  }

  private buildDistrictReportFilters(query: {
    min_amount?: string;
    max_amount?: string;
    crime_id?: string;
    crime_method_id?: string;
    status?: string;
    repeat_type?: string;
    has_criminal_case?: string;
    sla_filter?: string;
    informed?: string;
  }): ApplicationsDistrictReportFilters {
    return {
      minAmount: parseOptionalReportNumber(query.min_amount),
      maxAmount: parseOptionalReportNumber(query.max_amount),
      crimeId: parseOptionalTrimmed(query.crime_id),
      crimeMethodId: parseOptionalTrimmed(query.crime_method_id),
      status: parseOptionalTrimmed(query.status),
      repeatType: parseOptionalTrimmed(query.repeat_type),
      hasCriminalCase: parseOptionalBooleanFlag(query.has_criminal_case),
      slaFilter: parseOptionalTrimmed(query.sla_filter),
      informed: parseOptionalBooleanFlag(query.informed),
    };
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
    @Query('status') status?: string,
    @Query('repeat_type') repeat_type?: string,
    @Query('has_criminal_case') has_criminal_case?: string,
    @Query('sla_filter') sla_filter?: string,
    @Query('informed') informed?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.getDistrictReport(
      period,
      startDate,
      endDate,
      currentUser,
      this.buildDistrictReportFilters({
        min_amount,
        max_amount,
        crime_id,
        crime_method_id,
        status,
        repeat_type,
        has_criminal_case,
        sla_filter,
        informed,
      }),
    );
  }

  @Get('district-report/export')
  async exportDistrictReport(
    @Res() res: Response,
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('expandedCrimeIds') expandedCrimeIds?: string,
    @Query('min_amount') min_amount?: string,
    @Query('max_amount') max_amount?: string,
    @Query('crime_id') crime_id?: string,
    @Query('crime_method_id') crime_method_id?: string,
    @Query('status') status?: string,
    @Query('repeat_type') repeat_type?: string,
    @Query('has_criminal_case') has_criminal_case?: string,
    @Query('sla_filter') sla_filter?: string,
    @Query('informed') informed?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const parsedExpanded = expandedCrimeIds
      ? expandedCrimeIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    return this.applicationsService.exportDistrictReportExcel({
      period,
      startDate,
      endDate,
      expandedCrimeIds: parsedExpanded,
      filters: this.buildDistrictReportFilters({
        min_amount,
        max_amount,
        crime_id,
        crime_method_id,
        status,
        repeat_type,
        has_criminal_case,
        sla_filter,
        informed,
      }),
      res,
      currentUser,
    });
  }

  @Get('by-citizen/:citizenId')
  findByCitizen(
    @Param('citizenId', ParseUUIDPipe) citizenId: string,
    @Query('exclude_id') excludeId?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.findByCitizen(citizenId, excludeId, currentUser);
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
    return this.applicationsService.getNeighborhoodApplications(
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

  @Get(':id/chain')
  getChain(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.applicationsService.getApplicationChain(id, currentUser);
  }

  @Get(':id/relations')
  getRelations(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.getRelations(id, currentUser);
  }

  @Post('export/cybercontrol-template')
  async exportCyberControlTemplate(
    @Body() dto: ExportCyberControlDto,
    @Res() res: Response,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.exportCyberControlTemplate(dto.ids, res, currentUser);
  }

  @Get('export/excel')
  async exportExcel(
    @Res() res: Response,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('status_id') status_id?: string,
    @Query('district_id') district_id?: string,
    @Query('crime_id') crime_id?: string,
    @Query('crime_method_id') crime_method_id?: string,
    @Query('application_number') application_number?: string,
    @Query('citizen_name') citizen_name?: string,
    @Query('card_number') card_number?: string,
    @Query('phone_number') phone_number?: string,
    @Query('description') description?: string,
    @Query('date') date?: string,
    @Query('date_from') date_from?: string,
    @Query('date_to') date_to?: string,
    @Query('min_amount') min_amount?: string,
    @Query('max_amount') max_amount?: string,
    @Query('relations_filter') relations_filter?: string,
    @Query('repeat_type') repeat_type?: string,
    @Query('awareness_status_id') awareness_status_id?: string,
    @Query('external_system_id') external_system_id?: string,
    @Query('external_system_status') external_system_status?: string,
    @Query('missing_external_system_id') missing_external_system_id?: string,
    @Query('row_color') row_color?: string,
    @Query('has_criminal_case') has_criminal_case?: string,
    @Query('mine') mine?: string,
    @Query('sla_filter') sla_filter?: string,
    @Query('informed') informed?: string,
    @Query('quality_issue') quality_issue?: string,
    @Query('sort_by') sort_by?: string,
    @Query('sort_order') sort_order?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.exportToExcel(
      {
        search,
        status,
        status_id,
        district_id,
        crime_id,
        crime_method_id,
        application_number,
        citizen_name,
        card_number,
        phone_number,
        description,
        date,
        date_from,
        date_to,
        min_amount,
        max_amount,
        relations_filter,
        repeat_type,
        awareness_status_id,
        external_system_id,
        external_system_status,
        missing_external_system_id,
        row_color,
        has_criminal_case,
        mine,
        sla_filter,
        informed,
        quality_issue,
        sort_by,
        sort_order,
      },
      res,
      currentUser,
    );
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.applicationsService.findOne(id, currentUser);
  }

  @Post('bulk/delete')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  bulkRemove(
    @Body() body: BulkApplicationSelectionDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.bulkRemove(body, currentUser);
  }

  @Patch('bulk/status')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  bulkUpdateStatus(
    @Body() body: BulkUpdateStatusDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.bulkUpdateStatus(body, currentUser);
  }

  @Patch('bulk/row-color')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  bulkUpdateRowColor(
    @Body() body: BulkUpdateRowColorDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.bulkUpdateRowColor(body, body.row_color, currentUser);
  }

  @Patch(':id/row-color')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  updateRowColor(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateRowColorDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.updateRowColor(id, body.row_color, currentUser);
  }

  @Patch(':id/external-systems')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  toggleExternalSystem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ToggleExternalSystemDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.toggleExternalSystem(
      id,
      body.external_system_id,
      Boolean(body.entered),
      currentUser,
    );
  }

  @Patch(':id')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateApplicationDto,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.applicationsService.update(id, dto, currentUser);
  }

  @Delete(':id')
  @Roles(
    Role.SUPER_ADMIN,
    Role.ADMIN,
    Role.STAFF,
    Role.INSPECTOR,
    Role.OPERATOR,
    Role.DISTRICT_OFFICER,
  )
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.applicationsService.remove(id, currentUser);
  }
}
