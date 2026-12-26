import { Injectable, NotFoundException } from '@nestjs/common';
import { BaseRepository } from '../../../common/abstracts/base.repository';
import { BatchesStatus, Tank } from '@prisma/client';
import { UpdateTankDto } from '../dto/update-tank.dto';
import { CreateTankDto } from '../dto/create-tank.dto';
import { PrismaService } from '../../../prisma/prisma.service';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import {
  BatchSurvivalStats,
  computeBatchSurvival,
  getBatchSurvivalStatsMap,
} from '../../../common/helpers/survival.helper';

export interface ActiveBatchSummary {
  id: string;
  stockingDate: Date;
  initialQuantity: number;
  currentQuantity: number;
  batchesStatus: BatchesStatus;
  totalMortality: number;
  survivalRate: number;
}

export type TankWithActiveBatch = Tank & {
  activeBatch: ActiveBatchSummary | null;
};

type RawActiveBatch = Omit<
  ActiveBatchSummary,
  'totalMortality' | 'survivalRate'
>;

const activeBatchInclude = {
  batches: {
    where: { batchesStatus: BatchesStatus.isActive },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      id: true,
      stockingDate: true,
      initialQuantity: true,
      currentQuantity: true,
      batchesStatus: true,
    },
  },
};

function mapTankWithActiveBatch(
  row: Tank & { batches?: RawActiveBatch[] },
  statsMap: Map<string, BatchSurvivalStats>,
): TankWithActiveBatch {
  const { batches, ...tank } = row;
  const raw = batches?.[0];

  if (!raw) {
    return { ...tank, activeBatch: null };
  }

  const stats = statsMap.get(raw.id);
  const survival = computeBatchSurvival(
    {
      initialQuantity: raw.initialQuantity,
      currentQuantity: raw.currentQuantity,
      totalTransferredIn: stats?.totalTransferredIn ?? 0,
      totalMortality: stats?.totalMortality ?? 0,
      totalOutflows: stats?.totalOutflows ?? 0,
    },
    0,
  );

  return {
    ...tank,
    activeBatch: {
      ...raw,
      totalMortality: survival.totalMortality,
      survivalRate: survival.survivalRate,
    },
  };
}

@Injectable()
export class TankRepository extends BaseRepository<
  Tank,
  CreateTankDto,
  UpdateTankDto
> {
  constructor(private readonly prisma: PrismaService) {
    super(prisma.tank);
  }

  async findByTankNumber(tankNumber: number) {
    return this.prisma.tank.findFirst({
      where: {
        tankNumber,
        deletedAt: null,
      },
      select: {
        tankNumber: true,
      },
    });
  }

  async findAll(pagination: PaginationQueryDto) {
    const { page = 1, limit = 10 } = pagination;
    const skip = (page - 1) * limit;
    const where = { deletedAt: null };

    const [rows, total] = await Promise.all([
      this.prisma.tank.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: activeBatchInclude,
      }),
      this.prisma.tank.count({ where }),
    ]);

    const activeBatchIds = rows
      .map((r) => r.batches?.[0]?.id)
      .filter((id): id is string => Boolean(id));
    const statsMap = await getBatchSurvivalStatsMap(
      this.prisma,
      activeBatchIds,
    );

    return {
      items: rows.map((row) => mapTankWithActiveBatch(row, statsMap)),
      total,
    };
  }

  async findOne(id: string): Promise<TankWithActiveBatch | null> {
    const row = await this.prisma.tank.findFirst({
      where: { id, deletedAt: null },
      include: activeBatchInclude,
    });
    if (!row) return null;

    const batchId = row.batches?.[0]?.id;
    const statsMap = await getBatchSurvivalStatsMap(
      this.prisma,
      batchId ? [batchId] : [],
    );

    return mapTankWithActiveBatch(row, statsMap);
  }

  async update(id: string, data: UpdateTankDto): Promise<TankWithActiveBatch> {
    const result = await this.prisma.tank.updateMany({
      where: { id, deletedAt: null },
      data,
    });

    if (result.count === 0) {
      throw new NotFoundException('Tanque no encontrado o no autorizado');
    }

    const tank = await this.findOne(id);
    if (!tank) {
      throw new NotFoundException('Tanque no encontrado o no autorizado');
    }

    return tank;
  }

  async remove(id: string): Promise<void> {
    await this.prisma.tank.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }

  async hasActiveBatches(tankId: string) {
    const batch = await this.prisma.batch.findFirst({
      where: {
        tankId,
        batchesStatus: 'isActive',
      },
      select: { id: true },
    });

    return batch !== null;
  }
}
