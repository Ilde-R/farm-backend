import WebSocket from 'ws';
import { JwtService } from '@nestjs/jwt';

jest.mock('@nestjs/event-emitter', () => ({
  EventEmitter2: jest.fn(),
}));

import { EventEmitter2 } from '@nestjs/event-emitter';
import { DeviceConnectionRegistry } from '../../../common/device-connection.registry';
import { AerationsService } from '../services/aeration.service';
import { DeviceTimeService } from '../services/device-time.service';
import { WsConnectionManager } from './ws-connection.manager';

describe('WsConnectionManager', () => {
  it('envía al blower la configuración actual de la base de datos al reconectar', async () => {
    const client = {
      readyState: WebSocket.OPEN,
      on: jest.fn(),
      ping: jest.fn(),
      send: jest.fn(),
      terminate: jest.fn(),
    } as unknown as WebSocket;
    const clientInfo = {
      tenantId: 'tenant-1',
      blowerId: 'blower-1',
      blowerConfigId: 'config-1',
    };
    const registry = {
      clients: new Map([[client, clientInfo]]),
      register: jest.fn(),
      broadcastToUsers: jest.fn(),
      hasConnectionForBlowerConfig: jest.fn().mockReturnValue(false),
      unregister: jest.fn(),
    };
    const aerationsService = {
      getBlowerConfigById: jest.fn().mockResolvedValue({
        currentThreshold: 2.5,
        saveIntervalSeconds: 3600,
        scaleFactor: 0.8095,
      }),
    };
    const deviceTimeService = { clearDeviceInfo: jest.fn() };
    const manager = new WsConnectionManager(
      registry as unknown as DeviceConnectionRegistry,
      {} as JwtService,
      aerationsService as unknown as AerationsService,
      deviceTimeService as unknown as DeviceTimeService,
      { emit: jest.fn() } as unknown as EventEmitter2,
    );
    (client as unknown as { device: object }).device = {};

    await manager.handleClientConnection(client);

    expect(aerationsService.getBlowerConfigById).toHaveBeenCalledWith('config-1');
    expect(client.send).toHaveBeenNthCalledWith(
      1,
      JSON.stringify({
        event: 'device_config_update',
        data: {
          blowerId: 'blower-1',
          scaleFactor: 0.8095,
          saveIntervalSeconds: 3600,
        },
      }),
    );
    expect(client.send).toHaveBeenNthCalledWith(
      2,
      JSON.stringify({
        event: 'update_threshold',
        data: { blowerId: 'blower-1', threshold: 2.5 },
      }),
    );

    manager.handleClientDisconnect(client);
  });

  it('envía ping por intervalo sin generar bucle al recibir pong y termina si no responde', async () => {
    jest.useFakeTimers();
    try {
      let pongHandler: (() => void) | undefined;
      const client = {
        readyState: WebSocket.OPEN,
        on: jest.fn((event: string, cb: () => void) => {
          if (event === 'pong') pongHandler = cb;
        }),
        ping: jest.fn(),
        send: jest.fn(),
        terminate: jest.fn(),
      } as unknown as WebSocket;

      const registry = {
        clients: new Map(),
        register: jest.fn(),
        broadcastToUsers: jest.fn(),
        hasConnectionForBlowerConfig: jest.fn().mockReturnValue(false),
        unregister: jest.fn(),
      };
      const manager = new WsConnectionManager(
        registry as unknown as DeviceConnectionRegistry,
        {} as JwtService,
        {} as AerationsService,
        { clearDeviceInfo: jest.fn() } as unknown as DeviceTimeService,
        { emit: jest.fn() } as unknown as EventEmitter2,
      );

      await manager.handleClientConnection(client);

      expect(client.ping).not.toHaveBeenCalled();

      jest.advanceTimersByTime(25_000);
      expect(client.ping).toHaveBeenCalledTimes(1);

      pongHandler?.();
      expect(client.ping).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(25_000);
      expect(client.ping).toHaveBeenCalledTimes(2);
      expect(client.terminate).not.toHaveBeenCalled();

      jest.advanceTimersByTime(25_000);
      expect(client.terminate).toHaveBeenCalledTimes(1);

      manager.handleClientDisconnect(client);
    } finally {
      jest.useRealTimers();
    }
  });

  it('cierra con 4001 si el cliente se conecta sin token ni device key', async () => {
    const client = {
      readyState: WebSocket.OPEN,
      on: jest.fn(),
      ping: jest.fn(),
      send: jest.fn(),
      close: jest.fn(),
      terminate: jest.fn(),
      __upgradeReq: { url: '/', headers: { host: 'api-biogestion.nhowt.com' } },
    } as unknown as WebSocket;

    const registry = {
      clients: new Map(),
      register: jest.fn(),
      broadcastToUsers: jest.fn(),
      hasConnectionForBlowerConfig: jest.fn().mockReturnValue(false),
      unregister: jest.fn(),
    };
    const manager = new WsConnectionManager(
      registry as unknown as DeviceConnectionRegistry,
      {} as JwtService,
      {} as AerationsService,
      { clearDeviceInfo: jest.fn() } as unknown as DeviceTimeService,
      { emit: jest.fn() } as unknown as EventEmitter2,
    );

    await manager.handleClientConnection(client);

    expect(client.close).toHaveBeenCalledWith(4001, 'Unauthorized');
    expect(registry.register).not.toHaveBeenCalled();
  });

  it('emite alerta offline tras 60s sin reconexión y alerta de reconexión al volver', async () => {
    jest.useFakeTimers();
    try {
      const client = {
        readyState: WebSocket.OPEN,
        on: jest.fn(),
        ping: jest.fn(),
        send: jest.fn(),
        terminate: jest.fn(),
      } as unknown as WebSocket;
      (client as unknown as { device: object }).device = {};

      const clientInfo = {
        tenantId: 'tenant-1',
        blowerId: 'blower-1',
        blowerConfigId: 'config-1',
      };
      const registry = {
        clients: new Map([[client, clientInfo]]),
        register: jest.fn(),
        broadcastToUsers: jest.fn(),
        hasConnectionForBlowerConfig: jest.fn().mockReturnValue(false),
        unregister: jest.fn(),
      };
      const aerationsService = {
        getBlowerConfigById: jest.fn().mockResolvedValue({
          name: 'Soplador 1',
          currentThreshold: 1.5,
          saveIntervalSeconds: 3600,
          scaleFactor: 0.8,
        }),
      };
      const eventEmitter = { emit: jest.fn() };
      const manager = new WsConnectionManager(
        registry as unknown as DeviceConnectionRegistry,
        {} as JwtService,
        aerationsService as unknown as AerationsService,
        { clearDeviceInfo: jest.fn() } as unknown as DeviceTimeService,
        eventEmitter as unknown as EventEmitter2,
      );

      manager.handleClientDisconnect(client);
      await jest.advanceTimersByTimeAsync(59_000);
      expect(eventEmitter.emit).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1_000);
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'aeration.device_offline_alert',
        {
          tenantId: 'tenant-1',
          blowerId: 'blower-1',
          blowerName: 'Soplador 1',
          blowerConfigId: 'config-1',
        },
      );

      await manager.handleClientConnection(client);
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'aeration.device_reconnected',
        {
          tenantId: 'tenant-1',
          blowerId: 'blower-1',
          blowerName: 'Soplador 1',
          blowerConfigId: 'config-1',
        },
      );

      manager.handleClientDisconnect(client);
    } finally {
      jest.useRealTimers();
    }
  });
});
