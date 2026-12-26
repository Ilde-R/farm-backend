import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { PressureReading } from '@prisma/client';
import { randomBytes } from 'crypto';
import { BaseService } from '../../../common/abstracts/base.service';
import { IngestReadingDto } from '../dto/ingest-reading.dto';
import { AerationsRepository } from '../repositories/aeration.repository';
import { DeviceConnectionRegistry } from '../../../common/device-connection.registry';
import { CreateAerationDto } from '../dto/create-aeration.dto';
import { UpdateBlowerConfigDto } from '../dto/update-aeration.dto';
import { ReadingChartQueryDto, ReadingPeriod } from '../dto/reading-chart-query.dto';
import { IncidentsQueryDto } from '../dto/incidents-query.dto';
import { SubscriptionsService } from '../../subscriptions/subscriptions.service';

interface AlertCacheEntry {
  lastSaveAt: number;
  lastAlertState: boolean;
  cachedAt: number;
}

export interface AerationIncidentItem {
  id: string;
  blowerConfigId: string | null;
  blowerId: string | null;
  blowerName: string | null;
  startedAt: Date;
  endedAt: Date | null;
  durationMinutes: number;
  minPsi: number;
  readingsCount: number;
  ongoing: boolean;
}

export interface AerationIncidentsResponse {
  totalIncidents: number;
  ongoingCount: number;
  totalDurationMinutes: number;
  items: AerationIncidentItem[];
}

const ALERT_CACHE_TTL_MS = 5 * 60 * 1000;
const BUFFER_FLUSH_INTERVAL_MS = 10 * 1000;
const BUFFER_FLUSH_SIZE = 100;



