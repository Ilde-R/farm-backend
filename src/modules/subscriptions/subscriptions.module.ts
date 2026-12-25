import { Global, Module } from '@nestjs/common';
import { AdminSubscriptionsController } from './admin-subscriptions.controller';
import { SubscriptionGuard } from './guards/subscription.guard';
import { SuperadminGuard } from './guards/superadmin.guard';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';

@Global()
@Module({
  controllers: [SubscriptionsController, AdminSubscriptionsController],
  providers: [SubscriptionsService, SubscriptionGuard, SuperadminGuard],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}
