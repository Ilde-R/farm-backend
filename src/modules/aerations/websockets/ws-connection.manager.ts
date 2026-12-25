import { Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Server } from 'ws';
import WebSocket from 'ws';
import { IncomingMessage } from 'http';
import { JwtService } from '@nestjs/jwt';
import { DeviceTimeService } from '../services/device-time.service';
import { DeviceConnectionRegistry, EnrichedClient, UserAuth } from '../../../common/device-connection.registry';
import { SubscriptionsService } from '../../subscriptions/subscriptions.service';
import { AerationsService } from '../services/aeration.service';

interface DeviceAuth {
  tenantId: string;
  blowerId: string;
  blowerConfigId: string;
  currentThreshold: number;
  deviceKey: string;
}

@Injectable()
export class WsConnectionManager {
  private readonly logger = new Logger(WsConnectionManager.name);
  private heartbeatTimers = new Map<WebSocket, ReturnType<typeof setInterval>>();
  private aliveClients = new WeakSet<WebSocket>();
  private revalidationTimers = new Map<WebSocket, ReturnType<typeof setInterval>>();
  private offlineAlertTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private notifiedOfflineDevices = new Set<string>();
  private readonly HEARTBEAT_INTERVAL_MS = 25 * 1000;
  private readonly OFFLINE_ALERT_DELAY_MS = 60 * 1000;
  private readonly DEVICE_REVALIDATION_INTERVAL_MS = 5 * 60 * 1000;

  constructor(
    public readonly registry: DeviceConnectionRegistry,
    private readonly jwtService: JwtService,
    private readonly aerationsService: AerationsService,
    private readonly deviceTimeService: DeviceTimeService,
    private readonly eventEmitter: EventEmitter2,
    @Optional() private readonly subscriptionsService?: SubscriptionsService,
  ) {}

  setupUpgradeReqInjection(server: Server) {
    server.on('connection', (client: WebSocket, request: IncomingMessage) => {
      (client as any).__upgradeReq = request;
    });
  }

  getClientInfo(client: WebSocket): EnrichedClient | undefined {
    let info = this.registry.clients.get(client);
    if (!info) {
      const device = (client as any).device as DeviceAuth;
      if (device) return { tenantId: device.tenantId, blowerId: device.blowerId, blowerConfigId: device.blowerConfigId };
      const user = (client as any).user as UserAuth;
      if (user) return { tenantId: user.tenantId };
    }
    return info;
  }

  async handleClientConnection(client: WebSocket) {
    const req = (client as any).__upgradeReq as IncomingMessage;
    if (req) {
      try {
        const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
        const token = url.searchParams.get('token');
        const deviceKey = (url.searchParams.get('key') || req.headers['key']) as string;

        if (deviceKey) {
          const device = await this.aerationsService.validateDeviceKey(deviceKey);
          if (device) {
            (client as any).device = { ...device, deviceKey };
          } else {
            this.logger.warn('Conexión WS rechazada: device key inválida o revocada');
            client.close(4001, 'Device key revoked');
            return;
          }
        } else if (token) {
          try {
            const payload = await this.jwtService.verifyAsync(token);
            (client as any).user = payload;
          } catch {
            this.logger.warn('Conexión WS rechazada: token JWT inválido');
            client.close(4001, 'Invalid token');
            return;
          }
        } else {
          this.logger.warn('Conexión WS rechazada: sin token ni device key');
          client.close(4001, 'Unauthorized');
          return;
        }
      } catch (e) {
        this.logger.warn(`Conexión WS fallida: ${e instanceof Error ? e.message : 'Unknown'}`);
        client.close(4001, 'Connection failed');
        return;
      }
    }

    const info = this.getClientInfo(client);
    if (info?.tenantId && this.subscriptionsService) {
      const allowed = await this.subscriptionsService.isTenantActive(info.tenantId);
      if (!allowed) {
        this.logger.warn(
          `Conexión WS rechazada por suscripción inactiva: tenantId=${info.tenantId}`,
        );
        if (client.readyState === WebSocket.OPEN) {
          client.send(
            JSON.stringify({
              event: 'auth_error',
              data: { reason: 'subscription_suspended' },
            }),
          );
        }
        client.close(4001, 'Subscription inactive');
        return;
      }
    }

    if (info) this.registry.register(client, info);

    this.aliveClients.add(client);
    client.on('pong', () => this.aliveClients.add(client));
    this.startHeartbeat(client);
    this.startDeviceRevalidation(client);

    const device = (client as any).device;
    if (device && info?.blowerConfigId) {
      const pendingOfflineTimer = this.offlineAlertTimers.get(info.blowerConfigId);
      if (pendingOfflineTimer) {
        clearTimeout(pendingOfflineTimer);
        this.offlineAlertTimers.delete(info.blowerConfigId);
      }

      this.logger.log(
        `ESP32 conectado: blowerId=${info.blowerId} tenantId=${info.tenantId}`,
      );
      this.registry.broadcastToUsers(info.tenantId, {
        event: 'device_online',
        data: {
          blowerId: info.blowerId,
          blowerConfigId: info.blowerConfigId,
        },
      });
      const config = await this.aerationsService.getBlowerConfigById(info.blowerConfigId);

      if (this.notifiedOfflineDevices.has(info.blowerConfigId)) {
        this.notifiedOfflineDevices.delete(info.blowerConfigId);
        this.eventEmitter.emit('aeration.device_reconnected', {
          tenantId: info.tenantId,
          blowerId: info.blowerId,
          blowerName: config?.name ?? null,
          blowerConfigId: info.blowerConfigId,
        });
      }

      if (config) {
        client.send(JSON.stringify({
          event: 'device_config_update',
          data: {
            blowerId: info.blowerId,
            ...(config.scaleFactor !== null ? { scaleFactor: config.scaleFactor } : {}),
            saveIntervalSeconds: config.saveIntervalSeconds,
          },
        }));
        client.send(JSON.stringify({
          event: 'update_threshold',
          data: { blowerId: info.blowerId, threshold: config.currentThreshold },
        }));
      }
    } else if (info?.tenantId) {
      this.logger.log(`Cliente usuario WS conectado: tenantId=${info.tenantId}`);
    }
  }

