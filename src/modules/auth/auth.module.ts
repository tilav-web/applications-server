import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { SystemSetting } from '../audit/system-setting.entity';
import { User } from '../users/user.entity';
import { AuthController } from './auth.controller';
import { Auth } from './auth.entity';
import { AuthService } from './auth.service';
import { UiThemeController } from './ui-theme.controller';
import { UiThemeService } from './ui-theme.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Auth, User, SystemSetting]),
    JwtModule.register({ global: true }),
    ConfigModule,
  ],
  controllers: [AuthController, UiThemeController],
  providers: [AuthService, UiThemeService, JwtAuthGuard],
  exports: [AuthService, JwtAuthGuard, JwtModule],
})
export class AuthModule {}
