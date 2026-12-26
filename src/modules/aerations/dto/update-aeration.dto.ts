import {
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateBlowerConfigDto {
  @ApiPropertyOptional({
    example: 'Soplador Estanque Norte',
    description: 'Nombre visible del soplador',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    example: 2.5,
    description: 'Umbral de presión del blower (0.1-5.8 PSI)',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.1)
  @Max(5.8)
  currentThreshold?: number;

  @ApiPropertyOptional({
    example: 300,
    description: 'Segundos entre guardados a BD (60-10800)',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(60)
  @Max(10800)
  saveIntervalSeconds?: number;

  @ApiPropertyOptional({
    example: 0.8095,
    description: 'Factor de escala del sensor (0.05-10.0)',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.05)
  @Max(10)
  scaleFactor?: number;
}
