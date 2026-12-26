import { MovementType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface BatchSurvivalStats {
  totalMortality: number;
  totalTransferredIn: number;
}

export function calculateSurvivalRate(
  initialQuantity: number,
  totalTransferredIn: number,
  totalMortality: number,
  decimals: 0 | 1 = 0,
): number {
  const totalAccountedIn = initialQuantity + totalTransferredIn;
  if (totalAccountedIn <= 0) {
    return 100;
  }

  const survived = totalAccountedIn - totalMortality;
  const factor = decimals === 1 ? 10 : 1;
  const pct = Math.round((survived / totalAccountedIn) * 100 * factor) / factor;
  return Math.max(0, Math.min(100, pct));
}

export async function getBatchSurvivalStatsMap(
  prisma: PrismaService,
  batchIds: string[],
): Promise<Map<string, BatchSurvivalStats>> {
  const map = new Map<string, BatchSurvivalStats>();
  if (batchIds.length === 0) {
    return map;
  }

  const [mortalityGroups, transferInGroups] = await Promise.all([
    prisma.tankMovement.groupBy({
      by: ['batchId'],
      where: {
        batchId: { in: batchIds },
        movementType: MovementType.mortality,
      },
      _sum: { quantity: true },
    }),
    prisma.tankMovement.groupBy({
      by: ['destinationBatchId'],
      where: {
        destinationBatchId: { in: batchIds },
        movementType: MovementType.transfer,
      },
      _sum: { quantity: true },
    }),
  ]);

  for (const row of mortalityGroups) {
    const entry = map.get(row.batchId) ?? {
      totalMortality: 0,
      totalTransferredIn: 0,
    };
    entry.totalMortality = row._sum.quantity ?? 0;
    map.set(row.batchId, entry);
  }

  for (const row of transferInGroups) {
    if (!row.destinationBatchId) continue;
    const entry = map.get(row.destinationBatchId) ?? {
      totalMortality: 0,
      totalTransferredIn: 0,
    };
    entry.totalTransferredIn = row._sum.quantity ?? 0;
    map.set(row.destinationBatchId, entry);
  }

  return map;
}
