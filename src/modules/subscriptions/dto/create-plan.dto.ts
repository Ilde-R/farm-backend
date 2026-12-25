import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class CreatePlanDto {
  @ApiProperty({ example: 'ENTERPRISE', description: 'Código único del plan' })
  @IsNotEmpty()
  @IsString()
  code!: string;

  @ApiProperty({ example: 'Empresarial' })
  @IsNotEmpty()
  @IsString()
  name!: string;

  @ApiPropertyOptional({ example: 'Hasta 15 sopladores y soporte prioritario' })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ example: 4990 })
  @IsOptional()
  @IsInt()
  @Min(0)
  priceMonthlyMxn?: number;

  @ApiPropertyOptional({ example: 15, description: '-1 para ilimitado' })
  @IsOptional()
  @IsInt()
  @Min(-1)
  maxBlowers?: number;

  @ApiPropertyOptional({ example: 100, description: '-1 para ilimitado' })
  @IsOptional()
  @IsInt()
  @Min(-1)
  maxTanks?: number;

  @ApiPropertyOptional({ example: 30, description: '-1 para ilimitado' })
  @IsOptional()
  @IsInt()
  @Min(-1)
  maxUsers?: number;

  @ApiPropertyOptional({ example: 365, description: '-1 para historial ilimitado' })
  @IsOptional()
  @IsInt()
  @Min(-1)
  historyDays?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  pushNotificationsEnabled?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  realtimeAlertsEnabled?: boolean;
}
