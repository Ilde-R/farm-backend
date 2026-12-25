import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

const mockSendPushNotificationsAsync = jest.fn();
const mockChunkPushNotifications = jest.fn((msgs: unknown[]) => [msgs]);

jest.mock('@nestjs/event-emitter', () => ({
  OnEvent: () => () => undefined,
}));

jest.mock('expo-server-sdk', () => {
  class MockExpo {
    static isExpoPushToken(token: unknown) {
      return (
        typeof token === 'string' &&
        (token.startsWith('ExponentPushToken[') ||
          token.startsWith('ExpoPushToken['))
      );
    }

    chunkPushNotifications = mockChunkPushNotifications;
    sendPushNotificationsAsync = mockSendPushNotificationsAsync;
  }

  return { Expo: MockExpo, default: MockExpo };
});

import { ExpoService } from './expo.service';
import { NotificationsListener } from './notifications.listener';

describe('ExpoService & NotificationsListener', () => {
  let prisma: {
    pushToken: {
      upsert: jest.Mock;
      deleteMany: jest.Mock;
      findMany: jest.Mock;
    };
  };
  let service: ExpoService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      pushToken: {
        upsert: jest.fn(),
        deleteMany: jest.fn(),
        findMany: jest.fn(),
      },
    };
    service = new ExpoService(prisma as unknown as PrismaService);
  });

  it('rechaza tokens con formato inválido al registrar', async () => {
    await expect(
      service.registerToken('user-1', 'token-invalido', 'android'),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.pushToken.upsert).not.toHaveBeenCalled();
  });

  it('registra un Expo Push Token válido haciendo upsert', async () => {
    const token = 'ExponentPushToken[abc123]';
    prisma.pushToken.upsert.mockResolvedValue({ id: 'pt-1', token });

    const res = await service.registerToken('user-1', token, 'ios');

    expect(res).toEqual({ id: 'pt-1', token });
    expect(prisma.pushToken.upsert).toHaveBeenCalledWith({
      where: { token },
      update: { userId: 'user-1', platform: 'ios' },
      create: { token, userId: 'user-1', platform: 'ios' },
    });
  });

  it('envía notificaciones al tenant y limpia tokens DeviceNotRegistered', async () => {
    const validToken = 'ExponentPushToken[ok123]';
    const staleToken = 'ExponentPushToken[dead456]';

    prisma.pushToken.findMany.mockResolvedValue([
      { token: validToken },
      { token: staleToken },
    ]);
    mockSendPushNotificationsAsync.mockResolvedValue([
      { status: 'ok', id: 'ticket-1' },
      {
        status: 'error',
        message: 'Not registered',
        details: { error: 'DeviceNotRegistered' },
      },
    ]);

    const result = await service.sendToTenant('tenant-1', {
      title: 'Alerta',
      body: 'Presión baja',
    });

    expect(result).toEqual({ sent: 1 });
    expect(prisma.pushToken.deleteMany).toHaveBeenCalledWith({
      where: { token: { in: [staleToken] } },
    });
  });

  it('NotificationsListener envía alerta alta cuando isAlert=true', async () => {
    const expoMock = {
      sendToTenant: jest.fn().mockResolvedValue({ sent: 1 }),
    };
    const listener = new NotificationsListener(
      expoMock as unknown as ExpoService,
    );

    await listener.handleAerationAlertChanged({
      tenantId: 'tenant-1',
      blowerId: 'blower-1',
      blowerName: 'Soplador 1',
      blowerConfigId: 'cfg-1',
      psi: 0.85,
      threshold: 1.5,
      isAlert: true,
    });

    expect(expoMock.sendToTenant).toHaveBeenCalledWith(
      'tenant-1',
      expect.objectContaining({
        title: 'Alerta de presión baja — Soplador 1',
        body: 'Presión actual: 0.85 PSI (umbral mínimo: 1.50 PSI).',
        priority: 'high',
        channelId: 'alerts',
      }),
    );
  });

  it('NotificationsListener envía notificación sobria al normalizarse la presión', async () => {
    const expoMock = {
      sendToTenant: jest.fn().mockResolvedValue({ sent: 1 }),
    };
    const listener = new NotificationsListener(
      expoMock as unknown as ExpoService,
    );

    await listener.handleAerationAlertChanged({
      tenantId: 'tenant-1',
      blowerId: 'blower-1',
      blowerName: 'Soplador 1',
      blowerConfigId: 'cfg-1',
      psi: 2.1,
      threshold: 1.5,
      isAlert: false,
    });

    expect(expoMock.sendToTenant).toHaveBeenCalledWith(
      'tenant-1',
      expect.objectContaining({
        title: 'Presión normalizada — Soplador 1',
        body: 'Presión actual: 2.10 PSI (sobre el umbral de 1.50 PSI).',
        priority: 'default',
        channelId: 'alerts',
      }),
    );
  });

  it('NotificationsListener envía alerta de desconexión y reconexión sin emojis', async () => {
    const expoMock = {
      sendToTenant: jest.fn().mockResolvedValue({ sent: 1 }),
    };
    const listener = new NotificationsListener(
      expoMock as unknown as ExpoService,
    );

    await listener.handleDeviceOfflineAlert({
      tenantId: 'tenant-1',
      blowerId: 'blower-1',
      blowerName: 'Soplador 1',
      blowerConfigId: 'cfg-1',
    });

    expect(expoMock.sendToTenant).toHaveBeenCalledWith(
      'tenant-1',
      expect.objectContaining({
        title: 'Sensor desconectado — Soplador 1',
        priority: 'high',
        channelId: 'alerts',
        data: expect.objectContaining({ type: 'device_offline' }),
      }),
    );

    await listener.handleDeviceReconnected({
      tenantId: 'tenant-1',
      blowerId: 'blower-1',
      blowerName: 'Soplador 1',
      blowerConfigId: 'cfg-1',
    });

    expect(expoMock.sendToTenant).toHaveBeenCalledWith(
      'tenant-1',
      expect.objectContaining({
        title: 'Sensor reconectado — Soplador 1',
        priority: 'default',
        channelId: 'alerts',
        data: expect.objectContaining({ type: 'device_online' }),
      }),
    );
  });
});
