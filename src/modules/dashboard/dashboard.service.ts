import { Injectable } from '@nestjs/common';
import { BatchesStatus, MovementType, TanksStatus } from '@prisma/client';
import { DeviceConnectionRegistry } from '../../common/device-connection.registry';
import {
  calculateSurvivalRate,
  getBatchSurvivalStatsMap,
} from '../../common/helpers/survival.helper';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { DashboardPeriod } from './dto/dashboard-summary-query.dto';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DailyMovementPoint {
  date: string;
  sales: number;
  mortality: number;
  transfers: number;
}

export interface LowSurvivalTankItem {
  id: string;
  tankNumber: number;
  currentQuantity: number;
  initialQuantity: number;
  totalMortality: number;
  survivalRate: number;
  daysInCulture: number;
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly connectionRegistry: DeviceConnectionRegistry,
    private readonly subscriptionsService: SubscriptionsService,
  ) {}

  async getSummary(
    tenantId: string,
    period: DashboardPeriod = DashboardPeriod.MONTH,
  ) {
    const now = new Date();
    const periodStart = this.getPeriodStartDate(period, now);
    const last24h = new Date(now.getTime() - DAY_MS);

    const [
      tankCounts,
      activeBatches,
      stockedBatchAgg,
      harvestedBatchesCount,
      periodMovements,
      recentMovements,
      blowers,
      alertsLast24h,
      entitlements,
    ] = await Promise.all([
      this.prisma.tank.groupBy({
        by: ['tankStatus'],
        where: { deletedAt: null },
        _count: { _all: true },
      }),
      this.prisma.batch.findMany({
        where: { batchesStatus: BatchesStatus.isActive },
        select: {
          id: true,
          currentQuantity: true,
          initialQuantity: true,
          stockingDate: true,
          tank: {
            select: {
              id: true,
              tankNumber: true,
              tankStatus: true,
              deletedAt: true,
            },
          },
        },
      }),
      this.prisma.batch.aggregate({
        where: { stockingDate: { gte: periodStart } },
        _count: { _all: true },
        _sum: { initialQuantity: true },
      }),
      this.prisma.batch.count({
        where: {
          batchesStatus: BatchesStatus.harvested,
          harvestedDate: { gte: periodStart },
        },
      }),
      this.prisma.tankMovement.findMany({
        where: { movementDate: { gte: periodStart } },
        select: {
          movementType: true,
          quantity: true,
          movementDate: true,
        },
      }),
      this.prisma.tankMovement.findMany({
        take: 5,
        orderBy: [{ movementDate: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          movementType: true,
          quantity: true,
          movementDate: true,
          notes: true,
          sourceTank: { select: { id: true, tankNumber: true } },
          destinationTank: { select: { id: true, tankNumber: true } },
        },
      }),
      this.prisma.blowerConfig.findMany({
        orderBy: { blowerId: 'asc' },
        select: {
          id: true,
          blowerId: true,
          name: true,
          currentThreshold: true,
          lastAlertState: true,
          wifiRssi: true,
          firmwareVersion: true,
          pressureReadings: {
            take: 1,
            orderBy: { createdAt: 'desc' },
            select: {
              psi: true,
              isAlert: true,
              createdAt: true,
            },
          },
        },
      }),
      this.prisma.pressureReading.count({
        where: {
          isAlert: true,
          createdAt: { gte: last24h },
        },
      }),
      this.subscriptionsService.getTenantEntitlements(tenantId),
    ]);

    const survivalStatsMap = await getBatchSurvivalStatsMap(
      this.prisma,
      activeBatches.map((b) => b.id),
    );

    // 1. Tanks summary & low-survival attention list (mortality-based)
    let activeTanks = 0;
    let emptyTanks = 0;
    let maintenanceTanks = 0;
    for (const row of tankCounts) {
      if (row.tankStatus === TanksStatus.isActive) activeTanks = row._count._all;
      if (row.tankStatus === TanksStatus.empty) emptyTanks = row._count._all;
      if (row.tankStatus === TanksStatus.maintenance) {
        maintenanceTanks = row._count._all;
      }
    }
    const totalTanks = activeTanks + emptyTanks + maintenanceTanks;
    const occupancyRate =
      totalTanks > 0 ? Math.round((activeTanks / totalTanks) * 1000) / 10 : 0;

    let totalCurrentQuantity = 0;
    let totalInitialQuantity = 0;
    let totalTransferredInActive = 0;
    let totalMortalityActive = 0;
    const allLowSurvival: LowSurvivalTankItem[] = [];

    for (const batch of activeBatches) {
      const stats = survivalStatsMap.get(batch.id);
      const totalMortality = stats?.totalMortality ?? 0;
      const totalTransferredIn = stats?.totalTransferredIn ?? 0;

      totalCurrentQuantity += batch.currentQuantity;
      totalInitialQuantity += batch.initialQuantity;
      totalTransferredInActive += totalTransferredIn;
      totalMortalityActive += totalMortality;

      if (
        !batch.tank ||
        batch.tank.deletedAt !== null ||
        batch.tank.tankStatus !== TanksStatus.isActive
      ) {
        continue;
      }

      const totalAccountedIn = batch.initialQuantity + totalTransferredIn;
      if (totalAccountedIn <= 0) continue;

      const batchSurvivalRate = calculateSurvivalRate(
        batch.initialQuantity,
        totalTransferredIn,
        totalMortality,
        0,
      );
      if (batchSurvivalRate >= 80) continue;

      const daysInCulture = Math.max(
        0,
        Math.floor((now.getTime() - batch.stockingDate.getTime()) / DAY_MS),
      );

      allLowSurvival.push({
        id: batch.tank.id,
        tankNumber: batch.tank.tankNumber,
        currentQuantity: batch.currentQuantity,
        initialQuantity: batch.initialQuantity,
        totalMortality,
        survivalRate: batchSurvivalRate,
        daysInCulture,
      });
    }

    allLowSurvival.sort(
      (a, b) => a.survivalRate - b.survivalRate || a.tankNumber - b.tankNumber,
    );

    // 2. Population & global mortality-based survival summary
    const totalAccountedInGlobal =
      totalInitialQuantity + totalTransferredInActive;
    const survivalRate =
      totalAccountedInGlobal > 0
        ? calculateSurvivalRate(
            totalInitialQuantity,
            totalTransferredInActive,
            totalMortalityActive,
            1,
          )
        : null;

    // 3. Movements summary + time series
    const {
      salesQuantity,
      mortalityQuantity,
      transfersQuantity,
      dailySeries,
    } = this.buildMovementMetrics(period, periodStart, now, periodMovements);

    // 4. Live aerations / blowers summary
    const onlineSet = new Set(
      this.connectionRegistry
        .getOnlineDevices(tenantId)
        .map((d) => d.blowerConfigId),
    );

    const blowerSummaries = blowers.map((b) => {
      const latest = b.pressureReadings[0] ?? null;
      return {
        id: b.id,
        blowerId: b.blowerId,
        name: b.name,
        isOnline: onlineSet.has(b.id),
        currentThreshold: b.currentThreshold,
        lastAlertState: b.lastAlertState,
        wifiRssi: b.wifiRssi,
        firmwareVersion: b.firmwareVersion,
        lastReading: latest
          ? {
              psi: latest.psi,
              isAlert: latest.isAlert,
              createdAt: latest.createdAt,
            }
          : null,
      };
    });

    const onlineCount = blowerSummaries.filter((b) => b.isOnline).length;
    const activeAlertsCount = blowerSummaries.filter(
      (b) => b.lastAlertState,
    ).length;

    return {
      generatedAt: now.toISOString(),
      tanks: {
        total: totalTanks,
        active: activeTanks,
        empty: emptyTanks,
        maintenance: maintenanceTanks,
        occupancyRate,
        lowSurvivalCount: allLowSurvival.length,
        lowSurvivalTanks: allLowSurvival.slice(0, 5),
      },
      population: {
        activeBatchesCount: activeBatches.length,
        totalCurrentQuantity,
        totalInitialQuantity,
        survivalRate,
      },
      movements: {
        period,
        from: periodStart.toISOString(),
        salesQuantity,
        mortalityQuantity,
        transfersQuantity,
        stockedQuantity: stockedBatchAgg._sum.initialQuantity ?? 0,
        stockedBatchesCount: stockedBatchAgg._count._all,
        harvestedBatchesCount,
        dailySeries,
        recent: recentMovements.map((m) => ({
          id: m.id,
          movementType: m.movementType,
          quantity: m.quantity,
          movementDate: m.movementDate,
          notes: m.notes,
          sourceTankNumber: m.sourceTank?.tankNumber ?? null,
          destinationTankNumber: m.destinationTank?.tankNumber ?? null,
        })),
      },
      aerations: {
        totalBlowers: blowerSummaries.length,
        onlineCount,
        offlineCount: blowerSummaries.length - onlineCount,
        activeAlertsCount,
        alertsLast24h,
        blowers: blowerSummaries,
      },
      subscription: {
        planCode: entitlements.plan?.code ?? null,
        planName: entitlements.plan?.name ?? null,
        status: entitlements.status,
        daysRemaining: entitlements.daysRemaining,
        inGracePeriod: entitlements.inGracePeriod,
      },
    };
  }

  private getPeriodStartDate(period: DashboardPeriod, now: Date): Date {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    const day = now.getUTCDate();

    switch (period) {
      case DashboardPeriod.TODAY:
        return new Date(Date.UTC(year, month, day));
      case DashboardPeriod.DAYS_7:
        return new Date(Date.UTC(year, month, day - 6));
      case DashboardPeriod.DAYS_30:
        return new Date(Date.UTC(year, month, day - 29));
      case DashboardPeriod.YEAR:
        return new Date(Date.UTC(year, 0, 1));
      case DashboardPeriod.MONTH:
      default:
        return new Date(Date.UTC(year, month, 1));
    }
  }

  private buildMovementMetrics(
    period: DashboardPeriod,
    periodStart: Date,
    now: Date,
    movements: {
      movementType: MovementType;
      quantity: number;
      movementDate: Date;
    }[],
  ) {
    const buckets = new Map<string, DailyMovementPoint>();
    const isYearly = period === DashboardPeriod.YEAR;

    if (isYearly) {
      const year = now.getUTCFullYear();
      const currentMonth = now.getUTCMonth();
      for (let m = 0; m <= currentMonth; m++) {
        const key = `${year}-${String(m + 1).padStart(2, '0')}`;
        buckets.set(key, { date: key, sales: 0, mortality: 0, transfers: 0 });
      }
    } else {
      const endUtcDay = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
      );
      for (
        let cursor = periodStart.getTime();
        cursor <= endUtcDay;
        cursor += DAY_MS
      ) {
        const key = this.formatUtcDate(new Date(cursor));
        buckets.set(key, { date: key, sales: 0, mortality: 0, transfers: 0 });
      }
    }

    let salesQuantity = 0;
    let mortalityQuantity = 0;
    let transfersQuantity = 0;

    for (const m of movements) {
      const key = isYearly
        ? this.formatUtcMonth(m.movementDate)
        : this.formatUtcDate(m.movementDate);
      const bucket = buckets.get(key);

      if (m.movementType === MovementType.sale) {
        salesQuantity += m.quantity;
        if (bucket) bucket.sales += m.quantity;
      } else if (m.movementType === MovementType.mortality) {
        mortalityQuantity += m.quantity;
        if (bucket) bucket.mortality += m.quantity;
      } else if (m.movementType === MovementType.transfer) {
        transfersQuantity += m.quantity;
        if (bucket) bucket.transfers += m.quantity;
      }
    }

    return {
      salesQuantity,
      mortalityQuantity,
      transfersQuantity,
      dailySeries: [...buckets.values()],
    };
  }

  private formatUtcDate(date: Date): string {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  private formatUtcMonth(date: Date): string {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }
}
