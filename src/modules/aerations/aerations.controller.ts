import {
  Body,
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { TenantId } from '../../common/decorators/tenant-id.decorator';
import { ReadingChartQueryDto } from './dto/reading-chart-query.dto';
import { IncidentsQueryDto } from './dto/incidents-query.dto';
import { UpdateBlowerConfigDto } from './dto/update-aeration.dto';
import { CreateAerationDto } from './dto/create-aeration.dto';
import { AerationsService } from './services/aeration.service';

@ApiTags('Aeracion')
@ApiBearerAuth()
@Controller('aerations')
export class AerationsController {
  constructor(private readonly aerationService: AerationsService) {}

  @Get('readings/chart')
  @ApiOperation({
    summary: 'Obtener registros de presión para gráfica',
  })
  async getReadingsForChart(
    @Query() query: ReadingChartQueryDto,
    @TenantId() tenantId: string,
  ) {
    return this.aerationService.getReadingsForChart(tenantId, query);
  }

  @Get('incidents')
  @ApiOperation({
    summary:
      'Episodios/incidentes de caída de presión por soplador (inicio, fin, duración y PSI mínimo)',
  })
  async getIncidents(
    @Query() query: IncidentsQueryDto,
    @TenantId() tenantId: string,
  ) {
    return this.aerationService.getIncidents(tenantId, query);
  }

  @Post('provision')
  @ApiOperation({
    summary: 'Provisionar un nuevo dispositivo IoT y generar una device key',
  })
  async provision(
    @Body() createAerationDto: CreateAerationDto,
    @TenantId() tenantId: string,
  ) {
    return this.aerationService.provision(tenantId, createAerationDto);
  }

  @Get('devices')
  @ApiOperation({ summary: 'Listar todas las device keys de un tenant' })
  async listDevices(@TenantId() tenantId: string) {
    return this.aerationService.listDeviceKeys(tenantId);
  }

  @Patch('devices/:key/revoke')
  @ApiOperation({ summary: 'Revocar una device key' })
  async revokeDevice(@Param('key') key: string, @TenantId() tenantId: string) {
    return this.aerationService.revokeDeviceKey(key, tenantId);
  }

  @Patch('blowers/:blowerId/config')
  @ApiOperation({ summary: 'Configurar umbral, intervalo y factor de escala' })
  async updateBlowerConfig(
    @Param('blowerId') blowerId: string,
    @Body() dto: UpdateBlowerConfigDto,
    @TenantId() tenantId: string,
  ) {
    return this.aerationService.updateBlowerConfig(tenantId, blowerId, dto);
  }

  @Delete('blowers/:blowerId')
  @ApiOperation({ summary: 'Eliminar un blower y keys' })
  async deleteBlower(
    @Param('blowerId') blowerId: string,
    @TenantId() tenantId: string,
  ) {
    return this.aerationService.deleteBlower(tenantId, blowerId);
  }
}
