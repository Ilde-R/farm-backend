import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  ParseUUIDPipe,
  Delete,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BatchesService } from './batches.service';
import { CreateBatchDto } from './dto/create-batch.dto';
import { UpdateBatchDto } from './dto/update-batch.dto';
import { BatchesQueryDto } from './dto/batches-query.dto';
import { BatchesAnalyticsQueryDto } from './dto/batches-analytics-query.dto';

@ApiTags('Lotes')
@ApiBearerAuth()
@Controller('batches')
export class BatchesController {
  constructor(private readonly batchesService: BatchesService) {}

  @Post()
  create(@Body() createBatchDto: CreateBatchDto) {
    return this.batchesService.create(createBatchDto);
  }

  @Get()
  findAll(@Query() query: BatchesQueryDto) {
    return this.batchesService.findAll(query);
  }

  @Get('analytics')
  @ApiOperation({
    summary:
      'Estadísticas históricas de lotes cosechados y ranking de mortandad por tanque',
  })
  getAnalytics(@Query() query: BatchesAnalyticsQueryDto) {
    return this.batchesService.getAnalytics(query.period);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.batchesService.findOne(id);
  }

  @Get(':id/report')
  @ApiOperation({
    summary:
      'Reporte completo del ciclo de vida de un lote (siembra, movimientos, supervivencia y cosecha)',
  })
  getLifecycleReport(@Param('id', ParseUUIDPipe) id: string) {
    return this.batchesService.getLifecycleReport(id);
  }

  @Post(':id/harvest')
  harvest(@Param('id', ParseUUIDPipe) id: string) {
    return this.batchesService.harvest(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateBatchDto: UpdateBatchDto,
  ) {
    return this.batchesService.update(id, updateBatchDto);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.batchesService.remove(id);
  }
}
