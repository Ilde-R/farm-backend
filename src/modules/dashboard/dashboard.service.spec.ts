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
        aggregate: jest
          .fn()
          .mockResolvedValueOnce({
            _count: { _all: 3 },
            _sum: { currentQuantity: 8500, initialQuantity: 10000 },
          })
          .mockResolvedValueOnce({
            _count: { _all: 2 },
            _sum: { initialQuantity: 5000 },
          }),
        findMany: jest.fn().mockResolvedValue([
          {
            currentQuantity: 1440,
            initialQuantity: 2000,
            stockingDate: new Date('2026-11-07T18:00:00.000Z'), // 48 days
            tank: { id: 'tank-3', tankNumber: 3 },
          },
          {
            currentQuantity: 600,
            initialQuantity: 1000,
            stockingDate: new Date('2026-12-15T18:00:00.000Z'), // 10 days
            tank: { id: 'tank-1', tankNumber: 1 },
          },
          {
            currentQuantity: 900,
            initialQuantity: 1000, // 90% -> should be excluded
            stockingDate: new Date('2026-12-01T18:00:00.000Z'),
            tank: { id: 'tank-2', tankNumber: 2 },
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
      tankMovement: {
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

  it('incluye siembras, cosechas, dailySeries (7d = 7 puntos) y lowSurvivalTanks ordenados', async () => {
    const service = createServiceMock();
    const summary = await service.getSummary('tenant-1', DashboardPeriod.DAYS_7);

    expect(summary.tanks.lowSurvivalCount).toBe(2);
    expect(summary.tanks.lowSurvivalTanks).toEqual([
      {
        id: 'tank-1',
        tankNumber: 1,
        currentQuantity: 600,
        initialQuantity: 1000,
        survivalRate: 60,
        daysInCulture: 10,
      },
      {
        id: 'tank-3',
        tankNumber: 3,
        currentQuantity: 1440,
        initialQuantity: 2000,
        survivalRate: 72,
        daysInCulture: 48,
      },
    ]);

    expect(summary.movements.stockedQuantity).toBe(5000);
    expect(summary.movements.stockedBatchesCount).toBe(2);
    expect(summary.movements.harvestedBatchesCount).toBe(1);
    expect(summary.movements.salesQuantity).toBe(1000);
    expect(summary.movements.mortalityQuantity).toBe(500);
    expect(summary.movements.transfersQuantity).toBe(300);

    expect(summary.movements.dailySeries).toHaveLength(7);
    expect(summary.movements.dailySeries[0].date).toBe('2026-12-19');
    expect(summary.movements.dailySeries[4]).toEqual({
      date: '2026-12-23',
      sales: 0,
      mortality: 500,
      transfers: 300,
    });
    expect(summary.movements.dailySeries[6]).toEqual({
      date: '2026-12-25',
      sales: 1000,
      mortality: 0,
      transfers: 0,
    });
  });

  it('genera 12 buckets mensuales YYYY-MM cuando period=year', async () => {
    const service = createServiceMock();
    const summary = await service.getSummary('tenant-1', DashboardPeriod.YEAR);

    expect(summary.movements.from).toBe('2026-01-01T00:00:00.000Z');
    expect(summary.movements.dailySeries).toHaveLength(12);
    expect(summary.movements.dailySeries[0]).toEqual({
      date: '2026-01',
      sales: 0,
      mortality: 0,
      transfers: 0,
    });
    expect(summary.movements.dailySeries[11]).toEqual({
      date: '2026-12',
      sales: 1000,
      mortality: 500,
      transfers: 300,
    });
  });
});
