import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Application } from '../applications/application.entity';
import { AuditModule } from '../audit/audit.module';
import { SystemSetting } from '../audit/system-setting.entity';
import { AuthModule } from '../auth/auth.module';
import { DetectedCrime } from '../detected-crimes/entities/detected-crime.entity';
import { User } from '../users/user.entity';
import { Notification } from './notification.entity';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { RecordChangeNotifier } from './record-change-notifier.service';
import { RecordSectionsService } from './record-sections';
import { ServerErrorAlertService } from './server-error-alert.service';
import { SlaQueueService } from './sla-queue.service';
import { TelegramBotService } from './telegram-bot.service';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([Notification, User, SystemSetting, Application, DetectedCrime]),
    AuthModule,
    AuditModule,
  ],
  controllers: [NotificationsController],
  providers: [
    TelegramBotService,
    ServerErrorAlertService,
    RecordSectionsService,
    NotificationsService,
    RecordChangeNotifier,
    SlaQueueService,
  ],
  exports: [
    TelegramBotService,
    ServerErrorAlertService,
    NotificationsService,
    RecordChangeNotifier,
    SlaQueueService,
  ],
})
export class NotificationsModule {}
