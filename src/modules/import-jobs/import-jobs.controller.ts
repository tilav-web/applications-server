import * as path from 'node:path';

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../common/types/jwt-payload.interface';
import { parseDetectedArticles } from '../criminal-cases/criminal-cases-import.service';
import type { ImportJobEntityType } from './import-job.types';
import { ImportJobsService } from './import-jobs.service';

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
    fileSize: 25 * 1024 * 1024, // 25 MB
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

@Controller('import-jobs')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ImportJobsController {
  constructor(private readonly importJobsService: ImportJobsService) {}

  @Post('upload')
  @Roles(...WRITE_ROLES)
  @UseInterceptors(FileInterceptor('file', EXCEL_UPLOAD_OPTIONS))
  uploadAndEnqueue(
    @UploadedFile() file: Express.Multer.File,
    @Body('entity_type') entityType: ImportJobEntityType,
    @Body('skip_errors') skipErrors?: string,
    @Body('detected_articles') detectedArticles?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const buffer = assertValidXlsxBuffer(file);
    const decodedName = file.originalname
      ? Buffer.from(file.originalname, 'latin1').toString('utf8')
      : 'import.xlsx';
    const safeName = decodedName.includes('\uFFFD') ? file.originalname : decodedName;

    return this.importJobsService.enqueueImport({
      entityType,
      buffer,
      fileName: safeName,
      skipErrors: skipErrors !== 'false',
      detectedArticles: parseDetectedArticles(detectedArticles),
      currentUser,
    });
  }

  @Get('my')
  getMyJobs(@CurrentUser() currentUser?: JwtAccessPayload) {
    return this.importJobsService.getMyJobs(currentUser);
  }

  @Get(':jobId')
  getJobById(
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    return this.importJobsService.getJobById(jobId, currentUser);
  }
}
