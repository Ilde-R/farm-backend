import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BatchesStatus, MovementType } from '@prisma/client';
import {
  calculateRate,
  computeBatchSurvival,
} from '../../common/helpers/survival.helper';
import { CreateBatchDto } from './dto/create-batch.dto';
import { UpdateBatchDto } from './dto/update-batch.dto';
import { BatchRepository } from './repositories/batch.repository';
import { BatchesQueryDto } from './dto/batches-query.dto';
import { BatchAnalyticsPeriod } from './dto/batches-analytics-query.dto';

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

  async getAnalytics(period: BatchAnalyticsPeriod = BatchAnalyticsPeriod.ALL) {
    const now = new Date();
    let from: Date | undefined;
    if (period === BatchAnalyticsPeriod.MONTH) {
      from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    } else if (period === BatchAnalyticsPeriod.YEAR) {
      from = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
    }

    const { batches, activeBatchesCount, movementTotals, statsMap } =
      await this.batchRepository.findAnalyticsData(from);

    let totalSoldHistorical = 0;
    let totalMortalityHistorical = 0;
    for (const row of movementTotals) {
      const qty = row._sum.quantity ?? 0;
      if (row.movementType === MovementType.sale) totalSoldHistorical = qty;
      if (row.movementType === MovementType.mortality) {
        totalMortalityHistorical = qty;
      }
    }

    const harvestedBatches = batches.filter(
      (b) =>
        b.batchesStatus === BatchesStatus.harvested &&
        (!from || (b.harvestedDate !== null && b.harvestedDate >= from)),
    );

    let sumHarvestedSurvival = 0;
    let sumHarvestedAccountedIn = 0;
    let sumHarvestedMortality = 0;
    const cultureDays: number[] = [];

    for (const b of harvestedBatches) {
      const stats = statsMap.get(b.id);
      const survival = computeBatchSurvival(
        {
          initialQuantity: b.initialQuantity,
          currentQuantity: b.currentQuantity,
          totalTransferredIn: stats?.totalTransferredIn ?? 0,
          totalMortality: stats?.totalMortality ?? 0,
          totalOutflows: stats?.totalOutflows ?? 0,
        },
        1,
      );

      sumHarvestedSurvival += survival.survivalRate;
      sumHarvestedAccountedIn += survival.totalAccountedIn;
      sumHarvestedMortality += survival.totalMortality;

      if (b.harvestedDate) {
        const days = Math.max(
          0,
          Math.floor(
            (b.harvestedDate.getTime() - b.stockingDate.getTime()) / DAY_MS,
          ),
        );
        cultureDays.push(days);
      }
    }

    const round1 = (val: number) => Math.round(val * 10) / 10;

    const avgSurvivalRate =
      harvestedBatches.length > 0
        ? round1(sumHarvestedSurvival / harvestedBatches.length)
        : null;
    const weightedSurvivalRate =
      sumHarvestedAccountedIn > 0
        ? calculateRate(
            sumHarvestedAccountedIn - sumHarvestedMortality,
            sumHarvestedAccountedIn,
            1,
          )
        : null;

    const avgDaysInCulture =
      cultureDays.length > 0
        ? round1(
            cultureDays.reduce((acc, d) => acc + d, 0) / cultureDays.length,
          )
        : null;
    const minDaysInCulture =
      cultureDays.length > 0 ? Math.min(...cultureDays) : null;
    const maxDaysInCulture =
      cultureDays.length > 0 ? Math.max(...cultureDays) : null;

    const tankMap = new Map<
      string,
      {
        tankId: string;
        tankNumber: number;
        totalMortality: number;
        totalAccountedIn: number;
        batchesCount: number;
      }
    >();

    for (const b of batches) {
      if (!b.tank) continue;
      const stats = statsMap.get(b.id);
      const survival = computeBatchSurvival(
        {
          initialQuantity: b.initialQuantity,
          currentQuantity: b.currentQuantity,
          totalTransferredIn: stats?.totalTransferredIn ?? 0,
          totalMortality: stats?.totalMortality ?? 0,
          totalOutflows: stats?.totalOutflows ?? 0,
        },
        0,
      );

      const entry = tankMap.get(b.tank.id) ?? {
        tankId: b.tank.id,
        tankNumber: b.tank.tankNumber,
        totalMortality: 0,
        totalAccountedIn: 0,
        batchesCount: 0,
      };
      entry.totalMortality += survival.totalMortality;
      entry.totalAccountedIn += survival.totalAccountedIn;
      entry.batchesCount += 1;
      tankMap.set(b.tank.id, entry);
    }

    const tankMortalityRanking = [...tankMap.values()]
      .map((t) => ({
        tankId: t.tankId,
        tankNumber: t.tankNumber,
        totalMortality: t.totalMortality,
        totalAccountedIn: t.totalAccountedIn,
        mortalityRate:
          t.totalAccountedIn > 0
            ? calculateRate(t.totalMortality, t.totalAccountedIn, 1)
            : 0,
        survivalRate:
          t.totalAccountedIn > 0
            ? calculateRate(
                t.totalAccountedIn - t.totalMortality,
                t.totalAccountedIn,
                1,
              )
            : 100,
        batchesCount: t.batchesCount,
      }))
      .sort(
        (a, b) =>
          b.mortalityRate - a.mortalityRate ||
          b.totalMortality - a.totalMortality ||
          a.tankNumber - b.tankNumber,
      );

    return {
      harvestedBatchesCount: harvestedBatches.length,
      activeBatchesCount,
      totalSoldHistorical,
      totalMortalityHistorical,
      avgSurvivalRate,
      weightedSurvivalRate,
      avgDaysInCulture,
      minDaysInCulture,
      maxDaysInCulture,
      tankMortalityRanking,
    };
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

    for (const m of movements) {
      const isIncomingTransfer =
        m.movementType === MovementType.transfer && m.destinationBatchId === id;
      if (isIncomingTransfer) {
        totalTransferredIn += m.quantity;
      } else if (m.movementType === MovementType.sale) {
        totalSold += m.quantity;
      } else if (m.movementType === MovementType.mortality) {
        totalMortality += m.quantity;
      } else {
        totalTransferredOut += m.quantity;
      }
    }

    const totalOutflows = totalSold + totalMortality + totalTransferredOut;
    const survival = computeBatchSurvival(
      {
        initialQuantity: batch.initialQuantity,
        currentQuantity: batch.currentQuantity,
        totalTransferredIn,
        totalMortality,
        totalOutflows,
      },
      0,
    );

    let runningBalance = survival.effectiveInitialQuantity;
    const timeline: BatchTimelineEvent[] = [];

    if (survival.effectiveInitialQuantity > 0) {
      timeline.push({
        id: `stocking-${batch.id}`,
        type: 'stocking',
        direction: 'in',
        date: batch.stockingDate,
        quantity: survival.effectiveInitialQuantity,
        runningBalance,
        sourceTankNumber: null,
        destinationTankNumber: batch.tank?.tankNumber ?? null,
        notes: 'Siembra inicial del lote',
      });
    }

    for (const m of movements) {
      const isIncomingTransfer =
        m.movementType === MovementType.transfer && m.destinationBatchId === id;

      let type: BatchTimelineEventType;
      let direction: 'in' | 'out';

      if (isIncomingTransfer) {
        type = 'transfer_in';
        direction = 'in';
        runningBalance += m.quantity;
      } else if (m.movementType === MovementType.sale) {
        type = 'sale';
        direction = 'out';
        runningBalance = Math.max(0, runningBalance - m.quantity);
      } else if (m.movementType === MovementType.mortality) {
        type = 'mortality';
        direction = 'out';
        runningBalance = Math.max(0, runningBalance - m.quantity);
      } else {
        type = 'transfer_out';
        direction = 'out';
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

    const totalAccountedIn = survival.totalAccountedIn;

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
        survivalRate: survival.survivalRate,
        mortalityRate: calculateRate(totalMortality, totalAccountedIn, 1),
        saleRate: calculateRate(totalSold, totalAccountedIn, 1),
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
