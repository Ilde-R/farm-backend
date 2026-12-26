import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { BatchesStatus, MovementType } from '@prisma/client';
import { TenantContext } from '../../../common/context/tenant.context';
import {
  computeBatchSurvival,
  getBatchSurvivalStatsMap,
} from '../../../common/helpers/survival.helper';
import { PrismaService } from '../../../prisma/prisma.service';
import { BatchesQueryDto } from '../dto/batches-query.dto';
import { CreateBatchDto } from '../dto/create-batch.dto';
import { UpdateBatchDto } from '../dto/update-batch.dto';
import { batchSelect, BatchSelect } from '../selects/batch.select';

export type CreateBatchResult =
  | { status: 'not-found' }
  | { status: 'active-batch-exists' }
  | { status: 'created'; batch: BatchSelect };

@Injectable()
export class BatchRepository {
  constructor(private readonly prisma: PrismaService) {}

  private requireTenantId(): string {
    const tenantId = TenantContext.getTenantId();
    if (!tenantId) {
      throw new UnauthorizedException('Tenant no identificado');
    }
    return tenantId;
  }

  async create(data: CreateBatchDto): Promise<CreateBatchResult> {
    const tenantId = this.requireTenantId();

    return this.prisma.$transaction(async (transaction) => {
      const tanks = await transaction.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM tanks
        WHERE id = ${data.tankId}::uuid
          AND "tenantId" = ${tenantId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;
      const tank = tanks[0];

      if (!tank) {
        return { status: 'not-found' };
      }

      const activeBatch = await transaction.batch.findFirst({
        where: {
          tankId: tank.id,
          batchesStatus: 'isActive',
        },
        select: { id: true },
      });

      if (activeBatch) {
        return { status: 'active-batch-exists' };
      }

      const batch = await transaction.batch.create({
        data: {
          ...data,
          currentQuantity: data.initialQuantity,
        },
        select: batchSelect,
      });

      await transaction.tank.update({
        where: { id: tank.id },
        data: { tankStatus: 'isActive' },
      });

      return { status: 'created', batch };
    });
  }

  async harvest(id: string): Promise<BatchSelect> {
    const tenantId = this.requireTenantId();

    return this.prisma.$transaction(async (transaction) => {
      const existingBatch = await transaction.batch.findFirst({
        where: { id },
        select: { id: true, tankId: true },
      });

      if (!existingBatch?.tankId) {
        throw new NotFoundException('Lote no encontrado o no autorizado');
      }

      await transaction.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM tanks
        WHERE id = ${existingBatch.tankId}::uuid
          AND "tenantId" = ${tenantId}::uuid
        FOR UPDATE
      `;

      const batch = await transaction.batch.findFirst({
        where: { id },
        select: {
          id: true,
          tankId: true,
          currentQuantity: true,
          batchesStatus: true,
        },
      });

      if (!batch?.tankId) {
        throw new NotFoundException('Lote no encontrado o no autorizado');
      }

      if (batch.batchesStatus !== 'isActive') {
        throw new ConflictException('El lote ya está cerrado o cosechado.');
      }

      if (batch.currentQuantity !== 0) {
        throw new BadRequestException(
          'No se puede cosechar el lote mientras tenga cantidad disponible; registra primero su venta o transferencia.',
        );
      }

      const updated = await transaction.batch.updateMany({
        where: {
          id: batch.id,
          tankId: batch.tankId,
          batchesStatus: 'isActive',
          currentQuantity: 0,
        },
        data: {
          batchesStatus: 'harvested',
          harvestedDate: new Date(),
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException(
          'El lote cambió mientras se procesaba; vuelve a intentarlo.',
        );
      }

      await transaction.tank.update({
        where: { id: batch.tankId },
        data: { tankStatus: 'empty' },
      });

      const harvestedBatch = await transaction.batch.findFirst({
        where: { id: batch.id },
        select: batchSelect,
      });

      if (!harvestedBatch) {
        throw new NotFoundException('Lote no encontrado o no autorizado');
      }

      return harvestedBatch;
    });
  }

  async findAll(query: BatchesQueryDto) {
    const { page = 1, limit = 10, tankId } = query;
    const where = tankId ? { tankId } : undefined;

    const [rows, total] = await Promise.all([
      this.prisma.batch.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: batchSelect,
      }),
      this.prisma.batch.count({ where }),
    ]);

    const statsMap = await getBatchSurvivalStatsMap(
      this.prisma,
      rows.map((b) => b.id),
    );

    const items = rows.map((batch) => {
      const stats = statsMap.get(batch.id);
      const survival = computeBatchSurvival(
        {
          initialQuantity: batch.initialQuantity,
          currentQuantity: batch.currentQuantity,
          totalTransferredIn: stats?.totalTransferredIn ?? 0,
          totalMortality: stats?.totalMortality ?? 0,
          totalOutflows: stats?.totalOutflows ?? 0,
        },
        0,
      );
      return {
        ...batch,
        totalMortality: survival.totalMortality,
        survivalRate: survival.survivalRate,
      };
    });

    return { items, total };
  }

  async findOne(id: string) {
    const batch = await this.prisma.batch.findFirst({
      where: { id },
      select: batchSelect,
    });
    if (!batch) return null;

    const statsMap = await getBatchSurvivalStatsMap(this.prisma, [batch.id]);
    const stats = statsMap.get(batch.id);
    const survival = computeBatchSurvival(
      {
        initialQuantity: batch.initialQuantity,
        currentQuantity: batch.currentQuantity,
        totalTransferredIn: stats?.totalTransferredIn ?? 0,
        totalMortality: stats?.totalMortality ?? 0,
        totalOutflows: stats?.totalOutflows ?? 0,
      },
      0,
    );

    return {
      ...batch,
      totalMortality: survival.totalMortality,
      survivalRate: survival.survivalRate,
    };
  }

  async findLifecycleData(id: string) {
    const batch = await this.prisma.batch.findFirst({
      where: { id },
      select: {
        id: true,
        tankId: true,
        stockingDate: true,
        initialQuantity: true,
        currentQuantity: true,
        harvestedDate: true,
        batchesStatus: true,
        createdAt: true,
        tank: {
          select: {
            id: true,
            tankNumber: true,
          },
        },
      },
    });

    if (!batch) {
      return null;
    }

    const movements = await this.prisma.tankMovement.findMany({
      where: {
        OR: [{ batchId: id }, { destinationBatchId: id }],
      },
      orderBy: [{ movementDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        batchId: true,
        destinationBatchId: true,
        movementType: true,
        quantity: true,
        notes: true,
        movementDate: true,
        sourceTank: {
          select: { id: true, tankNumber: true },
        },
        destinationTank: {
          select: { id: true, tankNumber: true },
        },
      },
    });

    return { batch, movements };
  }

  async findAnalyticsData(from?: Date) {
    const [batches, activeBatchesCount, movementTotals] = await Promise.all([
      this.prisma.batch.findMany({
        where: from
          ? {
              OR: [
                {
                  batchesStatus: BatchesStatus.harvested,
                  harvestedDate: { gte: from },
                },
                { stockingDate: { gte: from } },
                { batchesStatus: BatchesStatus.isActive },
              ],
            }
          : undefined,
        select: {
          id: true,
          tankId: true,
          stockingDate: true,
          harvestedDate: true,
          initialQuantity: true,
          currentQuantity: true,
          batchesStatus: true,
          tank: {
            select: {
              id: true,
              tankNumber: true,
            },
          },
        },
      }),
      this.prisma.batch.count({
        where: { batchesStatus: BatchesStatus.isActive },
      }),
      this.prisma.tankMovement.groupBy({
        by: ['movementType'],
        where: {
          movementType: {
            in: [MovementType.sale, MovementType.mortality],
          },
          ...(from ? { movementDate: { gte: from } } : {}),
        },
        _sum: { quantity: true },
      }),
    ]);

    const statsMap = await getBatchSurvivalStatsMap(
      this.prisma,
      batches.map((b) => b.id),
    );

    return {
      batches,
      activeBatchesCount,
      movementTotals,
      statsMap,
    };
  }

  async update(id: string, data: UpdateBatchDto): Promise<BatchSelect | null> {
    if (data.tankId) {
      const tank = await this.prisma.tank.findFirst({
        where: { id: data.tankId, deletedAt: null },
        select: { id: true },
      });

      if (!tank) {
        return null;
      }
    }

    const result = await this.prisma.batch.updateMany({
      where: { id },
      data,
    });

    if (result.count === 0) {
      return null;
    }

    return this.findOne(id);
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.prisma.batch.deleteMany({
      where: { id },
    });

    return result.count > 0;
  }
}
