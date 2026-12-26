import { NotFoundException } from '@nestjs/common';
import { BatchesStatus, MovementType } from '@prisma/client';
import { BatchAnalyticsPeriod } from './dto/batches-analytics-query.dto';
import { BatchesService } from './batches.service';
import { BatchRepository } from './repositories/batch.repository';

describe('BatchesService - getLifecycleReport', () => {
  it('lanza NotFoundException si el lote no existe', async () => {
    const repo = { findLifecycleData: jest.fn().mockResolvedValue(null) };
    const service = new BatchesService(repo as unknown as BatchRepository);

    await expect(service.getLifecycleReport('missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('construye resumen completo y timeline con runningBalance desde siembra hasta cosecha', async () => {
    const repo = {
      findLifecycleData: jest.fn().mockResolvedValue({
        batch: {
          id: 'batch-1',
          tankId: 'tank-1',
          stockingDate: new Date('2026-10-01T00:00:00.000Z'),
          harvestedDate: new Date('2026-11-30T00:00:00.000Z'), // 60 days
          initialQuantity: 1000,
          currentQuantity: 0,
          batchesStatus: BatchesStatus.harvested,
          tank: { id: 'tank-1', tankNumber: 1 },
        },
        movements: [
          {
            id: 'm1',
            batchId: 'batch-other',
            destinationBatchId: 'batch-1',
            movementType: MovementType.transfer,
            quantity: 200,
            notes: 'Refuerzo de tanque 2',
            movementDate: new Date('2026-10-10T00:00:00.000Z'),
            sourceTank: { id: 'tank-2', tankNumber: 2 },
            destinationTank: { id: 'tank-1', tankNumber: 1 },
          },
          {
            id: 'm2',
            batchId: 'batch-1',
            destinationBatchId: null,
            movementType: MovementType.mortality,
            quantity: 120,
            notes: 'Mortalidad semanal',
            movementDate: new Date('2026-10-20T00:00:00.000Z'),
            sourceTank: { id: 'tank-1', tankNumber: 1 },
            destinationTank: null,
          },
          {
            id: 'm3',
            batchId: 'batch-1',
            destinationBatchId: null,
            movementType: MovementType.sale,
            quantity: 1080,
            notes: 'Venta final',
            movementDate: new Date('2026-11-29T00:00:00.000Z'),
            sourceTank: { id: 'tank-1', tankNumber: 1 },
            destinationTank: null,
          },
        ],
      }),
    };

    const service = new BatchesService(repo as unknown as BatchRepository);
    const report = await service.getLifecycleReport('batch-1');

    expect(report.batch.daysInCulture).toBe(60);
    expect(report.summary).toEqual({
      totalAccountedIn: 1200,
      totalSold: 1080,
      totalMortality: 120,
      totalTransferredOut: 0,
      totalTransferredIn: 200,
      survivalRate: 90,
      mortalityRate: 10,
      saleRate: 90,
      movementsCount: 3,
    });
    expect(report.timeline.map((e) => [e.type, e.runningBalance])).toEqual([
      ['stocking', 1000],
      ['transfer_in', 1200],
      ['mortality', 1080],
      ['sale', 0],
      ['harvest', 0],
    ]);
  });

  it('evita doble conteo en lotes creados por traslado a tanque vacío (4450 + 4000 mortandad -> 10%)', async () => {
    const repo = {
      findLifecycleData: jest.fn().mockResolvedValue({
        batch: {
          id: 'batch-legacy-transfer',
          tankId: 'tank-2',
          stockingDate: new Date('2026-12-01T00:00:00.000Z'),
          harvestedDate: null,
          initialQuantity: 4450, // legado: duplicaba el transfer_in
          currentQuantity: 450,
          batchesStatus: BatchesStatus.isActive,
          tank: { id: 'tank-2', tankNumber: 2 },
        },
        movements: [
          {
            id: 'm-in',
            batchId: 'batch-src',
            destinationBatchId: 'batch-legacy-transfer',
            movementType: MovementType.transfer,
            quantity: 4450,
            notes: 'Traslado a tanque vacío',
            movementDate: new Date('2026-12-01T00:00:00.000Z'),
            sourceTank: { id: 'tank-1', tankNumber: 1 },
            destinationTank: { id: 'tank-2', tankNumber: 2 },
          },
          {
            id: 'm-mort',
            batchId: 'batch-legacy-transfer',
            destinationBatchId: null,
            movementType: MovementType.mortality,
            quantity: 4000,
            notes: 'Mortandad',
            movementDate: new Date('2026-12-10T00:00:00.000Z'),
            sourceTank: { id: 'tank-2', tankNumber: 2 },
            destinationTank: null,
          },
        ],
      }),
    };

    const service = new BatchesService(repo as unknown as BatchRepository);
    const report = await service.getLifecycleReport('batch-legacy-transfer');

    expect(report.summary.totalAccountedIn).toBe(4450);
    expect(report.summary.totalMortality).toBe(4000);
    expect(report.summary.survivalRate).toBe(10);
    expect(report.timeline.map((e) => [e.type, e.runningBalance])).toEqual([
      ['transfer_in', 4450],
      ['mortality', 450],
    ]);
  });
});

describe('BatchesService - getAnalytics', () => {
  it('calcula métricas de lotes cosechados y ranking de mortandad por tanque sin doble conteo', async () => {
    const statsMap = new Map([
      [
        'h-1',
        { totalTransferredIn: 0, totalMortality: 100, totalOutflows: 1000 },
      ],
      [
        'h-2',
        { totalTransferredIn: 0, totalMortality: 600, totalOutflows: 2000 },
      ],
      [
        // Lote activo legado creado por traslado a tanque vacío: 1000 ingresados, 400 mortandad -> 40% mortandad
        'a-1',
        { totalTransferredIn: 1000, totalMortality: 400, totalOutflows: 400 },
      ],
    ]);

    const repo = {
      findAnalyticsData: jest.fn().mockResolvedValue({
        activeBatchesCount: 1,
        movementTotals: [
          { movementType: MovementType.sale, _sum: { quantity: 2300 } },
          { movementType: MovementType.mortality, _sum: { quantity: 1100 } },
        ],
        batches: [
          {
            id: 'h-1',
            tankId: 't-1',
            stockingDate: new Date('2026-08-01T00:00:00.000Z'),
            harvestedDate: new Date('2026-09-30T00:00:00.000Z'), // 60 days, 90% survival (1000 in, 100 mort)
            initialQuantity: 1000,
            currentQuantity: 0,
            batchesStatus: BatchesStatus.harvested,
            tank: { id: 't-1', tankNumber: 1 },
          },
          {
            id: 'h-2',
            tankId: 't-1',
            stockingDate: new Date('2026-10-01T00:00:00.000Z'),
            harvestedDate: new Date('2026-12-30T00:00:00.000Z'), // 90 days, 70% survival (2000 in, 600 mort)
            initialQuantity: 2000,
            currentQuantity: 0,
            batchesStatus: BatchesStatus.harvested,
            tank: { id: 't-1', tankNumber: 1 },
          },
          {
            id: 'a-1',
            tankId: 't-2',
            stockingDate: new Date('2026-12-01T00:00:00.000Z'),
            harvestedDate: null,
            initialQuantity: 1000, // legado duplicando transfer_in
            currentQuantity: 600,
            batchesStatus: BatchesStatus.isActive,
            tank: { id: 't-2', tankNumber: 2 },
          },
        ],
        statsMap,
      }),
    };

    const service = new BatchesService(repo as unknown as BatchRepository);
    const analytics = await service.getAnalytics(BatchAnalyticsPeriod.ALL);

    expect(analytics.harvestedBatchesCount).toBe(2);
    expect(analytics.activeBatchesCount).toBe(1);
    expect(analytics.totalSoldHistorical).toBe(2300);
    expect(analytics.totalMortalityHistorical).toBe(1100);
    // avgSurvivalRate = (90 + 70) / 2 = 80
    expect(analytics.avgSurvivalRate).toBe(80);
    // weightedSurvivalRate = (3000 - 700) / 3000 = 76.7%
    expect(analytics.weightedSurvivalRate).toBe(76.7);
    expect(analytics.avgDaysInCulture).toBe(75);
    expect(analytics.minDaysInCulture).toBe(60);
    expect(analytics.maxDaysInCulture).toBe(90);

    // Tank 2 tiene 40% mortandad (400/1000) -> 1er lugar; Tank 1 tiene 23.3% (700/3000) -> 2do lugar
    expect(analytics.tankMortalityRanking).toEqual([
      {
        tankId: 't-2',
        tankNumber: 2,
        totalMortality: 400,
        totalAccountedIn: 1000,
        mortalityRate: 40,
        survivalRate: 60,
        batchesCount: 1,
      },
      {
        tankId: 't-1',
        tankNumber: 1,
        totalMortality: 700,
        totalAccountedIn: 3000,
        mortalityRate: 23.3,
        survivalRate: 76.7,
        batchesCount: 2,
      },
    ]);
  });

  it('devuelve promedios en null cuando no hay lotes cosechados', async () => {
    const repo = {
      findAnalyticsData: jest.fn().mockResolvedValue({
        activeBatchesCount: 0,
        movementTotals: [],
        batches: [],
        statsMap: new Map(),
      }),
    };

    const service = new BatchesService(repo as unknown as BatchRepository);
    const analytics = await service.getAnalytics(BatchAnalyticsPeriod.MONTH);

    expect(analytics).toEqual({
      harvestedBatchesCount: 0,
      activeBatchesCount: 0,
      totalSoldHistorical: 0,
      totalMortalityHistorical: 0,
      avgSurvivalRate: null,
      weightedSurvivalRate: null,
      avgDaysInCulture: null,
      minDaysInCulture: null,
      maxDaysInCulture: null,
      tankMortalityRanking: [],
    });
  });
});
