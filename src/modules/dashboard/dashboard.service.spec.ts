import { MovementType, SubscriptionStatus, TanksStatus } from '@prisma/client';
import { DeviceConnectionRegistry } from '../../common/device-connection.registry';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { DashboardService } from './dashboard.service';
import { DashboardPeriod } from './dto/dashboard-summary-query.dto';

describe('DashboardService', () => {
  const fixedNow = new Date('2026-12-25T18:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(fixedNow);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function createServiceMock(options?: { emptyReadings?: boolean }) {
    const prisma = {
      tank: {
        groupBy: jest.fn().mockResolvedValue([
          { tankStatus: TanksStatus.isActive, _count: { _all: 3 } },
          { tankStatus: TanksStatus.empty, _count: { _all: 1 } },
          { tankStatus: TanksStatus.maintenance, _count: { _all: 1 } },
        ]),
      },
      batch: {
        findMany: jest
          .fn()
          // 1st call: activeBatches
          .mockResolvedValueOnce([
            {
              id: 'batch-3',
              currentQuantity: 1440,
              initialQuantity: 2000,
              stockingDate: new Date('2026-11-07T18:00:00.000Z'), // 48 days
              tank: {
                id: 'tank-3',
                tankNumber: 3,
                tankStatus: TanksStatus.isActive,
                deletedAt: null,
              },
            },
            {
              id: 'batch-1',
              currentQuantity: 600,
              initialQuantity: 1000,
              stockingDate: new Date('2026-12-15T18:00:00.000Z'), // 10 days
              tank: {
                id: 'tank-1',
                tankNumber: 1,
                tankStatus: TanksStatus.isActive,
                deletedAt: null,
              },
            },
            {
              // Vendió 600 pero solo murió 50 -> 95% supervivencia (NO debe entrar a lowSurvival)
              id: 'batch-2',
              currentQuantity: 350,
              initialQuantity: 1000,
              stockingDate: new Date('2026-12-01T18:00:00.000Z'),
              tank: {
                id: 'tank-2',
                tankNumber: 2,
                tankStatus: TanksStatus.isActive,
                deletedAt: null,
              },
            },
          ])
          // 2nd call: stockedBatches in current period
          .mockResolvedValueOnce([
            {
              initialQuantity: 3000,
              stockingDate: new Date('2026-12-20T10:00:00.000Z'),
            },
            {
              initialQuantity: 2000,
              stockingDate: new Date('2026-12-25T09:00:00.000Z'),
            },
          ]),
        aggregate: jest.fn().mockResolvedValue({
          _sum: { initialQuantity: 4000 }, // previousStockedQuantity
        }),
        count: jest.fn().mockResolvedValue(1),
      },
      tankMovement: {
        groupBy: jest
          .fn()
          // 1st call: previous period movements
          .mockResolvedValueOnce([
            { movementType: MovementType.sale, _sum: { quantity: 800 } },
            { movementType: MovementType.mortality, _sum: { quantity: 500 } },
            // transfers = 0 in previous period -> deltaPct debe ser null
          ])
          // 2nd call (inside getBatchSurvivalStatsMap): outflows per (batchId, movementType)
          .mockResolvedValueOnce([
            {
              batchId: 'batch-3',
              movementType: MovementType.mortality,
              _sum: { quantity: 560 },
            },
            {
              batchId: 'batch-1',
              movementType: MovementType.mortality,
              _sum: { quantity: 400 },
            },
            {
              batchId: 'batch-2',
              movementType: MovementType.mortality,
              _sum: { quantity: 50 },
            },
            {
              batchId: 'batch-2',
              movementType: MovementType.sale,
              _sum: { quantity: 600 },
            },
          ])
          // 3rd call (inside getBatchSurvivalStatsMap): transfer_in
          .mockResolvedValueOnce([]),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              movementType: MovementType.sale,
              quantity: 1000,
              movementDate: new Date('2026-12-25T12:00:00.000Z'),
            },
            {
              movementType: MovementType.mortality,
              quantity: 400,
              movementDate: new Date('2026-12-23T12:00:00.000Z'),
            },
            {
              movementType: MovementType.transfer,
              quantity: 300,
              movementDate: new Date('2026-12-23T15:00:00.000Z'),
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 'mov-1',
              movementType: MovementType.sale,
              quantity: 1000,
              movementDate: new Date('2026-12-25T12:00:00.000Z'),
              notes: 'Venta parcial',
              sourceTank: { id: 't1', tankNumber: 1 },
              destinationTank: null,
            },
          ]),
      },
      blowerConfig: {
        findMany: jest.fn().mockResolvedValue(
          options?.emptyReadings
            ? []
            : [
                {
                  id: 'cfg-1',
                  blowerId: 'blower-1',
                  name: 'Soplador Principal',
                  currentThreshold: 1.5,
                  lastAlertState: false,
                  wifiRssi: -64,
                  firmwareVersion: '1.1.0',
                  pressureReadings: [
                    {
                      psi: 1.82,
                      isAlert: false,
                      createdAt: new Date('2026-12-25T18:00:00.000Z'),
                    },
                  ],
                },
              ],
        ),
      },
      pressureReading: {
        count: jest.fn().mockResolvedValue(options?.emptyReadings ? 0 : 4),
      },
      $queryRaw: jest.fn().mockResolvedValue(
        options?.emptyReadings
          ? []
          : [
              {
                bucket: '2026-12-23',
                alertsCount: 3,
                minPsi: 0.412,
                avgPsi: 1.456,
              },
              {
                bucket: '2026-12-25',
                alertsCount: 1,
                minPsi: 1.1,
                avgPsi: 1.824,
              },
            ],
      ),
    };

    const registry = {
      getOnlineDevices: jest
        .fn()
        .mockReturnValue(
          options?.emptyReadings
            ? []
            : [{ blowerId: 'blower-1', blowerConfigId: 'cfg-1' }],
        ),
    };

    const subscriptionsService = {
      getTenantEntitlements: jest.fn().mockResolvedValue({
        tenantName: 'Granja BioGestión',
        status: SubscriptionStatus.active,
        daysRemaining: 25,
        inGracePeriod: false,
        plan: { code: 'PRO', name: 'Pro' },
      }),
    };

    return new DashboardService(
      prisma as unknown as PrismaService,
      registry as unknown as DeviceConnectionRegistry,
      subscriptionsService as unknown as SubscriptionsService,
    );
  }

  it('incluye stocked en dailySeries, comparativa contra periodo anterior y alertsSeries alineado', async () => {
    const service = createServiceMock();
    const summary = await service.getSummary('tenant-1', DashboardPeriod.DAYS_7);

    expect(summary.farmName).toBe('Granja BioGestión');
    expect(summary.population.survivalRate).toBe(74.8);
    expect(summary.tanks.lowSurvivalCount).toBe(2);

    // Comparison
    expect(summary.movements.comparison).toEqual({
      previousSalesQuantity: 800,
      previousMortalityQuantity: 500,
      previousTransfersQuantity: 0,
      previousStockedQuantity: 4000,
      salesDeltaPct: 25, // (1000 - 800) / 800 * 100
      mortalityDeltaPct: -20, // (400 - 500) / 500 * 100
      transfersDeltaPct: null, // previous === 0
      stockedDeltaPct: 25, // (5000 - 4000) / 4000 * 100
    });

    // dailySeries con stocked
    expect(summary.movements.dailySeries).toHaveLength(7);
    expect(summary.movements.dailySeries[1]).toEqual({
      date: '2026-12-20',
      sales: 0,
      mortality: 0,
      transfers: 0,
      stocked: 3000,
    });
    expect(summary.movements.dailySeries[4]).toEqual({
      date: '2026-12-23',
      sales: 0,
      mortality: 400,
      transfers: 300,
      stocked: 0,
    });
    expect(summary.movements.dailySeries[6]).toEqual({
      date: '2026-12-25',
      sales: 1000,
      mortality: 0,
      transfers: 0,
      stocked: 2000,
    });

    // alertsSeries tiene exactamente las mismas fechas ordenadas que dailySeries
    expect(summary.aerations.alertsInPeriod).toBe(4);
    expect(summary.aerations.alertsSeries.map((p) => p.date)).toEqual(
      summary.movements.dailySeries.map((p) => p.date),
    );
    expect(summary.aerations.alertsSeries[0]).toEqual({
      date: '2026-12-19',
      alertsCount: 0,
      minPsi: null,
      avgPsi: null,
    });
    expect(summary.aerations.alertsSeries[4]).toEqual({
      date: '2026-12-23',
      alertsCount: 3,
      minPsi: 0.41,
      avgPsi: 1.46,
    });
    expect(summary.aerations.alertsSeries[6]).toEqual({
      date: '2026-12-25',
      alertsCount: 1,
      minPsi: 1.1,
      avgPsi: 1.82,
    });
  });

  it('devuelve alertsInPeriod=0 y buckets en null/0 cuando no hay sopladores ni lecturas', async () => {
    const service = createServiceMock({ emptyReadings: true });
    const summary = await service.getSummary('tenant-1', DashboardPeriod.DAYS_7);

    expect(summary.aerations.alertsInPeriod).toBe(0);
    expect(summary.aerations.alertsSeries).toHaveLength(7);
    expect(
      summary.aerations.alertsSeries.every(
        (p) => p.alertsCount === 0 && p.minPsi === null && p.avgPsi === null,
      ),
    ).toBe(true);
  });

  it('genera 12 buckets mensuales YYYY-MM en dailySeries y alertsSeries cuando period=year', async () => {
    const service = createServiceMock({ emptyReadings: true });
    const summary = await service.getSummary('tenant-1', DashboardPeriod.YEAR);

    expect(summary.movements.from).toBe('2026-01-01T00:00:00.000Z');
    expect(summary.movements.dailySeries).toHaveLength(12);
    expect(summary.aerations.alertsSeries).toHaveLength(12);
    expect(summary.aerations.alertsSeries.map((p) => p.date)).toEqual(
      summary.movements.dailySeries.map((p) => p.date),
    );
    expect(summary.movements.dailySeries[11]).toEqual({
      date: '2026-12',
      sales: 1000,
      mortality: 400,
      transfers: 300,
      stocked: 5000,
    });
  });
});
