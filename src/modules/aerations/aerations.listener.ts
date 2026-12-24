import { Injectable, Logger } from '@nestjs/common';
import { OnEvent, EventEmitter2 } from '@nestjs/event-emitter';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { DeviceTimeService } from './services/device-time.service';
import { IngestReadingDto } from './dto/ingest-reading.dto';
import { AerationsService } from './services/aeration.service';

@Injectable()
export class AerationsEventListener {
  private readonly logger = new Logger(AerationsEventListener.name);

  constructor(
    private readonly aerationsService: AerationsService,
    private readonly deviceTimeService: DeviceTimeService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  @OnEvent('device.reading_received')
  async processReading(payload: { data: any; clientInfo: any }) {

    const { data, clientInfo } = payload;

    try {
      // 2. Tipamos con IngestReadingDto
      const enriched: IngestReadingDto = {
        psi: data.psi ?? 0,
        blowerConfigId: clientInfo.blowerConfigId,
        tenantId: clientInfo.tenantId,
        blowerId: clientInfo.blowerId,
        deviceTs: data.ts,
        deviceTime: data.ts !== undefined && clientInfo?.blowerConfigId
            ? this.deviceTimeService.toRealTime(clientInfo.blowerConfigId, data.ts)
            : undefined,
      };

      // 3. Validamos usando IngestReadingDto
      const dto = plainToInstance(IngestReadingDto, enriched);
      const errors = await validate(dto);
      
      if (errors.length > 0) {
        this.logger.warn(`Invalid ESP32 data: ${errors.map((e) => Object.values(e.constraints || {}).join(', ')).join('; ')}`);
        return; 
      }

      const saved = await this.aerationsService.createReading(dto);
      const config = dto.blowerConfigId
        ? await this.aerationsService.getBlowerConfigById(dto.blowerConfigId)
        : null;

      if (saved) {
        dto.isAlert = saved.isAlert;
        dto.source = saved.source;
        if (config) {
          dto.currentThreshold = config.currentThreshold;
        }
      } else if (config) {
        dto.isAlert = dto.psi <= config.currentThreshold;
        dto.currentThreshold = config.currentThreshold;
      }

      if (saved?.source === 'alert' && dto.tenantId && dto.blowerId && dto.blowerConfigId) {
        this.eventEmitter.emit('aeration.alert_changed', {
          tenantId: dto.tenantId,
          blowerId: dto.blowerId,
          blowerName: config?.name ?? null,
          blowerConfigId: dto.blowerConfigId,
          psi: dto.psi,
          threshold: config?.currentThreshold ?? dto.currentThreshold ?? 0,
          isAlert: saved.isAlert,
        });
      }

      this.eventEmitter.emit('database.reading_saved', {
        tenantId: dto.tenantId,
        reading: dto
      });

    } catch (error) {
      this.logger.error(`Error saving reading: ${error instanceof Error ? error.message : 'Unknown'}`);
    }
  }
}