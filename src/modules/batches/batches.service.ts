import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BatchesStatus, MovementType } from '@prisma/client';
import { CreateBatchDto } from './dto/create-batch.dto';
import { UpdateBatchDto } from './dto/update-batch.dto';
import { BatchRepository } from './repositories/batch.repository';
import { BatchesQueryDto } from './dto/batches-query.dto';

const DAY_MS = 24 * 60 * 60 * 1000;

export type BatchTimelineEventType =
  | 'stocking'
  | 'sale'
  | 'mortality'
  | 'transfer_out'
  | 'transfer_in'
  | 'harvest';

export interface BatchTimelineEvent {
  id: string;
  type: BatchTimelineEventType;
  direction: 'in' | 'out' | 'neutral';
  date: Date;
  quantity: number;
  runningBalance: number;
  sourceTankNumber: number | null;
  destinationTankNumber: number | null;
  notes: string | null;
}

@Injectable()
export class BatchesService {
  constructor(private readonly batchRepository: BatchRepository) {}

  async create(createBatchDto: CreateBatchDto) {
    const result = await this.batchRepository.create(createBatchDto);

    if (result.status === 'not-found') {
      throw new NotFoundException('Tanque no encontrado o no autorizado');
    }

    if (result.status === 'active-batch-exists') {
      throw new ConflictException(
        'No se puede crear otro lote mientras el tanque tenga un lote activo.',
      );
    }

    return result.batch;
  }

  findAll(query: BatchesQueryDto) {
    return this.batchRepository.findAll(query);
  }

  async findOne(id: string) {
    const batch = await this.batchRepository.findOne(id);

    if (!batch) {
      throw new NotFoundException('Lote no encontrado o no autorizado');
    }

    return batch;
  }

  async getLifecycleReport(id: string) {
    const data = await this.batchRepository.findLifecycleData(id);
    if (!data) {
      throw new NotFoundException('Lote no encontrado o no autorizado');
    }

    const { batch, movements } = data;
    const endDate =
      batch.batchesStatus === BatchesStatus.harvested && batch.harvestedDate
        ? batch.harvestedDate
        : new Date();
    const daysInCulture = Math.max(
      0,
      Math.floor((endDate.getTime() - batch.stockingDate.getTime()) / DAY_MS),
    );

    let totalSold = 0;
    let totalMortality = 0;
    let totalTransferredOut = 0;
    let totalTransferredIn = 0;
    let runningBalance = batch.initialQuantity;

    const timeline: BatchTimelineEvent[] = [
      {
        id: `stocking-${batch.id}`,
        type: 'stocking',
        direction: 'in',
        date: batch.stockingDate,
        quantity: batch.initialQuantity,
        runningBalance,
        sourceTankNumber: null,
        destinationTankNumber: batch.tank?.tankNumber ?? null,
        notes: 'Siembra inicial del lote',
      },
    ];

    for (const m of movements) {
      const isIncomingTransfer =
        m.movementType === MovementType.transfer && m.destinationBatchId === id;

      let type: BatchTimelineEventType;
      let direction: 'in' | 'out';

      if (isIncomingTransfer) {
        type = 'transfer_in';
        direction = 'in';
        totalTransferredIn += m.quantity;
        runningBalance += m.quantity;
      } else if (m.movementType === MovementType.sale) {
        type = 'sale';
        direction = 'out';
        totalSold += m.quantity;
        runningBalance = Math.max(0, runningBalance - m.quantity);
      } else if (m.movementType === MovementType.mortality) {
        type = 'mortality';
        direction = 'out';
        totalMortality += m.quantity;
        runningBalance = Math.max(0, runningBalance - m.quantity);
      } else {
        type = 'transfer_out';
        direction = 'out';
        totalTransferredOut += m.quantity;
        runningBalance = Math.max(0, runningBalance - m.quantity);
      }

      timeline.push({
        id: m.id,
        type,
        direction,
        date: m.movementDate,
        quantity: m.quantity,
        runningBalance,
        sourceTankNumber: m.sourceTank?.tankNumber ?? null,
        destinationTankNumber: m.destinationTank?.tankNumber ?? null,
        notes: m.notes,
      });
    }

    if (batch.batchesStatus === BatchesStatus.harvested && batch.harvestedDate) {
      timeline.push({
        id: `harvest-${batch.id}`,
        type: 'harvest',
        direction: 'neutral',
        date: batch.harvestedDate,
        quantity: 0,
        runningBalance: batch.currentQuantity,
        sourceTankNumber: batch.tank?.tankNumber ?? null,
        destinationTankNumber: null,
        notes: 'Cosecha y cierre del lote',
      });
    }

    const totalAccountedIn = batch.initialQuantity + totalTransferredIn;
    const survived = totalSold + totalTransferredOut + batch.currentQuantity;

    const roundPct = (num: number, den: number) =>
      den > 0 ? Math.max(0, Math.min(100, Math.round((num / den) * 1000) / 10)) : 0;

    return {
      batch: {
        id: batch.id,
        tankId: batch.tankId,
        tankNumber: batch.tank?.tankNumber ?? null,
        batchesStatus: batch.batchesStatus,
        stockingDate: batch.stockingDate,
        harvestedDate: batch.harvestedDate,
        daysInCulture,
        initialQuantity: batch.initialQuantity,
        currentQuantity: batch.currentQuantity,
      },
      summary: {
        totalAccountedIn,
        totalSold,
        totalMortality,
        totalTransferredOut,
        totalTransferredIn,
        survivalRate: roundPct(survived, totalAccountedIn),
        mortalityRate: roundPct(totalMortality, totalAccountedIn),
        saleRate: roundPct(totalSold, totalAccountedIn),
        movementsCount: movements.length,
      },
      timeline,
    };
  }

  harvest(id: string) {
    return this.batchRepository.harvest(id);
  }

  async update(id: string, updateBatchDto: UpdateBatchDto) {
    const batch = await this.batchRepository.update(id, updateBatchDto);

    if (!batch) {
      throw new NotFoundException('Lote o tanque no encontrado o no autorizado');
    }

    return batch;
  }

  async remove(id: string): Promise<{ message: string }> {
    const removed = await this.batchRepository.remove(id);

    if (!removed) {
      throw new NotFoundException('Lote no encontrado o no autorizado');
    }

    return { message: 'Lote eliminado con éxito' };
  }
}
