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

  function createServiceMock() {
    const prisma = {
      tank: {
        groupBy: jest.fn().mockResolvedValue([
          { tankStatus: TanksStatus.isActive, _count: { _all: 3 } },
          { tankStatus: TanksStatus.empty, _count: { _all: 1 } },
          { tankStatus: TanksStatus.maintenance, _count: { _all: 1 } },
        ]),
      },
      batch: {
        aggregate: jest.fn().mockResolvedValue({
          _count: { _all: 2 },
          _sum: { initialQuantity: 5000 },
        }),
        findMany: jest.fn().mockResolvedValue([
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
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
      tankMovement: {
        groupBy: jest
          .fn()
          // 1st call: outflows per (batchId, movementType)
          .mockResolvedValueOnce([
            {
              batchId: 'batch-3',
              movementType: MovementType.mortality,
              _sum: { quantity: 560 },
            }, // 2000 -> 72%
            {
              batchId: 'batch-1',
              movementType: MovementType.mortality,
              _sum: { quantity: 400 },
            }, // 1000 -> 60%
            {
              batchId: 'batch-2',
              movementType: MovementType.mortality,
              _sum: { quantity: 50 },
            }, // 1000 -> 95%
            {
              batchId: 'batch-2',
              movementType: MovementType.sale,
              _sum: { quantity: 600 },
            },
          ])
          // 2nd call: transfer_in per destinationBatchId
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
              quantity: 500,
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
        findMany: jest.fn().mockResolvedValue([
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
        ]),
      },
      pressureReading: {
        count: jest.fn().mockResolvedValue(4),
      },
    };

    const registry = {
      getOnlineDevices: jest
        .fn()
        .mockReturnValue([{ blowerId: 'blower-1', blowerConfigId: 'cfg-1' }]),
    };

    const subscriptionsService = {
      getTenantEntitlements: jest.fn().mockResolvedValue({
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

  it('calcula survivalRate por mortandad real sin penalizar ventas ni traslados salientes', async () => {
    const service = createServiceMock();
    const summary = await service.getSummary('tenant-1', DashboardPeriod.DAYS_7);

    // Total accountedIn = 4000, totalMortality = 560 + 400 + 50 = 1010 -> (2990 / 4000) * 100 = 74.8%
    expect(summary.population.survivalRate).toBe(74.8);

    // tank-2 vendió 600 pero solo tuvo 50 de mortandad (95%), NO debe aparecer en lowSurvivalTanks
    expect(summary.tanks.lowSurvivalCount).toBe(2);
    expect(summary.tanks.lowSurvivalTanks).toEqual([
      {
        id: 'tank-1',
        tankNumber: 1,
        currentQuantity: 600,
        initialQuantity: 1000,
        totalMortality: 400,
        survivalRate: 60,
        daysInCulture: 10,
      },
      {
        id: 'tank-3',
        tankNumber: 3,
        currentQuantity: 1440,
        initialQuantity: 2000,
        totalMortality: 560,
        survivalRate: 72,
        daysInCulture: 48,
      },
    ]);

    expect(summary.movements.dailySeries).toHaveLength(7);
    expect(summary.movements.dailySeries[4]).toEqual({
      date: '2026-12-23',
      sales: 0,
      mortality: 500,
      transfers: 300,
    });
  });

  it('genera 12 buckets mensuales YYYY-MM cuando period=year', async () => {
    const service = createServiceMock();
    const summary = await service.getSummary('tenant-1', DashboardPeriod.YEAR);

    expect(summary.movements.from).toBe('2026-01-01T00:00:00.000Z');
    expect(summary.movements.dailySeries).toHaveLength(12);
    expect(summary.movements.dailySeries[11]).toEqual({
      date: '2026-12',
      sales: 1000,
      mortality: 500,
      transfers: 300,
    });
  });
});
