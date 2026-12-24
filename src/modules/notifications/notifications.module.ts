import { Module } from '@nestjs/common';
import { ExpoService } from './expo.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsListener } from './notifications.listener';

@Module({
  controllers: [NotificationsController],
  providers: [ExpoService, NotificationsListener],
  exports: [ExpoService],
})
export class NotificationsModule {}
