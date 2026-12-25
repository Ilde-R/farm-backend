import { ApiPropertyOptional } from '@nestjs/swagger';
import { SubscriptionStatus } from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class UpdateTenantSubscriptionDto {
  @ApiPropertyOptional({ example: 'PRO', description: 'Código del plan (TRIAL, BASIC, PRO...)' })
  @IsOptional()
  @IsString()
  planCode?: string;

  @ApiPropertyOptional({ enum: SubscriptionStatus, example: SubscriptionStatus.active })
  @IsOptional()
  @IsEnum(SubscriptionStatus)
  status?: SubscriptionStatus;

  @ApiPropertyOptional({
    example: 30,
    description: 'Extender la vigencia actual por N días',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  extendDays?: number;

  @ApiPropertyOptional({
    example: '2027-01-31T23:59:59.000Z',
    description: 'Fecha explícita de fin de período',
  })
  @IsOptional()
  @IsDateString()
  currentPeriodEnd?: string;

  @ApiPropertyOptional({ example: 3 })
  @IsOptional()
  @IsInt()
  @Min(0)
  gracePeriodDays?: number;

  @ApiPropertyOptional({ example: 'manual' })
  @IsOptional()
  @IsString()
  externalProvider?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  externalCustomerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  externalSubscriptionId?: string;

  @ApiPropertyOptional({ example: 'Pago recibido por transferencia SPEI' })
  @IsOptional()
  @IsString()
  notes?: string;
}
