import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import { SpanishThrottlerGuard } from '../auth/guards/spanish-throttler.guard';
import { SkipSubscriptionCheck } from './decorators/skip-subscription-check.decorator';
import { CreatePlanDto } from './dto/create-plan.dto';
import { UpdatePlanDto } from './dto/update-plan.dto';
import { UpdateTenantStatusDto } from './dto/update-tenant-status.dto';
import { UpdateTenantSubscriptionDto } from './dto/update-tenant-subscription.dto';
import { SuperadminGuard } from './guards/superadmin.guard';
import { SubscriptionsService } from './subscriptions.service';

@ApiTags('Superadmin - Suscripciones')
@ApiHeader({
  name: 'x-admin-key',
  description: 'Clave secreta SUPERADMIN_API_KEY',
  required: true,
})
@Public()
@SkipSubscriptionCheck()
@UseGuards(SpanishThrottlerGuard, SuperadminGuard)
@Throttle({ default: { limit: 20, ttl: 60000 } })
@Controller('admin')
export class AdminSubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Get('plans')
  @ApiOperation({ summary: 'Listar todos los planes' })
  listPlans() {
    return this.subscriptionsService.listPlans();
  }

  @Post('plans')
  @ApiOperation({ summary: 'Crear un nuevo plan' })
  createPlan(@Body() dto: CreatePlanDto) {
    return this.subscriptionsService.createPlan(dto);
  }

  @Patch('plans/:code')
  @ApiOperation({ summary: 'Actualizar límites, features o precio de un plan' })
  updatePlan(@Param('code') code: string, @Body() dto: UpdatePlanDto) {
    return this.subscriptionsService.updatePlan(code, dto);
  }

  @Get('tenants')
  @ApiOperation({ summary: 'Listar todas las granjas con su suscripción y uso' })
  listTenants() {
    return this.subscriptionsService.listTenantsWithSubscriptions();
  }

  @Patch('tenants/:tenantId/subscription')
  @ApiOperation({
    summary: 'Asignar/cambiar plan, extender vigencia o suspender suscripción de una granja',
  })
  updateTenantSubscription(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: UpdateTenantSubscriptionDto,
  ) {
    return this.subscriptionsService.updateTenantSubscription(tenantId, dto);
  }

  @Patch('tenants/:tenantId/status')
  @ApiOperation({ summary: 'Activar o suspender una granja (desconecta WS si isActive=false)' })
  setTenantStatus(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: UpdateTenantStatusDto,
  ) {
    return this.subscriptionsService.setTenantActive(tenantId, dto.isActive);
  }
}
