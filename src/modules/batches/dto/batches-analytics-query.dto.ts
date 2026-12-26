import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';

export enum BatchAnalyticsPeriod {
  MONTH = 'month',
  YEAR = 'year',
  ALL = 'all',
}

export class BatchesAnalyticsQueryDto {
  @ApiPropertyOptional({
    enum: BatchAnalyticsPeriod,
    default: BatchAnalyticsPeriod.ALL,
    example: BatchAnalyticsPeriod.ALL,
  })
  @IsOptional()
  @IsEnum(BatchAnalyticsPeriod)
  period: BatchAnalyticsPeriod = BatchAnalyticsPeriod.ALL;
}
