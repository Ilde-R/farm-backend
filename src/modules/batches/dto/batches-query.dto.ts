import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export class BatchesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filtrar lotes por ID de tanque',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @IsUUID()
  tankId?: string;
}
