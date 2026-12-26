import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { ReadingPeriod } from './reading-chart-query.dto';

export class IncidentsQueryDto {
  @ApiPropertyOptional({
    enum: ReadingPeriod,
    default: ReadingPeriod.MONTH,
    example: ReadingPeriod.MONTH,
  })
  @IsOptional()
  @IsEnum(ReadingPeriod)
  period: ReadingPeriod = ReadingPeriod.MONTH;

  @ApiPropertyOptional({
    description: 'Filtrar incidentes por un soplador específico (blowerConfigId)',
  })
  @IsOptional()
  @IsUUID()
  blowerConfigId?: string;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit: number = 50;
}
