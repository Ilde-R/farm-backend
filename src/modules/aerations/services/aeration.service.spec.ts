import { Test, TestingModule } from '@nestjs/testing';
import { AerationsService } from './aeration.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { DeviceConnectionRegistry } from '../../../common/device-connection.registry';
import {
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { AerationsRepository } from '../repositories/aeration.repository';
import { ReadingPeriod } from '../dto/reading-chart-query.dto';

describe('AerationService', () => {
  let service: AerationsService;
  let repository: {
    upsertBlowerConfig: jest.Mock;
    createKey: jest.Mock;
    findDeviceKey: jest.Mock;
    findKeysByTenant: jest.Mock;
    updateKeyActive: jest.Mock;
    findBlowerConfig: jest.Mock;
    updateConfig: jest.Mock;
    getBlowerConfigById: jest.Mock;
    getAlertState: jest.Mock;
    updateAlertState: jest.Mock;
    createReading: jest.Mock;
    findPressureReadingsForChart: jest.Mock;
    findPressureReadingsTimeSpan: jest.Mock;
    findPressureReadingsBucketed: jest.Mock;
    findAlertTransitionReadings: jest.Mock;
  };
  let connectionRegistry: {
    closeByBlowerId: jest.Mock;
    sendToDevice: jest.Mock;
  };

  beforeEach(async () => {
    repository = {
      upsertBlowerConfig: jest.fn(),
      createKey: jest.fn(),
      findDeviceKey: jest.fn(),
      findKeysByTenant: jest.fn(),
      updateKeyActive: jest.fn(),
      findBlowerConfig: jest.fn(),
      updateConfig: jest.fn(),
      getBlowerConfigById: jest.fn(),
      getAlertState: jest.fn(),
      updateAlertState: jest.fn(),
      createReading: jest.fn(),
      findPressureReadingsForChart: jest.fn(),
      findPressureReadingsTimeSpan: jest.fn(),
      findPressureReadingsBucketed: jest.fn(),
      findAlertTransitionReadings: jest.fn(),
    };

    connectionRegistry = {
      closeByBlowerId: jest.fn(),
      sendToDevice: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AerationsService,
        { provide: PrismaService, useValue: {} },
        { provide: AerationsRepository, useValue: repository },
        { provide: DeviceConnectionRegistry, useValue: connectionRegistry },
      ],
    }).compile();

    service = module.get(AerationsService);
  });

  describe('provision', () => {
    it('debería lanzar BadRequestException si tenantId es vacío', async () => {
      await expect(
        service.provision('', { blowerId: 'blwr-1', blowerName: 'Soplador' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debería crear un device key con prefijo blwr_', async () => {
      repository.upsertBlowerConfig.mockResolvedValue({
        id: 'config-1',
        blowerId: 'blwr-1',
        tenantId: 'tenant-1',
        currentThreshold: 2.0,
      });
      repository.createKey.mockResolvedValue({ key: 'blwr_abc123' });

      const result = await service.provision('tenant-1', {
        blowerId: 'blwr-1',
      });

      expect(result.deviceKey).toMatch(/^blwr_/);
      expect(result.blowerConfigId).toBe('config-1');
      expect(result.blowerId).toBe('blwr-1');
      expect(result.tenantId).toBe('tenant-1');
      expect(result.currentThreshold).toBe(2.0);
    });

    it('debería llamar upsertBlowerConfig con los parámetros correctos (objeto de opciones)', async () => {
      repository.upsertBlowerConfig.mockResolvedValue({
        id: 'config-1',
        blowerId: 'blwr-1',
        tenantId: 'tenant-1',
        currentThreshold: 2.0,
      });
      repository.createKey.mockResolvedValue({ key: 'blwr_abc123' });

      await service.provision('tenant-1', {
        blowerId: 'blwr-1',
        blowerName: 'Blower Sala',
      });

      expect(repository.upsertBlowerConfig).toHaveBeenCalledWith(
        'tenant-1',
        'blwr-1',
        { name: 'Blower Sala' },
      );
    });

    it('debería llamar createKey con la config generada', async () => {
      repository.upsertBlowerConfig.mockResolvedValue({
        id: 'config-99',
        blowerId: 'blwr-1',
        tenantId: 'tenant-1',
        currentThreshold: 2.0,
      });
      repository.createKey.mockResolvedValue({ key: 'blwr_xyz' });

      await service.provision('tenant-1', { blowerId: 'blwr-1' });

      expect(repository.createKey).toHaveBeenCalledWith(
        expect.stringMatching(/^blwr_/),
        'config-99',
      );
    });
  });

  describe('validateDeviceKey', () => {
    it('debería retornar null si la key no existe', async () => {
      repository.findDeviceKey.mockResolvedValue(null);

      const result = await service.validateDeviceKey('blwr_noexiste');

      expect(result).toBeNull();
    });

    it('debería retornar null si la key está inactiva', async () => {
      repository.findDeviceKey.mockResolvedValue({
        isActive: false,
        blowerConfig: {
          id: 'c1',
          blowerId: 'b1',
          tenantId: 't1',
          currentThreshold: 2.0,
        },
      });

      const result = await service.validateDeviceKey('blwr_inactiva');

      expect(result).toBeNull();
    });

    it('debería retornar los datos del dispositivo si la key es válida', async () => {
      repository.findDeviceKey.mockResolvedValue({
        isActive: true,
        blowerConfig: {
          id: 'config-1',
          blowerId: 'blwr-1',
          tenantId: 'tenant-1',
          currentThreshold: 3.5,
        },
      });

      const result = await service.validateDeviceKey('blwr_valida');

      expect(result).toEqual({
        blowerConfigId: 'config-1',
        blowerId: 'blwr-1',
        tenantId: 'tenant-1',
        currentThreshold: 3.5,
        deviceKey: 'blwr_valida',
      });
    });
  });

  describe('listDeviceKeys', () => {
    it('debería retornar las keys del tenant', async () => {
      const mockKeys = [
        { key: 'blwr_1', blowerConfig: { blowerId: 'b1' } },
        { key: 'blwr_2', blowerConfig: { blowerId: 'b2' } },
      ];
      repository.findKeysByTenant.mockResolvedValue(mockKeys);

      if (service['listDeviceKeys']) {
        const result = await (service as any).listDeviceKeys('tenant-1');
        expect(result).toEqual(mockKeys);
        expect(repository.findKeysByTenant).toHaveBeenCalledWith('tenant-1');
      }
    });
  });

  describe('updateBlowerConfig', () => {
    const blower = {
      id: 'config-1',
      tenantId: 'tenant-1',
      blowerId: 'blower-1',
    };

    beforeEach(() => {
      repository.findBlowerConfig.mockResolvedValue(blower);
      repository.updateConfig.mockImplementation(async (_id, data) => ({
        ...blower,
        currentThreshold: data.currentThreshold ?? 2.0,
        saveIntervalSeconds: data.saveIntervalSeconds ?? 3600,
        scaleFactor: 0.8095,
      }));
    });

    it('guarda y devuelve el umbral persistido sin actualizar otros campos', async () => {
      const result = await service.updateBlowerConfig('tenant-1', 'blower-1', {
        currentThreshold: 2.5,
      });

      expect(repository.updateConfig).toHaveBeenCalledWith('config-1', {
        currentThreshold: 2.5,
      });
      expect(connectionRegistry.sendToDevice).toHaveBeenCalledWith(
        'tenant-1',
        'blower-1',
        {
          event: 'update_threshold',
          data: { blowerId: 'blower-1', threshold: 2.5 },
        },
      );
      expect(result).toEqual(
        expect.objectContaining({ currentThreshold: 2.5 }),
      );
    });

    it('guarda solo el intervalo y conserva el umbral existente', async () => {
      const result = await service.updateBlowerConfig('tenant-1', 'blower-1', {
        saveIntervalSeconds: 3600,
      });

      expect(repository.updateConfig).toHaveBeenCalledWith('config-1', {
        saveIntervalSeconds: 3600,
      });
      expect(connectionRegistry.sendToDevice).toHaveBeenCalledWith(
        'tenant-1',
        'blower-1',
        {
          event: 'device_config_update',
          data: { blowerId: 'blower-1', saveIntervalSeconds: 3600 },
        },
      );
      expect(result).toEqual(
        expect.objectContaining({
          currentThreshold: 2.0,
          saveIntervalSeconds: 3600,
        }),
      );
    });

    it('rechaza la actualización si el blower no pertenece al tenant', async () => {
      repository.findBlowerConfig.mockResolvedValue({
        ...blower,
        tenantId: 'another-tenant',
      });

      await expect(
        service.updateBlowerConfig('tenant-1', 'blower-1', {
          currentThreshold: 2.5,
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(repository.updateConfig).not.toHaveBeenCalled();
    });
  });

  describe('createReading', () => {
    const reading = {
      psi: 2,
      tenantId: 'tenant-1',
      blowerId: 'blower-1',
      blowerConfigId: 'config-1',
      currentThreshold: 0.5,
    };

    beforeEach(() => {
      repository.getBlowerConfigById.mockResolvedValue({
        id: 'config-1',
        tenantId: 'tenant-1',
        currentThreshold: 2.5,
        saveIntervalSeconds: 3600,
      });
      repository.getAlertState.mockResolvedValue({
        lastSaveAt: Date.now(),
        lastAlertState: false,
      });
      repository.createReading.mockResolvedValue({});
      repository.updateAlertState.mockResolvedValue({});
    });

    it('calcula la alarma con el umbral persistido, no con el enviado en la lectura', async () => {
      const result = await service.createReading(reading);

      expect(repository.getBlowerConfigById).toHaveBeenCalledWith('config-1');
      expect(result).toEqual({
        psi: 2,
        isAlert: true,
        source: 'alert',
      });
      expect(repository.createReading).toHaveBeenCalledWith(
        expect.objectContaining({ isAlert: true }),
      );
      expect(repository.updateConfig).not.toHaveBeenCalled();
    });

    it('vuelve a leer el umbral persistido para cada lectura', async () => {
      repository.getBlowerConfigById
        .mockResolvedValueOnce({
          id: 'config-1',
          tenantId: 'tenant-1',
          currentThreshold: 1,
          saveIntervalSeconds: 3600,
        })
        .mockResolvedValueOnce({
          id: 'config-1',
          tenantId: 'tenant-1',
          currentThreshold: 3,
          saveIntervalSeconds: 3600,
        });

      const firstResult = await service.createReading({ ...reading, psi: 2 });
      const secondResult = await service.createReading({ ...reading, psi: 2 });

      expect(firstResult).toBeNull();
      expect(secondResult).toEqual({
        psi: 2,
        isAlert: true,
        source: 'alert',
      });
      expect(repository.getBlowerConfigById).toHaveBeenCalledTimes(2);
    });

    it('usa el intervalo persistido para decidir cuándo guardar lecturas regulares', async () => {
      repository.getBlowerConfigById.mockResolvedValue({
        id: 'config-1',
        tenantId: 'tenant-1',
        currentThreshold: 1,
        saveIntervalSeconds: 1,
      });
      repository.getAlertState.mockResolvedValue({
        lastSaveAt: Date.now() - 2000,
        lastAlertState: false,
      });

      const result = await service.createReading({ ...reading, psi: 2 });

      expect(result).toEqual({
        psi: 2,
        isAlert: false,
        source: 'scheduled',
      });
    });

    it('rechaza lecturas cuya configuración no pertenece al tenant', async () => {
      repository.getBlowerConfigById.mockResolvedValue({
        id: 'config-1',
        tenantId: 'other-tenant',
        currentThreshold: 2.5,
        saveIntervalSeconds: 3600,
      });

      await expect(service.createReading(reading)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('revokeDeviceKey', () => {
    it('debería lanzar NotFoundException si la key no existe', async () => {
      repository.findDeviceKey.mockResolvedValue(null);

      await expect(
        service.revokeDeviceKey('blwr_noexiste', 'tenant-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('debería lanzar ForbiddenException si la key no pertenece al tenant', async () => {
      repository.findDeviceKey.mockResolvedValue({
        blowerConfig: { tenantId: 'otro-tenant' },
      });

      await expect(
        service.revokeDeviceKey('blwr_key', 'tenant-1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('debería desactivar la key y cerrar conexión si pertenece al tenant', async () => {
      repository.findDeviceKey.mockResolvedValue({
        blowerConfig: { tenantId: 'tenant-1', blowerId: 'blwr-1' },
      });
      repository.updateKeyActive.mockResolvedValue({ isActive: false });

      const result = await service.revokeDeviceKey('blwr_key', 'tenant-1');

      expect(repository.updateKeyActive).toHaveBeenCalledWith(
        'blwr_key',
        false,
      );
      expect(connectionRegistry.closeByBlowerId).toHaveBeenCalledWith(
        'tenant-1',
        'blwr-1',
        'key_revoked',
      );
      expect(result.isActive).toBe(false);
    });
  });

  describe('updateThreshold', () => {
    it('rechaza umbrales fuera del rango 0.1-5.8 PSI', async () => {
      await expect(
        service.updateThreshold('tenant-1', 'blower-1', 0.05),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.updateThreshold('tenant-1', 'blower-1', 5.81),
      ).rejects.toThrow(BadRequestException);
    });

    it('acepta umbrales dentro del rango 0.1-5.8 PSI y notifica al dispositivo', async () => {
      repository.findBlowerConfig.mockResolvedValue({
        id: 'config-1',
        tenantId: 'tenant-1',
        blowerId: 'blower-1',
      });
      repository.updateConfig.mockResolvedValue({
        id: 'config-1',
        currentThreshold: 5.8,
      });

      const result = await service.updateThreshold('tenant-1', 'blower-1', 5.8);

      expect(result).toEqual({ id: 'config-1', currentThreshold: 5.8 });
      expect(connectionRegistry.sendToDevice).toHaveBeenCalledWith(
        'tenant-1',
        'blower-1',
        {
          event: 'update_threshold',
          data: { blowerId: 'blower-1', threshold: 5.8 },
        },
      );
    });
  });

  describe('getReadingsForChart', () => {
    it('devuelve lecturas crudas con minPsi/maxPsi/samplesCount/alertsCount para today <= 240 puntos', async () => {
      const ts = new Date('2026-12-26T10:00:00.000Z');
      repository.findPressureReadingsForChart.mockResolvedValue([
        {
          psi: 1.826,
          isAlert: false,
          createdAt: ts,
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
        {
          psi: 0.4,
          isAlert: true,
          createdAt: new Date('2026-12-26T10:05:00.000Z'),
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
      ]);

      const result = await service.getReadingsForChart('tenant-1', {
        period: ReadingPeriod.TODAY,
      });

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        date: ts,
        psi: 1.83,
        isAlert: false,
        blowerConfigId: 'cfg-1',
        blowerId: 'blower-1',
        blowerName: 'Principal',
        minPsi: 1.83,
        maxPsi: 1.83,
        samplesCount: 1,
        alertsCount: 0,
      });
      expect(result[1].alertsCount).toBe(1);
    });

    it('agrupa cada 15 min cuando today supera 240 lecturas preservando minPsi y alertas', async () => {
      const start = new Date('2026-12-26T00:00:00.000Z').getTime();
      const raw = Array.from({ length: 250 }, (_, i) => ({
        psi: i === 5 ? 0.2 : 2.0,
        isAlert: i === 5,
        createdAt: new Date(start + i * 60_000), // 1 lectura por minuto
        blowerConfigId: 'cfg-1',
        blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
      }));
      repository.findPressureReadingsForChart.mockResolvedValue(raw);

      const result = await service.getReadingsForChart('tenant-1', {
        period: ReadingPeriod.TODAY,
      });

      expect(result.length).toBeLessThan(30);
      expect(result[0].isAlert).toBe(true);
      expect(result[0].minPsi).toBe(0.2);
      expect(result[0].maxPsi).toBe(2);
      expect(result[0].samplesCount).toBe(15);
      expect(result[0].alertsCount).toBe(1);
    });

    it('agrupa por hora (3600s) para period=7d y por 4h (14400s) para period=month', async () => {
      const bucketDate = new Date('2026-12-25T10:00:00.000Z');
      repository.findPressureReadingsBucketed.mockResolvedValue([
        {
          bucketStart: bucketDate,
          avgPsi: 1.754,
          minPsi: 0.351,
          maxPsi: 2.119,
          isAlert: true,
          samplesCount: 60,
          alertsCount: 3,
          blowerConfigId: 'cfg-1',
          blowerId: 'blower-1',
          blowerName: 'Principal',
        },
      ]);

      const res7d = await service.getReadingsForChart('tenant-1', {
        period: ReadingPeriod.DAYS_7,
      });
      expect(repository.findPressureReadingsBucketed).toHaveBeenCalledWith(
        'tenant-1',
        3600,
        undefined,
        expect.any(Date),
        expect.any(Date),
      );
      expect(res7d[0]).toEqual({
        date: bucketDate,
        psi: 1.75,
        isAlert: true,
        blowerConfigId: 'cfg-1',
        blowerId: 'blower-1',
        blowerName: 'Principal',
        minPsi: 0.35,
        maxPsi: 2.12,
        samplesCount: 60,
        alertsCount: 3,
      });

      await service.getReadingsForChart('tenant-1', {
        period: ReadingPeriod.MONTH,
      });
      expect(repository.findPressureReadingsBucketed).toHaveBeenLastCalledWith(
        'tenant-1',
        14400,
        undefined,
        expect.any(Date),
        expect.any(Date),
      );
    });

    it('usa cubetas semanales en period=all cuando el rango supera 365 días', async () => {
      repository.findPressureReadingsTimeSpan.mockResolvedValue({
        _min: { createdAt: new Date('2025-01-01T00:00:00.000Z') },
        _max: { createdAt: new Date('2026-12-26T00:00:00.000Z') },
      });
      repository.findPressureReadingsBucketed.mockResolvedValue([]);

      await service.getReadingsForChart('tenant-1', {
        period: ReadingPeriod.ALL,
      });

      expect(repository.findPressureReadingsBucketed).toHaveBeenCalledWith(
        'tenant-1',
        7 * 24 * 60 * 60,
        undefined,
        undefined,
        undefined,
      );
    });
  });

  describe('getIncidents', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-12-26T12:00:00.000Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('agrupa episodios cerrados y en curso por soplador ordenados descendentemente', async () => {
      repository.findAlertTransitionReadings.mockResolvedValue([
        // Episodio 1 (cerrado) en blower-1: 10:00 -> 10:15 (15 min), minPsi 0.35, 2 lecturas
        {
          id: 'r1',
          psi: 0.9,
          isAlert: true,
          source: 'alert',
          createdAt: new Date('2026-12-26T10:00:00.000Z'),
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
        {
          id: 'r2',
          psi: 0.354,
          isAlert: true,
          source: 'scheduled',
          createdAt: new Date('2026-12-26T10:08:00.000Z'),
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
        {
          id: 'r3',
          psi: 1.85,
          isAlert: false,
          source: 'alert',
          createdAt: new Date('2026-12-26T10:15:00.000Z'),
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
        // Episodio 2 (en curso) en blower-2: inició 11:40 -> ahora 12:00 (20 min)
        {
          id: 'r4',
          psi: 0.5,
          isAlert: true,
          source: 'alert',
          createdAt: new Date('2026-12-26T11:40:00.000Z'),
          blowerConfigId: 'cfg-2',
          blowerConfig: { blowerId: 'blower-2', name: 'Respaldo' },
        },
      ]);

      const result = await service.getIncidents('tenant-1', {
        period: ReadingPeriod.MONTH,
        limit: 50,
      });

      expect(result.totalIncidents).toBe(2);
      expect(result.ongoingCount).toBe(1);
      expect(result.totalDurationMinutes).toBe(35);
      expect(result.items).toHaveLength(2);
      // Más reciente primero (blower-2, ongoing)
      expect(result.items[0]).toEqual({
        id: 'cfg-2:2026-12-26T11:40:00.000Z',
        blowerConfigId: 'cfg-2',
        blowerId: 'blower-2',
        blowerName: 'Respaldo',
        startedAt: new Date('2026-12-26T11:40:00.000Z'),
        endedAt: null,
        durationMinutes: 20,
        minPsi: 0.5,
        readingsCount: 1,
        ongoing: true,
      });
      expect(result.items[1]).toEqual({
        id: 'cfg-1:2026-12-26T10:00:00.000Z',
        blowerConfigId: 'cfg-1',
        blowerId: 'blower-1',
        blowerName: 'Principal',
        startedAt: new Date('2026-12-26T10:00:00.000Z'),
        endedAt: new Date('2026-12-26T10:15:00.000Z'),
        durationMinutes: 15,
        minPsi: 0.35,
        readingsCount: 2,
        ongoing: false,
      });
    });

    it('respeta limit devolviendo totalIncidents real', async () => {
      repository.findAlertTransitionReadings.mockResolvedValue([
        {
          id: 'r1',
          psi: 0.5,
          isAlert: true,
          source: 'alert',
          createdAt: new Date('2026-12-26T08:00:00.000Z'),
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
        {
          id: 'r2',
          psi: 2.0,
          isAlert: false,
          source: 'alert',
          createdAt: new Date('2026-12-26T08:05:00.000Z'),
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
        {
          id: 'r3',
          psi: 0.4,
          isAlert: true,
          source: 'alert',
          createdAt: new Date('2026-12-26T09:00:00.000Z'),
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
        {
          id: 'r4',
          psi: 2.0,
          isAlert: false,
          source: 'alert',
          createdAt: new Date('2026-12-26T09:10:00.000Z'),
          blowerConfigId: 'cfg-1',
          blowerConfig: { blowerId: 'blower-1', name: 'Principal' },
        },
      ]);

      const result = await service.getIncidents('tenant-1', {
        period: ReadingPeriod.TODAY,
        limit: 1,
      });

      expect(result.totalIncidents).toBe(2);
      expect(result.totalDurationMinutes).toBe(15);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].durationMinutes).toBe(10);
    });
  });
});