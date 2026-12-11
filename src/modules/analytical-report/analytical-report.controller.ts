import { Body, Controller, Get, HttpCode, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AnalyticalReportDocxDto } from './analytical-report.dto';
import { AnalyticalReportService } from './analytical-report.service';
import { buildAnalyticalReportDocx } from './analytical-report.util';

@Controller('analytical-report')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AnalyticalReportController {
  constructor(private readonly service: AnalyticalReportService) {}

  /** Tanlangan davr bo'yicha hisobot ko'rsatkichlari (dialogda tahrirlash uchun). */
  @Get('summary')
  getSummary(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.service.getSummary(startDate, endDate, currentUser);
  }

  /** Tahrirlangan ko'rsatkichlardan "Таҳлилий маълумот" DOCX faylini yasaydi. */
  @Post('docx')
  @HttpCode(200)
  async exportDocx(@Body() body: AnalyticalReportDocxDto, @Res() res: Response) {
    const buffer = await buildAnalyticalReportDocx(body);
    const fileName = `tahliliy-malumot_${body.startDate}_${body.endDate}.docx`;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  }
}
