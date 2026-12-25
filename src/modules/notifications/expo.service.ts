import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { Expo, ExpoPushMessage } from 'expo-server-sdk';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';

export interface PushNotificationPayload {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  channelId?: string;
  priority?: 'default' | 'normal' | 'high';
}

@Injectable()
export class ExpoService {
  private readonly logger = new Logger(ExpoService.name);
  private readonly expo: Expo;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly subscriptionsService?: SubscriptionsService,
  ) {
    const accessToken = process.env.EXPO_ACCESS_TOKEN;
    this.expo = new Expo(accessToken ? { accessToken } : undefined);
  }

  async registerToken(userId: string, token: string, platform?: string) {
    if (!Expo.isExpoPushToken(token)) {
      throw new BadRequestException('Push token de Expo inválido');
    }

    return this.prisma.pushToken.upsert({
      where: { token },
      update: { userId, ...(platform !== undefined ? { platform } : {}) },
      create: { token, userId, platform },
    });
  }

  async unregisterToken(userId: string, token: string) {
    await this.prisma.pushToken.deleteMany({
      where: { token, userId },
    });
    return { removed: true };
  }

  async sendToTenant(tenantId: string, payload: PushNotificationPayload) {
    if (this.subscriptionsService) {
      const enabled = await this.subscriptionsService.isFeatureEnabled(
        tenantId,
        'pushNotificationsEnabled',
      );
      if (!enabled) {
        return { sent: 0 };
      }
    }

    const records = await this.prisma.pushToken.findMany({
      where: { user: { tenantId } },
      select: { token: true },
    });

    const validTokens = records
      .map((r) => r.token)
      .filter((token) => Expo.isExpoPushToken(token));

    if (validTokens.length === 0) {
      return { sent: 0 };
    }

    const messages: ExpoPushMessage[] = validTokens.map((to) => ({
      to,
      sound: 'default',
      title: payload.title,
      body: payload.body,
      data: payload.data,
      priority: payload.priority ?? 'high',
      channelId: payload.channelId ?? 'alerts',
    }));

    const chunks = this.expo.chunkPushNotifications(messages);
    const invalidTokens: string[] = [];
    let sent = 0;

    for (const chunk of chunks) {
      try {
        const tickets = await this.expo.sendPushNotificationsAsync(chunk);
        tickets.forEach((ticket, index) => {
          if (ticket.status === 'ok') {
            sent += 1;
            return;
          }

          const target = chunk[index]?.to;
          const tokenStr = typeof target === 'string' ? target : undefined;
          this.logger.warn(
            `Error enviando push Expo (${ticket.details?.error ?? 'unknown'}): ${ticket.message}`,
          );
          if (ticket.details?.error === 'DeviceNotRegistered' && tokenStr) {
            invalidTokens.push(tokenStr);
          }
        });
      } catch (error) {
        this.logger.error(
          `Fallo enviando chunk a Expo: ${error instanceof Error ? error.message : 'Unknown'}`,
        );
      }
    }

    if (invalidTokens.length > 0) {
      await this.prisma.pushToken.deleteMany({
        where: { token: { in: invalidTokens } },
      });
      this.logger.log(
        `Eliminados ${invalidTokens.length} push tokens no registrados`,
      );
    }

    return { sent };
  }
}
