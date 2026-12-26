import { ApiProperty } from '@nestjs/swagger';
import { TanksStatus } from '@prisma/client';
import { IsEnum, IsInt, Min } from 'class-validator';

export class CreateTankDto {
  @ApiProperty({ example: 1, minimum: 1 })
  @IsInt()
  @Min(1)
  tankNumber!: number;

  @ApiProperty({ enum: TanksStatus })
  @IsEnum(TanksStatus)
  tankStatus!: TanksStatus;
}