@Injectable()
export class AerationsService
  extends BaseService<
    PressureReading,
    IngestReadingDto,
    Partial<PressureReading>
  >
  implements OnModuleDestroy
{
  private readonly logger = new Logger(AerationsService.name);

  private alertCache = new Map<string, AlertCacheEntry>();

  private readingBuffer: {
    tenant: { connect: { id: string } };
    blowerConfig: { connect: { id: string } };
    psi: number;
    isAlert: boolean;
    deviceTs?: number;
    deviceTime?: Date;
    source: string;
  }[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly aerationsRepository: AerationsRepository,
    private readonly connectionRegistry: DeviceConnectionRegistry,
    @Optional() private readonly subscriptionsService?: SubscriptionsService,
  ) {
    super(aerationsRepository);
    this.flushTimer = setInterval(() => {
      this.flushReadingBuffer().catch((e) =>
        this.logger.error(`Buffer flush error: ${e}`),
      );
    }, BUFFER_FLUSH_INTERVAL_MS);
  }

  onModuleDestroy() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
    }
    this.flushReadingBuffer().catch((e) =>
      this.logger.error(`Shutdown buffer flush error: ${e}`),
    );
  }

  async provision(tenantId: string, createAerationDto: CreateAerationDto) {
    if (!tenantId) {
      throw new BadRequestException('Token no valido');
    }

    const existingBlower = await this.aerationsRepository.findBlowerConfig(
      tenantId,
      createAerationDto.blowerId,
    );
    if (!existingBlower) {
      await this.subscriptionsService?.assertCanAddBlower(tenantId);
    }

    const blowerConfig = await this.aerationsRepository.upsertBlowerConfig(
      tenantId,
      createAerationDto.blowerId,
      { name: createAerationDto.blowerName },
    );

    const key = `blwr_${randomBytes(16).toString('hex')}`;
    const deviceKey = await this.aerationsRepository.createKey(
      key,
      blowerConfig.id,
    );

    return {
      deviceKey: deviceKey.key,
      blowerConfigId: blowerConfig.id,
      blowerId: blowerConfig.blowerId,
      tenantId: blowerConfig.tenantId,
      currentThreshold: blowerConfig.currentThreshold,
    };
  }

  async validateDeviceKey(key: string) {
    const deviceKey = await this.aerationsRepository.findDeviceKey(key);

    if (!deviceKey || !deviceKey.isActive) {
      return null;
    }

    return {
      blowerConfigId: deviceKey.blowerConfig.id,
      blowerId: deviceKey.blowerConfig.blowerId,
      tenantId: deviceKey.blowerConfig.tenantId,
      currentThreshold: deviceKey.blowerConfig.currentThreshold,
      deviceKey: key, // Importante para tu WsConnectionManager
    };
  }

  async listDeviceKeys(tenantId: string) {
    return this.aerationsRepository.findKeysByTenant(tenantId);
  }

  async revokeDeviceKey(key: string, tenantId: string) {
    const existing = await this.aerationsRepository.findDeviceKey(key);

    if (!existing) {
      throw new NotFoundException(`La llave del dispositivo no existe`);
    }

    if (existing.blowerConfig.tenantId !== tenantId) {
      throw new ForbiddenException(
        `La llave del dispositivo no le pertenece a este tenant`,
      );
    }

    const result = await this.aerationsRepository.updateKeyActive(key, false);

    if (existing.blowerConfig.blowerId) {
      this.connectionRegistry.closeByBlowerId(
        tenantId,
        existing.blowerConfig.blowerId,
        'key_revoked',
      );
    }

    return result;
  }

  async updateBlowerConfig(
    tenantId: string,
    blowerId: string,
    dto: UpdateBlowerConfigDto,
  ) {
    const blower = await this.aerationsRepository.findBlowerConfig(
      tenantId,
      blowerId,
    );

    if (!blower) {
      throw new NotFoundException(`Blower ${blowerId} no encontrado`);
    }

    if (blower.tenantId !== tenantId) {
      throw new ForbiddenException(`Blower no pertenece a este tenant`);
    }

    const update: {
      name?: string;
      currentThreshold?: number;
      saveIntervalSeconds?: number;
      scaleFactor?: number;
    } = {};
    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (!trimmed) {
        throw new BadRequestException('El nombre del soplador no puede estar vacío');
      }
      update.name = trimmed;
    }
    if (dto.currentThreshold !== undefined) {
      update.currentThreshold = dto.currentThreshold;
    }
    if (dto.saveIntervalSeconds !== undefined) {
      update.saveIntervalSeconds = dto.saveIntervalSeconds;
    }
    if (dto.scaleFactor !== undefined) {
      update.scaleFactor = dto.scaleFactor;
    }

    if (Object.keys(update).length === 0) {
      throw new BadRequestException(
        'Debe enviar al menos un campo de configuración',
      );
    }

    const updated = await this.aerationsRepository.updateConfig(
      blower.id,
      update,
    );

    if (update.currentThreshold !== undefined) {
      this.connectionRegistry.sendToDevice(tenantId, blowerId, {
        event: 'update_threshold',
        data: { blowerId, threshold: update.currentThreshold },
      });
    }

    const deviceConfig: {
      blowerId: string;
      scaleFactor?: number;
      saveIntervalSeconds?: number;
    } = { blowerId };
    if (update.scaleFactor !== undefined) {
      deviceConfig.scaleFactor = updated.scaleFactor ?? update.scaleFactor;
    }
    if (update.saveIntervalSeconds !== undefined) {
      deviceConfig.saveIntervalSeconds = updated.saveIntervalSeconds;
    }
    if (
      update.scaleFactor !== undefined ||
      update.saveIntervalSeconds !== undefined
    ) {
      this.connectionRegistry.sendToDevice(tenantId, blowerId, {
        event: 'device_config_update',
        data: deviceConfig,
      });
    }

    return updated;
  }

  async deleteBlower(tenantId: string, blowerId: string) {
    const blower = await this.aerationsRepository.findBlowerConfig(
      tenantId,
      blowerId,
    );

    if (!blower) {
      throw new NotFoundException(`Blower ${blowerId} no encontrado`);
    }

    if (blower.tenantId !== tenantId) {
      throw new ForbiddenException(`Blower no pertenece a este tenant`);
    }

    await this.aerationsRepository.deleteBlowerConfig(blower.id);
    this.connectionRegistry.closeByBlowerId(tenantId, blowerId, 'device_removed');

    return { message: `Blower ${blowerId} eliminado correctamente` };
  }

  async registerBlower(tenantId: string, blowerId: string) {
    const existing = await this.aerationsRepository.findBlowerConfig(
      tenantId,
      blowerId,
    );
    if (!existing) {
      await this.subscriptionsService?.assertCanAddBlower(tenantId);
    }
    return this.aerationsRepository.upsertBlowerConfig(tenantId, blowerId);
  }

  private async getCachedAlertState(blowerConfigId: string): Promise<{
    lastSaveAt: number;
    lastAlertState: boolean;
  }> {
    const cached = this.alertCache.get(blowerConfigId);
    const now = Date.now();

    if (cached && now - cached.cachedAt < ALERT_CACHE_TTL_MS) {
      return {
        lastSaveAt: cached.lastSaveAt,
        lastAlertState: cached.lastAlertState,
      };
    }

    const state = await this.aerationsRepository.getAlertState(blowerConfigId);
    this.alertCache.set(blowerConfigId, {
      lastSaveAt: state.lastSaveAt,
      lastAlertState: state.lastAlertState,
      cachedAt: now,
    });
    return {
      lastSaveAt: state.lastSaveAt,
      lastAlertState: state.lastAlertState,
    };
  }

  private async updateCachedAlertState(
    blowerConfigId: string,
    lastSaveAt: Date,
    isAlert: boolean,
  ) {
    await this.aerationsRepository.updateAlertState(
      blowerConfigId,
      lastSaveAt,
      isAlert,
    );
    this.alertCache.set(blowerConfigId, {
      lastSaveAt: lastSaveAt.getTime(),
      lastAlertState: isAlert,
      cachedAt: Date.now(),
    });
  }

  async createReading(ingetReadingDto: IngestReadingDto) { // <-- Cambio clave aquí
    if (!ingetReadingDto.blowerConfigId || !ingetReadingDto.tenantId || !ingetReadingDto.blowerId) {
      this.logger.warn(`Missing required fields: ${JSON.stringify(ingetReadingDto)}`);
      return null;
    }

    const config = await this.aerationsRepository.getBlowerConfigById(
      ingetReadingDto.blowerConfigId,
    );
    if (!config) {
      throw new NotFoundException(
        `BlowerConfig ${ingetReadingDto.blowerConfigId} no encontrado`,
      );
    }
    if (config.tenantId !== ingetReadingDto.tenantId) {
      throw new ForbiddenException(
        `BlowerConfig ${ingetReadingDto.blowerConfigId} no pertenece a este tenant`,
      );
    }

    const isAlert = ingetReadingDto.psi <= config.currentThreshold;
    const { lastSaveAt, lastAlertState } = await this.getCachedAlertState(
      ingetReadingDto.blowerConfigId,
    );

    const now = Date.now();
    const alertChanged = isAlert !== lastAlertState;
    const saveIntervalMs = config.saveIntervalSeconds * 1000;

    if (alertChanged) {
      await this.flushReadingBuffer();

      await this.aerationsRepository.createReading({
        tenant: { connect: { id: ingetReadingDto.tenantId } },
        blowerConfig: { connect: { id: ingetReadingDto.blowerConfigId } },
        psi: ingetReadingDto.psi,
        isAlert,
        deviceTs: ingetReadingDto.deviceTs,
        deviceTime: ingetReadingDto.deviceTime,
        source: 'alert',
      });

      await this.updateCachedAlertState(
        ingetReadingDto.blowerConfigId,
        new Date(now),
        isAlert,
      );

      return { psi: ingetReadingDto.psi, isAlert, source: 'alert' };
    }

    if (now - lastSaveAt >= saveIntervalMs) {
      await this.updateCachedAlertState(
        ingetReadingDto.blowerConfigId,
        new Date(now),
        isAlert,
      );

      this.readingBuffer.push({
        tenant: { connect: { id: ingetReadingDto.tenantId } },
        blowerConfig: { connect: { id: ingetReadingDto.blowerConfigId } },
        psi: ingetReadingDto.psi,
        isAlert,
        deviceTs: ingetReadingDto.deviceTs,
        deviceTime: ingetReadingDto.deviceTime,
        source: 'scheduled',
      });

      if (this.readingBuffer.length >= BUFFER_FLUSH_SIZE) {
        await this.flushReadingBuffer();
      }

      return { psi: ingetReadingDto.psi, isAlert, source: 'scheduled' };
    }

    return null;
  }

  private async flushReadingBuffer() {
    if (this.readingBuffer.length === 0) return;

    const batch = this.readingBuffer.splice(0);
    try {
      await this.aerationsRepository.createManyReadings(
        batch.map((r) => ({
          tenantId: r.tenant.connect.id,
          blowerConfigId: r.blowerConfig.connect.id,
          psi: r.psi,
          isAlert: r.isAlert,
          deviceTs: r.deviceTs,
          deviceTime: r.deviceTime,
          source: r.source,
        })),
      );
      this.logger.debug(`Flushed ${batch.length} pressure readings to DB`);
    } catch (e) {
      this.logger.error(`Failed to flush ${batch.length} readings: ${e}`);
      this.readingBuffer.unshift(...batch);
    }
  }

  async getLatestThreshold(
    tenantId: string,
    blowerId?: string,
  ): Promise<number> {
    if (blowerId) {
      const config = await this.aerationsRepository.findBlowerConfig(
        tenantId,
        blowerId,
      );
      return config?.currentThreshold ?? 2.0;
    } else {
      const config =
        await this.aerationsRepository.getFirstBlowerConfig(tenantId);
      return config?.currentThreshold ?? 2.0;
    }
  }

  async updateThreshold(tenantId: string, blowerId: string, threshold: number) {
    if (!Number.isFinite(threshold) || threshold < 0.1 || threshold > 5.8) {
      throw new BadRequestException(
        'El umbral debe estar entre 0.1 y 5.8 PSI',
      );
    }

    const config = await this.aerationsRepository.findBlowerConfig(
      tenantId,
      blowerId,
    );
    if (!config) {
      this.logger.warn(
        `BlowerConfig not found: tenantId=${tenantId} blowerId=${blowerId}`,
      );
      return null;
    }
    
    const updated = await this.aerationsRepository.updateConfig(config.id, {
      currentThreshold: threshold,
    });

    this.connectionRegistry.sendToDevice(tenantId, blowerId, {
      event: 'update_threshold',
      data: { blowerId, threshold },
    });

    return updated;
  }

  async getAllThresholds(
    tenantId: string,
  ): Promise<{ blowerId: string; threshold: number }[]> {
    const configs = await this.aerationsRepository.getAllBlowerConfigs(
      tenantId,
    );
    return configs.map((c) => ({
      blowerId: c.blowerId,
      threshold: c.currentThreshold,
    }));
  }

  async updateDeviceMetadata(
    blowerConfigId: string,
    data: {
      firmwareVersion?: string;
      wifiRssi?: number;
      uptimeMs?: number;
      freeHeap?: number;
    },
  ) {
    return this.aerationsRepository.updateDeviceMetadata(blowerConfigId, data);
  }

  async updateDeviceConfig(
    blowerConfigId: string,
    data: {
      readIntervalMs?: number;
      scaleFactor?: number;
    },
  ) {
    return this.aerationsRepository.updateConfig(blowerConfigId, data);
  }

  async getBlowerConfigByTenantAndId(tenantId: string, blowerId: string) {
    return this.aerationsRepository.findBlowerConfig(tenantId, blowerId);
  }

  async getBlowerConfigById(blowerConfigId: string) {
    return this.aerationsRepository.getBlowerConfigById(blowerConfigId);
  }

  async getReadingsForChart(tenantId: string, query: ReadingChartQueryDto) {
    let { from, to } = this.getReadingDateRange(query.period);

    const historyCutoff =
      await this.subscriptionsService?.getHistoryCutoffDate(tenantId);
    if (historyCutoff && (!from || from < historyCutoff)) {
      from = historyCutoff;
    }

    const round2 = (value: number) => Math.round(value * 100) / 100;

    if (query.period === ReadingPeriod.TODAY) {
      const readings =
        await this.aerationsRepository.findPressureReadingsForChart(
          tenantId,
          query.blowerConfigId,
          from,
          to,
        );

      const countsByBlower = new Map<string, number>();
      let maxCountForAnyBlower = 0;
      for (const r of readings) {
        const key = r.blowerConfigId ?? '__none__';
        const next = (countsByBlower.get(key) ?? 0) + 1;
        countsByBlower.set(key, next);
        if (next > maxCountForAnyBlower) maxCountForAnyBlower = next;
      }

      if (maxCountForAnyBlower <= 240) {
        return readings.map((reading) => {
          const psi = round2(reading.psi);
          return {
            date: reading.createdAt,
            psi,
            isAlert: reading.isAlert,
            blowerConfigId: reading.blowerConfigId,
            blowerId: reading.blowerConfig?.blowerId,
            blowerName: reading.blowerConfig?.name ?? null,
            minPsi: psi,
            maxPsi: psi,
            samplesCount: 1,
            alertsCount: reading.isAlert ? 1 : 0,
          };
        });
      }

      // Si hoy supera 240 puntos en algún soplador, agrupar cada 15 minutos
      return this.downsampleRawReadings(readings, 15 * 60 * 1000);
    }

    let bucketSeconds: number;
    switch (query.period) {
      case ReadingPeriod.DAYS_7:
        bucketSeconds = 60 * 60; // 1 hora (~168 puntos máx.)
        break;
      case ReadingPeriod.MONTH:
        bucketSeconds = 4 * 60 * 60; // 4 horas (~180 puntos máx.)
        break;
      case ReadingPeriod.YEAR:
        bucketSeconds = 24 * 60 * 60; // 1 día (máx. 365 puntos)
        break;
      case ReadingPeriod.ALL:
      default: {
        const span =
          await this.aerationsRepository.findPressureReadingsTimeSpan(
            tenantId,
            query.blowerConfigId,
            from,
            to,
          );
        const minDate = span._min.createdAt;
        const maxDate = span._max.createdAt;
        if (!minDate || !maxDate) {
          return [];
        }
        const spanDays =
          (maxDate.getTime() - minDate.getTime()) / (24 * 60 * 60 * 1000);
        bucketSeconds = spanDays > 365 ? 7 * 24 * 60 * 60 : 24 * 60 * 60;
        break;
      }
    }

    const bucketed =
      await this.aerationsRepository.findPressureReadingsBucketed(
        tenantId,
        bucketSeconds,
        query.blowerConfigId,
        from,
        to,
      );

    return bucketed.map((row) => ({
      date: row.bucketStart,
      psi: round2(Number(row.avgPsi)),
      isAlert: Boolean(row.isAlert),
      blowerConfigId: row.blowerConfigId,
      blowerId: row.blowerId ?? undefined,
      blowerName: row.blowerName ?? null,
      minPsi: round2(Number(row.minPsi)),
      maxPsi: round2(Number(row.maxPsi)),
      samplesCount: Number(row.samplesCount),
      alertsCount: Number(row.alertsCount),
    }));
  }

  async getIncidents(
    tenantId: string,
    query: IncidentsQueryDto,
  ): Promise<AerationIncidentsResponse> {
    let { from, to } = this.getReadingDateRange(query.period);

    const historyCutoff =
      await this.subscriptionsService?.getHistoryCutoffDate(tenantId);
    if (historyCutoff && (!from || from < historyCutoff)) {
      from = historyCutoff;
    }

    const readings =
      await this.aerationsRepository.findAlertTransitionReadings(
        tenantId,
        query.blowerConfigId,
        from,
        to,
      );

    const now = new Date();
    const round1 = (value: number) => Math.round(value * 10) / 10;
    const round2 = (value: number) => Math.round(value * 100) / 100;

    interface OpenEpisode {
      id: string;
      blowerConfigId: string | null;
      blowerId: string | null;
      blowerName: string | null;
      startedAt: Date;
      minPsi: number;
      readingsCount: number;
    }

    const openByBlower = new Map<string, OpenEpisode>();
    const episodes: AerationIncidentItem[] = [];

    for (const r of readings) {
      const key = r.blowerConfigId ?? '__none__';
      const open = openByBlower.get(key);

      if (r.isAlert) {
        if (!open) {
          openByBlower.set(key, {
            id: `${key}:${r.createdAt.toISOString()}`,
            blowerConfigId: r.blowerConfigId,
            blowerId: r.blowerConfig?.blowerId ?? null,
            blowerName: r.blowerConfig?.name ?? null,
            startedAt: r.createdAt,
            minPsi: r.psi,
            readingsCount: 1,
          });
        } else {
          if (r.psi < open.minPsi) open.minPsi = r.psi;
          open.readingsCount += 1;
        }
      } else if (open) {
        const diffMs = Math.max(0, r.createdAt.getTime() - open.startedAt.getTime());
        episodes.push({
          id: open.id,
          blowerConfigId: open.blowerConfigId,
          blowerId: open.blowerId,
          blowerName: open.blowerName,
          startedAt: open.startedAt,
          endedAt: r.createdAt,
          durationMinutes: round1(diffMs / 60_000),
          minPsi: round2(open.minPsi),
          readingsCount: open.readingsCount,
          ongoing: false,
        });
        openByBlower.delete(key);
      }
    }

    for (const open of openByBlower.values()) {
      const diffMs = Math.max(0, now.getTime() - open.startedAt.getTime());
      episodes.push({
        id: open.id,
        blowerConfigId: open.blowerConfigId,
        blowerId: open.blowerId,
        blowerName: open.blowerName,
        startedAt: open.startedAt,
        endedAt: null,
        durationMinutes: round1(diffMs / 60_000),
        minPsi: round2(open.minPsi),
        readingsCount: open.readingsCount,
        ongoing: true,
      });
    }

    episodes.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());

    const ongoingCount = episodes.filter((e) => e.ongoing).length;
    const totalDurationMinutes = round1(
      episodes.reduce((acc, e) => acc + e.durationMinutes, 0),
    );
    const limit = query.limit ?? 50;

    return {
      totalIncidents: episodes.length,
      ongoingCount,
      totalDurationMinutes,
      items: episodes.slice(0, limit),
    };
  }

  private downsampleRawReadings(
    readings: {
      psi: number;
      isAlert: boolean;
      createdAt: Date;
      blowerConfigId: string | null;
      blowerConfig?: { blowerId: string; name: string | null } | null;
    }[],
    bucketMs: number,
  ) {
    const round2 = (value: number) => Math.round(value * 100) / 100;
    const buckets = new Map<
      string,
      {
        bucketStartMs: number;
        sumPsi: number;
        minPsi: number;
        maxPsi: number;
        isAlert: boolean;
        samplesCount: number;
        alertsCount: number;
        blowerConfigId: string | null;
        blowerId?: string;
        blowerName: string | null;
      }
    >();

    for (const r of readings) {
      const bucketStartMs = Math.floor(r.createdAt.getTime() / bucketMs) * bucketMs;
      const key = `${bucketStartMs}:${r.blowerConfigId ?? '__none__'}`;
      const existing = buckets.get(key);
      if (!existing) {
        buckets.set(key, {
          bucketStartMs,
          sumPsi: r.psi,
          minPsi: r.psi,
          maxPsi: r.psi,
          isAlert: r.isAlert,
          samplesCount: 1,
          alertsCount: r.isAlert ? 1 : 0,
          blowerConfigId: r.blowerConfigId,
          blowerId: r.blowerConfig?.blowerId,
          blowerName: r.blowerConfig?.name ?? null,
        });
      } else {
        existing.sumPsi += r.psi;
        if (r.psi < existing.minPsi) existing.minPsi = r.psi;
        if (r.psi > existing.maxPsi) existing.maxPsi = r.psi;
        if (r.isAlert) {
          existing.isAlert = true;
          existing.alertsCount += 1;
        }
        existing.samplesCount += 1;
      }
    }

    return [...buckets.values()]
      .sort((a, b) => a.bucketStartMs - b.bucketStartMs)
      .map((b) => ({
        date: new Date(b.bucketStartMs),
        psi: round2(b.sumPsi / b.samplesCount),
        isAlert: b.isAlert,
        blowerConfigId: b.blowerConfigId,
        blowerId: b.blowerId,
        blowerName: b.blowerName,
        minPsi: round2(b.minPsi),
        maxPsi: round2(b.maxPsi),
        samplesCount: b.samplesCount,
        alertsCount: b.alertsCount,
      }));
  }

  private getReadingDateRange(period: ReadingPeriod) {
    const now = new Date();
    const currentYear = now.getUTCFullYear();
    const currentMonth = now.getUTCMonth();
    const currentDay = now.getUTCDate();

    switch (period) {
      case ReadingPeriod.DAYS_7: {
        const from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        return { from, to: now };
      }
      case ReadingPeriod.MONTH: {
        const from = new Date(Date.UTC(currentYear, currentMonth, 1));
        const to = new Date(Date.UTC(currentYear, currentMonth + 1, 1));
        return { from, to };
      }
      case ReadingPeriod.YEAR: {
        const from = new Date(Date.UTC(currentYear, 0, 1));
        const to = new Date(Date.UTC(currentYear + 1, 0, 1));
        return { from, to };
      }
      case ReadingPeriod.ALL:
        return { from: undefined, to: undefined };
      case ReadingPeriod.TODAY:
      default: {
        const from = new Date(Date.UTC(currentYear, currentMonth, currentDay));
        const to = new Date(Date.UTC(currentYear, currentMonth, currentDay + 1));
        return { from, to };
      }
    }
  }
}