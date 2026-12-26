import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenantId } from '../../common/decorators/tenant-id.decorator';
import { DashboardService } from './dashboard.service';
import { DashboardSummaryQueryDto } from './dto/dashboard-summary-query.dto';

@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('summary')
  @ApiOperation({
    summary:
      'Resumen general de la granja (tanques, población, supervivencia, movimientos, sensores en vivo y suscripción)',
  })
  getSummary(
    @TenantId() tenantId: string,
    @Query() query: DashboardSummaryQueryDto,
  ) {
    return this.dashboardService.getSummary(tenantId, query.period);
  }
}
