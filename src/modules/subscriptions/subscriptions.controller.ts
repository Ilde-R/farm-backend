import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenantId } from '../../common/decorators/tenant-id.decorator';
import { SkipSubscriptionCheck } from './decorators/skip-subscription-check.decorator';
import { SubscriptionsService } from './subscriptions.service';

@ApiTags('Suscripciones')
@ApiBearerAuth()
@SkipSubscriptionCheck()
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Get('me')
  @ApiOperation({
    summary: 'Consultar plan actual, estado de suscripción, límites y uso del tenant',
  })
  getMySubscription(@TenantId() tenantId: string) {
    return this.subscriptionsService.getMySubscriptionSummary(tenantId);
  }

  @Get('plans')
  @ApiOperation({ summary: 'Listar planes disponibles' })
  listPlans() {
    return this.subscriptionsService.listPlans();
  }
}
