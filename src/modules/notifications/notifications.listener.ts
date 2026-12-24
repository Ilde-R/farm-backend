import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ExpoService } from './expo.service';

export interface AerationAlertChangedPayload {
  tenantId: string;
  blowerId: string;
  blowerName?: string | null;
  blowerConfigId: string;
  psi: number;
  threshold: number;
  isAlert: boolean;
}

@Injectable()
export class NotificationsListener {
  private readonly logger = new Logger(NotificationsListener.name);

  constructor(private readonly expoService: ExpoService) {}

  @OnEvent('aeration.alert_changed')
  async handleAerationAlertChanged(payload: AerationAlertChangedPayload) {
    const label = payload.blowerName || payload.blowerId;
    const psiFormatted = Number(payload.psi).toFixed(2);
    const thresholdFormatted = Number(payload.threshold).toFixed(2);

    const title = payload.isAlert
      ? `Alerta de presión baja — ${label}`
      : `Presión normalizada — ${label}`;
    const body = payload.isAlert
      ? `Presión actual: ${psiFormatted} PSI (umbral mínimo: ${thresholdFormatted} PSI).`
      : `Presión actual: ${psiFormatted} PSI (sobre el umbral de ${thresholdFormatted} PSI).`;

    try {
      const result = await this.expoService.sendToTenant(payload.tenantId, {
        title,
        body,
        priority: payload.isAlert ? 'high' : 'default',
        channelId: 'alerts',
        data: {
          type: 'pressure_alert',
          blowerId: payload.blowerId,
          blowerConfigId: payload.blowerConfigId,
          psi: payload.psi,
          threshold: payload.threshold,
          isAlert: payload.isAlert,
        },
      });
      this.logger.log(
        `Push Expo (${payload.isAlert ? 'ALERTA' : 'RECUPERADO'}) blowerId=${payload.blowerId} enviados=${result.sent}`,
      );
    } catch (error) {
      this.logger.error(
        `Error en NotificationsListener: ${error instanceof Error ? error.message : 'Unknown'}`,
      );
    }
  }
}
