import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CreateTransferDto } from './dto/create-transfer.dto';
import { CreateStockOutflowDto } from './dto/create-stock-outflow.dto';
import { GlobalTankMovementsQueryDto } from './dto/global-tank-movements-query.dto';
import { TankMovementsQueryDto } from './dto/tank-movements-query.dto';
import { TankMovementsService } from './tank-movements.service';

@ApiTags('Movimientos de tanques')
@ApiBearerAuth()
@Controller()
export class TankMovementsController {
  constructor(private readonly tankMovementsService: TankMovementsService) {}

  @Get('tank-movements')
  @ApiOperation({
    summary:
      'Bitácora global paginada de movimientos de la granja con filtros y resumen',
  })
  findAll(@Query() query: GlobalTankMovementsQueryDto) {
    return this.tankMovementsService.findAll(query);
  }

  @Post('tank-movements/transfers')
  createTransfer(@Body() createTransferDto: CreateTransferDto) {
    return this.tankMovementsService.createTransfer(createTransferDto);
  }

  @Post('tank-movements/outflows')
  createStockOutflow(@Body() createStockOutflowDto: CreateStockOutflowDto) {
    return this.tankMovementsService.createStockOutflow(createStockOutflowDto);
  }

  @Get('tanks/:tankId/movements')
  findForTank(
    @Param('tankId', ParseUUIDPipe) tankId: string,
    @Query() query: TankMovementsQueryDto,
  ) {
    return this.tankMovementsService.findForTank(tankId, query);
  }
}
