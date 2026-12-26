import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';

export enum DashboardPeriod {
  TODAY = 'today',
  DAYS_7 = '7d',
  DAYS_30 = '30d',
  MONTH = 'month',
  YEAR = 'year',
}

export class DashboardSummaryQueryDto {
  @ApiPropertyOptional({
    enum: DashboardPeriod,
    default: DashboardPeriod.MONTH,
    description:
      'Período para métricas de movimientos, siembras, cosechas y serie temporal',
  })
  @IsOptional()
  @IsEnum(DashboardPeriod)
  period: DashboardPeriod = DashboardPeriod.MONTH;
}
