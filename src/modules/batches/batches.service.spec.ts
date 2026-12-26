import { NotFoundException } from '@nestjs/common';
import { BatchesStatus, MovementType } from '@prisma/client';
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
});
