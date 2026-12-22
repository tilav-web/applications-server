import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { Role } from '../../../common/enums/role.enum';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import type { JwtAccessPayload } from '../../../common/types/jwt-payload.interface';
import {
  assertValidPdfBuffer,
  assertValidXlsxBuffer,
  decodeUploadName,
  xlsxUploadOptions,
} from '../../../common/utils/xlsx-upload.util';
import { FlowImportActionDto, FlowImportInputDto } from './dto/flow-import.dto';
import { FlowImportService } from './flow-import.service';

/** PDF eksportlar (siqilmagan rasm) katta bo'ladi — 80 MB gacha */
const MAX_UPLOAD_BYTES = 80 * 1024 * 1024;

const WRITE_ROLES = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.STAFF,
  Role.DISTRICT_OFFICER,
  Role.INSPECTOR,
  Role.OPERATOR,
];

/** Moliyaviy oqimni fayldan (Excel yoki PDF-daraxt) yuklash */
@Controller('financial-flow/import')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...WRITE_ROLES)
export class FlowImportController {
  constructor(private readonly service: FlowImportService) {}

  /** Faylni o'qib, bazaga nima yozilishini ko'rsatadi. Hech narsa saqlanmaydi. */
  @Post('preview')
  @UseInterceptors(
    FileInterceptor(
      'file',
      xlsxUploadOptions(
        MAX_UPLOAD_BYTES,
        ['.xlsx', '.pdf'],
        'Faqat .xlsx (Excel) yoki .pdf fayl yuklash mumkin',
      ),
    ),
  )
  async preview(
    @UploadedFile() file: Express.Multer.File,
    @Body('input') inputRaw?: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ) {
    const fileName = decodeUploadName(file?.originalname ?? '');
    const buffer = fileName.toLowerCase().endsWith('.pdf')
      ? assertValidPdfBuffer(file)
      : assertValidXlsxBuffer(file);
    const input = await this.parseInput(inputRaw);
    return this.service.preview(buffer, fileName, input, currentUser);
  }

  /** PDF sahifasining rasmi (ko'rib chiqish paytida chap panel uchun) */
  @Get('preview/:previewId/pages/:page')
  async previewPage(
    @Param('previewId', ParseUUIDPipe) previewId: string,
    @Param('page') page: string,
    @CurrentUser() currentUser?: JwtAccessPayload,
  ): Promise<StreamableFile> {
    const png = await this.service.getPreviewPage(previewId, Number(page), currentUser);
    return new StreamableFile(png, {
      type: 'image/png',
      disposition: 'inline',
      length: png.length,
    });
  }

  /** Hodim tahrirlari/qarorlaridan keyin qayta tekshirish. Hech narsa saqlanmaydi. */
  @Post('revalidate')
  revalidate(@Body() body: FlowImportActionDto, @CurrentUser() currentUser?: JwtAccessPayload) {
    const { previewId, ...input } = body;
    return this.service.revalidate(previewId, input, currentUser);
  }

  /** Tasdiqlangan importni bitta tranzaksiyada saqlash */
  @Post('commit')
  commit(@Body() body: FlowImportActionDto, @CurrentUser() currentUser?: JwtAccessPayload) {
    const { previewId, ...input } = body;
    return this.service.commit(previewId, input, currentUser);
  }

  @Get('batches')
  @Roles(...WRITE_ROLES, Role.BOSS)
  listBatches(@Query('applicationId') applicationId?: string, @Query('limit') limit?: string) {
    if (applicationId && !/^[0-9a-f-]{36}$/i.test(applicationId)) {
      throw new BadRequestException("applicationId noto'g'ri");
    }
    return this.service.listBatches({ applicationId, limit: limit ? Number(limit) : undefined });
  }

  @Get('batches/:id')
  @Roles(...WRITE_ROLES, Role.BOSS)
  getBatch(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getBatch(id);
  }

  /** Importni bekor qilish: shu import yaratgan o'tkazmalar o'chiriladi */
  @Delete('batches/:id')
  rollback(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() currentUser?: JwtAccessPayload) {
    return this.service.rollback(id, currentUser);
  }

  private async parseInput(raw?: string): Promise<FlowImportInputDto> {
    if (!raw) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new BadRequestException("input maydoni JSON bo'lishi kerak");
    }
    const dto = plainToInstance(FlowImportInputDto, parsed);
    const errors = await validate(dto, { whitelist: true });
    if (errors.length) throw new BadRequestException("input maydoni noto'g'ri");
    return dto;
  }
}
