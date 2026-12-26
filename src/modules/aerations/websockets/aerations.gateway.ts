import { WebSocketGateway, SubscribeMessage, MessageBody, WebSocketServer, ConnectedSocket, OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit } from '@nestjs/websockets';
import { Logger, UseGuards } from '@nestjs/common';
import { Server } from 'ws';
import WebSocket from 'ws';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { WsConnectionManager } from './ws-connection.manager';
import { WsAuthGuard } from '../../auth/guards/ws-auth.guard';
import { AerationsService } from '../services/aeration.service';
import { DeviceTimeService } from '../services/device-time.service';

@UseGuards(WsAuthGuard)
@WebSocketGateway({ maxPayload: 16 * 1024 })
export class AerationsGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(AerationsGateway.name);

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly wsManager: WsConnectionManager,
    private readonly aerationsService: AerationsService,
    private readonly deviceTimeService: DeviceTimeService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  afterInit(server: Server) {
    this.wsManager.setupUpgradeReqInjection(server);
  }

  async handleConnection(client: WebSocket) {
    await this.wsManager.handleClientConnection(client);
  }

  handleDisconnect(client: WebSocket) {
    this.wsManager.handleClientDisconnect(client);
  }

  @SubscribeMessage('pressure_reading')
  handlePressureReading(@MessageBody() data: any, @ConnectedSocket() client: WebSocket) {
    if (!(client as any).device) return;
    const clientInfo = this.wsManager.getClientInfo(client);
    if (!clientInfo?.tenantId || !clientInfo.blowerConfigId) return;

    this.logger.debug(
      `pressure_reading recibido: blowerId=${clientInfo.blowerId ?? 'unknown'} psi=${data?.psi} ts=${data?.ts}`,
    );

    this.eventEmitter.emit('device.reading_received', { data, clientInfo });

    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ event: 'reading_ack', data: { ok: true, ts: Date.now() } }));
    }
  }

  @OnEvent('database.reading_saved')
  broadcastToMobileApp(payload: { tenantId: string, reading: any }) {
    this.wsManager.registry.broadcastToUsers(payload.tenantId, {
      event: 'pressure_reading',
      data: payload.reading,
    });
  }

  @SubscribeMessage('set_new_threshold')
  async handleSetNewThreshold(@MessageBody() data: { blowerId?: string; threshold: number }, @ConnectedSocket() client: WebSocket) {
    const clientInfo = this.wsManager.getClientInfo(client);
    const blowerId = data?.blowerId || clientInfo?.blowerId;

    if (!blowerId || !clientInfo?.tenantId) {
      return { status: 'error', message: 'blowerId requerido' };
    }

    try {
      await this.aerationsService.updateThreshold(
        clientInfo.tenantId,
        blowerId,
        data?.threshold,
      );

      this.wsManager.registry.broadcastToUsers(clientInfo.tenantId, {
        event: 'update_threshold',
        data: { threshold: data.threshold, blowerId },
      });

      return { status: 'success', threshold: data.threshold, blowerId };
    } catch (error) {
      return {
        status: 'error',
        message: error instanceof Error ? error.message : 'Error actualizando umbral',
      };
    }
  }

  @SubscribeMessage('register_blower')
  async handleRegisterBlower(@MessageBody() data: { blowerId: string }, @ConnectedSocket() client: WebSocket) {
    if (!(client as any).device) {
      return { status: 'error', message: 'Solo dispositivos autorizados pueden registrarse' };
    }

    const clientInfo = this.wsManager.getClientInfo(client);
    if (!clientInfo?.tenantId) return { status: 'error', message: 'Not authenticated' };

    const blowerId = clientInfo.blowerId ?? data?.blowerId;
    if (!blowerId) return { status: 'error', message: 'blowerId requerido' };

    try {
      const config = await this.aerationsService.registerBlower(clientInfo.tenantId, blowerId);

      if (clientInfo) {
        clientInfo.blowerConfigId = config.id;
        clientInfo.blowerId = blowerId;
        this.wsManager.registry.register(client, clientInfo);
      }

      client.send(JSON.stringify({
        event: 'blower_registered',
        data: { blowerConfigId: config.id, currentThreshold: config.currentThreshold },
      }));
    } catch (error) {
      return {
        status: 'error',
        message: error instanceof Error ? error.message : 'No se pudo registrar el blower',
      };
    }
  }

  @SubscribeMessage('device_info')
  async handleDeviceInfo(
    @MessageBody()
    data: {
      firmwareVersion?: unknown;
      wifiRssi?: unknown;
      uptimeMs?: unknown;
      freeHeap?: unknown;
    },
    @ConnectedSocket() client: WebSocket,
  ) {
    if (!(client as any).device) return;
    const clientInfo = this.wsManager.getClientInfo(client);
    if (!clientInfo?.tenantId || !clientInfo.blowerConfigId || !data || typeof data !== 'object') {
      return;
    }

    const metadata: {
      firmwareVersion?: string;
      wifiRssi?: number;
      uptimeMs?: number;
      freeHeap?: number;
    } = {};

    if (typeof data.firmwareVersion === 'string') {
      const trimmed = data.firmwareVersion.trim();
      if (trimmed.length > 0) {
        metadata.firmwareVersion = trimmed.slice(0, 64);
      }
    }

    if (typeof data.wifiRssi === 'number' && Number.isFinite(data.wifiRssi)) {
      metadata.wifiRssi = Math.round(data.wifiRssi);
    }

    if (typeof data.uptimeMs === 'number' && Number.isFinite(data.uptimeMs) && data.uptimeMs >= 0) {
      const uptimeMs = Math.floor(data.uptimeMs);
      this.deviceTimeService.registrarDeviceInfo(clientInfo.blowerConfigId, uptimeMs);
      metadata.uptimeMs = Math.min(uptimeMs, 2_147_483_647);
    }

    if (typeof data.freeHeap === 'number' && Number.isFinite(data.freeHeap) && data.freeHeap >= 0) {
      metadata.freeHeap = Math.min(Math.floor(data.freeHeap), 2_147_483_647);
    }

    if (Object.keys(metadata).length === 0) return;

    await this.aerationsService.updateDeviceMetadata(clientInfo.blowerConfigId, metadata);

    this.logger.log(
      `device_info recibido: blowerId=${clientInfo.blowerId ?? 'unknown'} ${JSON.stringify(metadata)}`,
    );

    this.wsManager.registry.broadcastToUsers(clientInfo.tenantId, {
      event: 'device_info',
      data: {
        blowerId: clientInfo.blowerId,
        blowerConfigId: clientInfo.blowerConfigId,
        ...metadata,
      },
    });
  }
}