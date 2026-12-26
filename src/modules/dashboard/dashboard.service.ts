import { Injectable } from '@nestjs/common';
import {
  BatchesStatus,
  MovementType,
  Prisma,
  TanksStatus,
} from '@prisma/client';
import { DeviceConnectionRegistry } from '../../common/device-connection.registry';
import {
  calculateRate,
  computeBatchSurvival,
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
  stocked: number;
}

export interface AerationAlertSeriesPoint {
  date: string;
  alertsCount: number;
  minPsi: number | null;
  avgPsi: number | null;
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

interface ReadingBucketRow {
  bucket: string;
  alertsCount: number;
  minPsi: number | null;
  avgPsi: number | null;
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
    const { prevStart, prevEnd } = this.getPreviousPeriodRange(
      period,
      periodStart,
      now,
    );
    const last24h = new Date(now.getTime() - DAY_MS);
    const isYearly = period === DashboardPeriod.YEAR;
    const bucketFormat = isYearly ? 'YYYY-MM' : 'YYYY-MM-DD';

    const [
      tankCounts,
      activeBatches,
      stockedBatches,
      harvestedBatchesCount,
      periodMovements,
      previousMovementGroups,
      previousStockedAgg,
      recentMovements,
      blowers,
      alertsLast24h,
      readingBuckets,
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
      this.prisma.batch.findMany({
        where: { stockingDate: { gte: periodStart } },
        select: {
          initialQuantity: true,
          stockingDate: true,
        },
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
      this.prisma.tankMovement.groupBy({
        by: ['movementType'],
        where: {
          movementDate: {
            gte: prevStart,
            lt: prevEnd,
          },
        },
        _sum: { quantity: true },
      }),
      this.prisma.batch.aggregate({
        where: {
          stockingDate: {
            gte: prevStart,
            lt: prevEnd,
          },
        },
        _sum: { initialQuantity: true },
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
      this.prisma.$queryRaw<ReadingBucketRow[]>(Prisma.sql`
        SELECT
          to_char("createdAt" AT TIME ZONE 'UTC', ${bucketFormat}) AS "bucket",
          COUNT(*) FILTER (WHERE "isAlert" = true)::int AS "alertsCount",
          MIN("psi")::double precision AS "minPsi",
          AVG("psi")::double precision AS "avgPsi"
        FROM "pressure_reading"
        WHERE "tenantId" = ${tenantId}::uuid
          AND "createdAt" >= ${periodStart}
        GROUP BY 1
        ORDER BY 1 ASC
      `),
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
    let totalAccountedInGlobal = 0;
    let totalMortalityActive = 0;
    const allLowSurvival: LowSurvivalTankItem[] = [];

    for (const batch of activeBatches) {
      const stats = survivalStatsMap.get(batch.id);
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

      totalCurrentQuantity += batch.currentQuantity;
      totalInitialQuantity += survival.effectiveInitialQuantity;
      totalAccountedInGlobal += survival.totalAccountedIn;
      totalMortalityActive += survival.totalMortality;

      if (
        !batch.tank ||
        batch.tank.deletedAt !== null ||
        batch.tank.tankStatus !== TanksStatus.isActive
      ) {
        continue;
      }

      if (survival.totalAccountedIn <= 0) continue;
      if (survival.survivalRate >= 80) continue;

      const daysInCulture = Math.max(
        0,
        Math.floor((now.getTime() - batch.stockingDate.getTime()) / DAY_MS),
      );

      allLowSurvival.push({
        id: batch.tank.id,
        tankNumber: batch.tank.tankNumber,
        currentQuantity: batch.currentQuantity,
        initialQuantity: batch.initialQuantity,
        totalMortality: survival.totalMortality,
        survivalRate: survival.survivalRate,
        daysInCulture,
      });
    }

    allLowSurvival.sort(
      (a, b) => a.survivalRate - b.survivalRate || a.tankNumber - b.tankNumber,
    );

    // 2. Population & global mortality-based survival summary
    const survivalRate =
      totalAccountedInGlobal > 0
        ? calculateRate(
            totalAccountedInGlobal - totalMortalityActive,
            totalAccountedInGlobal,
            1,
          )
        : null;

    // 3. Shared ordered bucket keys for movements.dailySeries & aerations.alertsSeries
    const bucketKeys = this.buildBucketKeys(period, periodStart, now);

    // Movements summary + time series (including stocked) + period comparison
    const {
      salesQuantity,
      mortalityQuantity,
      transfersQuantity,
      stockedQuantity,
      dailySeries,
    } = this.buildMovementMetrics(
      isYearly,
      bucketKeys,
      periodMovements,
      stockedBatches,
    );

    let previousSalesQuantity = 0;
    let previousMortalityQuantity = 0;
    let previousTransfersQuantity = 0;
    for (const row of previousMovementGroups) {
      const qty = row._sum.quantity ?? 0;
      if (row.movementType === MovementType.sale) previousSalesQuantity = qty;
      if (row.movementType === MovementType.mortality) {
        previousMortalityQuantity = qty;
      }
      if (row.movementType === MovementType.transfer) {
        previousTransfersQuantity = qty;
      }
    }
    const previousStockedQuantity = previousStockedAgg._sum.initialQuantity ?? 0;

    const comparison = {
      previousSalesQuantity,
      previousMortalityQuantity,
      previousTransfersQuantity,
      previousStockedQuantity,
      salesDeltaPct: this.calculateDeltaPct(salesQuantity, previousSalesQuantity),
      mortalityDeltaPct: this.calculateDeltaPct(
        mortalityQuantity,
        previousMortalityQuantity,
      ),
      transfersDeltaPct: this.calculateDeltaPct(
        transfersQuantity,
        previousTransfersQuantity,
      ),
      stockedDeltaPct: this.calculateDeltaPct(
        stockedQuantity,
        previousStockedQuantity,
      ),
    };

    // 4. Live aerations / blowers summary + alertsSeries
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

    const { alertsInPeriod, alertsSeries } = this.buildAerationAlertSeries(
      bucketKeys,
      readingBuckets,
    );

    return {
      generatedAt: now.toISOString(),
      farmName: entitlements.tenantName ?? '',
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
        stockedQuantity,
        stockedBatchesCount: stockedBatches.length,
        harvestedBatchesCount,
        comparison,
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
        alertsInPeriod,
        alertsSeries,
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

  private getPreviousPeriodRange(
    period: DashboardPeriod,
    periodStart: Date,
    now: Date,
  ): { prevStart: Date; prevEnd: Date } {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    const day = now.getUTCDate();
    const elapsedMs = Math.max(0, now.getTime() - periodStart.getTime());

    switch (period) {
      case DashboardPeriod.TODAY:
        return {
          prevStart: new Date(Date.UTC(year, month, day - 1)),
          prevEnd: periodStart,
        };
      case DashboardPeriod.DAYS_7:
        return {
          prevStart: new Date(Date.UTC(year, month, day - 13)),
          prevEnd: periodStart,
        };
      case DashboardPeriod.DAYS_30:
        return {
          prevStart: new Date(Date.UTC(year, month, day - 59)),
          prevEnd: periodStart,
        };
      case DashboardPeriod.YEAR: {
        const prevStart = new Date(Date.UTC(year - 1, 0, 1));
        const prevEnd = new Date(
          Math.min(prevStart.getTime() + elapsedMs, periodStart.getTime()),
        );
        return { prevStart, prevEnd };
      }
      case DashboardPeriod.MONTH:
      default: {
        const prevStart = new Date(Date.UTC(year, month - 1, 1));
        const prevEnd = new Date(
          Math.min(prevStart.getTime() + elapsedMs, periodStart.getTime()),
        );
        return { prevStart, prevEnd };
      }
    }
  }

  private calculateDeltaPct(current: number, previous: number): number | null {
    if (previous === 0) return null;
    return Math.round(((current - previous) / previous) * 1000) / 10;
  }

  private buildBucketKeys(
    period: DashboardPeriod,
    periodStart: Date,
    now: Date,
  ): string[] {
    const keys: string[] = [];

    if (period === DashboardPeriod.YEAR) {
      const year = now.getUTCFullYear();
      const currentMonth = now.getUTCMonth();
      for (let m = 0; m <= currentMonth; m++) {
        keys.push(`${year}-${String(m + 1).padStart(2, '0')}`);
      }
      return keys;
    }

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
      keys.push(this.formatUtcDate(new Date(cursor)));
    }
    return keys;
  }

  private buildMovementMetrics(
    isYearly: boolean,
    bucketKeys: string[],
    movements: {
      movementType: MovementType;
      quantity: number;
      movementDate: Date;
    }[],
    stockedBatches: {
      initialQuantity: number;
      stockingDate: Date;
    }[],
  ) {
    const buckets = new Map<string, DailyMovementPoint>();
    for (const key of bucketKeys) {
      buckets.set(key, {
        date: key,
        sales: 0,
        mortality: 0,
        transfers: 0,
        stocked: 0,
      });
    }

    let salesQuantity = 0;
    let mortalityQuantity = 0;
    let transfersQuantity = 0;
    let stockedQuantity = 0;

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

    for (const batch of stockedBatches) {
      stockedQuantity += batch.initialQuantity;
      const key = isYearly
        ? this.formatUtcMonth(batch.stockingDate)
        : this.formatUtcDate(batch.stockingDate);
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.stocked += batch.initialQuantity;
      }
    }

    return {
      salesQuantity,
      mortalityQuantity,
      transfersQuantity,
      stockedQuantity,
      dailySeries: [...buckets.values()],
    };
  }

  private buildAerationAlertSeries(
    bucketKeys: string[],
    rows: ReadingBucketRow[],
  ): { alertsInPeriod: number; alertsSeries: AerationAlertSeriesPoint[] } {
    const round2 = (value: number) => Math.round(value * 100) / 100;
    const byBucket = new Map<string, ReadingBucketRow>();
    for (const row of rows) {
      byBucket.set(row.bucket, row);
    }

    let alertsInPeriod = 0;
    const alertsSeries: AerationAlertSeriesPoint[] = bucketKeys.map((date) => {
      const row = byBucket.get(date);
      if (!row) {
        return { date, alertsCount: 0, minPsi: null, avgPsi: null };
      }

      const alertsCount = Number(row.alertsCount ?? 0);
      alertsInPeriod += alertsCount;

      return {
        date,
        alertsCount,
        minPsi: row.minPsi !== null ? round2(Number(row.minPsi)) : null,
        avgPsi: row.avgPsi !== null ? round2(Number(row.avgPsi)) : null,
      };
    });

    return { alertsInPeriod, alertsSeries };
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
