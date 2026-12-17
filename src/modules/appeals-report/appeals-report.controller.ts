import { Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { AuditService } from '../audit/audit.service';
import { AppealsReportService } from './appeals-report.service';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

@Controller('appeals-report')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AppealsReportController {
  constructor(
    private readonly service: AppealsReportService,
    private readonly auditService: AuditService,
  ) {}

  /** "Мурожаатлар" kunlik hisoboti: ?date=YYYY-MM-DD&script=krill|lotin */
  @Get('docx')
  async exportDocx(
    @Query('date') date: string | undefined,
    @Query('script') script: string | undefined,
    @CurrentUser() currentUser: JwtAccessPayload | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { buffer, fileName, count } = await this.service.buildDocx(date, script, currentUser);

    const ua = req.headers?.['user-agent'];
    await this.auditService.log({
      user_id: currentUser?.sub ?? null,
      username: currentUser?.username ?? null,
      role: currentUser?.role ?? null,
      action: 'APPEALS_REPORT_DOWNLOAD',
      entity_type: 'appeals_report',
      entity_id: null,
      summary: `Murojaatlar hisobotini yuklab oldi: ${date} (${count} ta ariza)`,
      details: { date, script: script === 'lotin' ? 'lotin' : 'krill', count },
      method: 'GET',
      path: (req.path || '/appeals-report/docx').slice(0, 512),
      ip: (req.ip || '').replace(/^::ffff:/, '') || null,
      user_agent: typeof ua === 'string' ? ua : null,
      status_code: 200,
      is_success: true,
      severity: 'INFO',
      duration_ms: 0,
    });

    const safeAscii = fileName.replace(/[^\x20-\x7E]/g, '_');
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  }
}