  handleClientDisconnect(client: WebSocket) {
    clearInterval(this.heartbeatTimers.get(client));
    this.heartbeatTimers.delete(client);
    this.aliveClients.delete(client);
    clearInterval(this.revalidationTimers.get(client));
    this.revalidationTimers.delete(client);
    const info = this.registry.clients.get(client);

    if (info?.blowerConfigId && !this.registry.hasConnectionForBlowerConfig(info.blowerConfigId, client)) {
      this.deviceTimeService.clearDeviceInfo(info.blowerConfigId);
      if (info.blowerId) {
        this.scheduleOfflineAlert(info.tenantId, info.blowerId, info.blowerConfigId);
      }
    }
    if (info?.blowerId) {
      this.logger.log(`ESP32 desconectado: blowerId=${info.blowerId}`);
      this.registry.broadcastToUsers(info.tenantId, { event: 'device_offline', data: { blowerId: info.blowerId } }, client);
    }
    this.registry.unregister(client);
  }

  private scheduleOfflineAlert(
    tenantId: string,
    blowerId: string,
    blowerConfigId: string,
  ) {
    const existing = this.offlineAlertTimers.get(blowerConfigId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(async () => {
      this.offlineAlertTimers.delete(blowerConfigId);
      if (this.registry.hasConnectionForBlowerConfig(blowerConfigId)) {
        return;
      }

      this.notifiedOfflineDevices.add(blowerConfigId);
      let blowerName: string | null = null;
      try {
        const config = await this.aerationsService.getBlowerConfigById(blowerConfigId);
        blowerName = config?.name ?? null;
      } catch (e) {
        this.logger.warn(
          `No se pudo leer config para alerta offline (${blowerId}): ${e instanceof Error ? e.message : 'Unknown'}`,
        );
      }

      this.eventEmitter.emit('aeration.device_offline_alert', {
        tenantId,
        blowerId,
        blowerName,
        blowerConfigId,
      });
    }, this.OFFLINE_ALERT_DELAY_MS);

    this.offlineAlertTimers.set(blowerConfigId, timer);
  }

  private startHeartbeat(client: WebSocket) {
    clearInterval(this.heartbeatTimers.get(client));
    const timer = setInterval(() => {
      if (!this.aliveClients.has(client)) {
        const info = this.registry.clients.get(client);
        this.logger.warn(
          `Heartbeat timeout, terminando socket${info?.blowerId ? ` (blowerId=${info.blowerId})` : ''}`,
        );
        clearInterval(timer);
        this.heartbeatTimers.delete(client);
        client.terminate();
        return;
      }

      this.aliveClients.delete(client);
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }, this.HEARTBEAT_INTERVAL_MS);

    this.heartbeatTimers.set(client, timer);
  }

  private startDeviceRevalidation(client: WebSocket) {
    const deviceKey = (client as any).device?.deviceKey;
    const tenantId = (client as any).device?.tenantId as string | undefined;
    if (!deviceKey) return;

    this.revalidationTimers.set(client, setInterval(async () => {
      const valid = await this.aerationsService.validateDeviceKey(deviceKey);
      const subActive =
        tenantId && this.subscriptionsService
          ? await this.subscriptionsService.isTenantActive(tenantId)
          : true;

      if (!valid || !subActive) {
        const reason = !valid ? 'key_revoked' : 'subscription_suspended';
        client.send(JSON.stringify({ event: 'auth_error', data: { reason } }));
        client.close(4001, !valid ? 'Device key revoked' : 'Subscription inactive');
        clearInterval(this.revalidationTimers.get(client));
      }
    }, this.DEVICE_REVALIDATION_INTERVAL_MS));
  }
}