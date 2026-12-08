import { forwardRef, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module';
import { User } from '../users/user.entity';
import { MinioController } from './minio.controller';
import { MinioService } from './minio.service';
import { UploadedFile } from './uploaded-file.entity';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([UploadedFile, User]),
    forwardRef(() => AuthModule),
  ],
  controllers: [MinioController],
  providers: [MinioService],
  exports: [MinioService],
})
export class MinioModule {}
