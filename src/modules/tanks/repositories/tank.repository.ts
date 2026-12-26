import { Injectable, NotFoundException } from '@nestjs/common';
import { BaseRepository } from '../../../common/abstracts/base.repository';
import { BatchesStatus, Tank } from '@prisma/client';
import { UpdateTankDto } from '../dto/update-tank.dto';
import { CreateTankDto } from '../dto/create-tank.dto';
import { PrismaService } from '../../../prisma/prisma.service';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';

export interface ActiveBatchSummary {
  id: string;
  stockingDate: Date;
  initialQuantity: number;
  currentQuantity: number;
  batchesStatus: BatchesStatus;
}

export type TankWithActiveBatch = Tank & {
  activeBatch: ActiveBatchSummary | null;
};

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
  row: Tank & { batches?: ActiveBatchSummary[] },
): TankWithActiveBatch {
  const { batches, ...tank } = row;
  return {
    ...tank,
    activeBatch: batches?.[0] ?? null,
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

    return {
      items: rows.map(mapTankWithActiveBatch),
      total,
    };
  }

  async findOne(id: string): Promise<TankWithActiveBatch | null> {
    const row = await this.prisma.tank.findFirst({
      where: { id, deletedAt: null },
      include: activeBatchInclude,
    });
    return row ? mapTankWithActiveBatch(row) : null;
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
