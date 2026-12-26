import { MovementType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface BatchSurvivalStats {
  totalMortality: number;
  totalSold: number;
  totalTransferredOut: number;
  totalOutflows: number;
  totalTransferredIn: number;
}

export interface BatchSurvivalComputation {
  effectiveInitialQuantity: number;
  totalAccountedIn: number;
  totalMortality: number;
  survivalRate: number;
}

export function computeBatchSurvival(
  params: {
    initialQuantity: number;
    currentQuantity: number;
    totalTransferredIn: number;
    totalMortality: number;
    totalOutflows: number;
  },
  decimals: 0 | 1 = 0,
): BatchSurvivalComputation {
  const {
    initialQuantity,
    currentQuantity,
    totalTransferredIn,
    totalMortality,
    totalOutflows,
  } = params;

  // Detecta lotes legados creados por traslado a tanque vacío donde initialQuantity
  // ya contenía el traslado fundacional que también existe como TankMovement (transfer_in).
  const isFoundationalTransferDuplicate =
    initialQuantity > 0 &&
    totalTransferredIn >= initialQuantity &&
    initialQuantity + totalTransferredIn - totalOutflows - currentQuantity ===
      initialQuantity;

  const effectiveInitialQuantity = isFoundationalTransferDuplicate
    ? 0
    : initialQuantity;
  const totalAccountedIn = effectiveInitialQuantity + totalTransferredIn;

  const survivalRate = calculateRate(
    totalAccountedIn - totalMortality,
    totalAccountedIn,
    decimals,
  );

  return {
    effectiveInitialQuantity,
    totalAccountedIn,
    totalMortality,
    survivalRate,
  };
}

export function calculateRate(
  numerator: number,
  denominator: number,
  decimals: 0 | 1 = 0,
): number {
  if (denominator <= 0) {
    return 100;
  }
  const factor = decimals === 1 ? 10 : 1;
  const pct = Math.round((numerator / denominator) * 100 * factor) / factor;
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

  const [outflowGroups, transferInGroups] = await Promise.all([
    prisma.tankMovement.groupBy({
      by: ['batchId', 'movementType'],
      where: {
        batchId: { in: batchIds },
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

  const getOrCreate = (id: string): BatchSurvivalStats => {
    let entry = map.get(id);
    if (!entry) {
      entry = {
        totalMortality: 0,
        totalSold: 0,
        totalTransferredOut: 0,
        totalOutflows: 0,
        totalTransferredIn: 0,
      };
      map.set(id, entry);
    }
    return entry;
  };

  for (const row of outflowGroups) {
    const qty = row._sum.quantity ?? 0;
    const entry = getOrCreate(row.batchId);
    entry.totalOutflows += qty;
    if (row.movementType === MovementType.mortality) {
      entry.totalMortality += qty;
    } else if (row.movementType === MovementType.sale) {
      entry.totalSold += qty;
    } else if (row.movementType === MovementType.transfer) {
      entry.totalTransferredOut += qty;
    }
  }

  for (const row of transferInGroups) {
    if (!row.destinationBatchId) continue;
    const entry = getOrCreate(row.destinationBatchId);
    entry.totalTransferredIn += row._sum.quantity ?? 0;
  }

  return map;
}
