import { ForbiddenException, HttpException, HttpStatus } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import { DeviceConnectionRegistry } from '../../common/device-connection.registry';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionsService } from './subscriptions.service';

describe('SubscriptionsService', () => {
  const basePlan = {
    id: 'plan-basic',
    code: 'BASIC',
    name: 'Básico',
    priceMonthlyMxn: 1490,
    maxBlowers: 2,
    maxTanks: 10,
    maxUsers: 3,
    historyDays: 30,
    pushNotificationsEnabled: true,
    realtimeAlertsEnabled: true,
  };

  let prisma: {
    tenant: { findUnique: jest.Mock; update: jest.Mock };
    plan: { findUnique: jest.Mock };
    subscription: { upsert: jest.Mock };
    blowerConfig: { count: jest.Mock };
    tank: { count: jest.Mock };
    user: { count: jest.Mock };
  };
  let registry: { closeByTenantId: jest.Mock };
  let service: SubscriptionsService;

  beforeEach(() => {
    prisma = {
      tenant: { findUnique: jest.fn(), update: jest.fn() },
      plan: { findUnique: jest.fn() },
      subscription: { upsert: jest.fn() },
      blowerConfig: { count: jest.fn() },
      tank: { count: jest.fn() },
      user: { count: jest.fn() },
    };
    registry = { closeByTenantId: jest.fn() };
    service = new SubscriptionsService(
      prisma as unknown as PrismaService,
      registry as unknown as DeviceConnectionRegistry,
    );
  });

  it('permite acceso cuando la suscripción está activa y vigente', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      id: 'tenant-1',
      isActive: true,
      subscription: {
        status: SubscriptionStatus.active,
        currentPeriodStart: new Date(Date.now() - 86_400_000),
        currentPeriodEnd: new Date(Date.now() + 10 * 86_400_000),
        gracePeriodDays: 3,
        plan: basePlan,
      },
    });

    const entitlements = await service.assertTenantActive('tenant-1');
    expect(entitlements.isAllowed).toBe(true);
    expect(entitlements.inGracePeriod).toBe(false);
    expect(entitlements.daysRemaining).toBeGreaterThanOrEqual(9);
  });

  it('permite acceso durante el período de gracia y marca inGracePeriod=true', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      id: 'tenant-1',
      isActive: true,
      subscription: {
        status: SubscriptionStatus.past_due,
        currentPeriodStart: new Date(Date.now() - 32 * 86_400_000),
        currentPeriodEnd: new Date(Date.now() - 1 * 86_400_000),
        gracePeriodDays: 3,
        plan: basePlan,
      },
    });

    const entitlements = await service.assertTenantActive('tenant-1');
    expect(entitlements.isAllowed).toBe(true);
    expect(entitlements.inGracePeriod).toBe(true);
  });

  it('lanza HTTP 402 cuando la suscripción venció más allá del período de gracia', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      id: 'tenant-1',
      isActive: true,
      subscription: {
        status: SubscriptionStatus.active,
        currentPeriodStart: new Date(Date.now() - 40 * 86_400_000),
        currentPeriodEnd: new Date(Date.now() - 5 * 86_400_000),
        gracePeriodDays: 3,
        plan: basePlan,
      },
    });

    try {
      await service.assertTenantActive('tenant-1');
      fail('Debió lanzar HttpException 402');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
  });

  it('bloquea creación de sopladores y tanques cuando se alcanza el límite del plan', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      id: 'tenant-1',
      isActive: true,
      subscription: {
        status: SubscriptionStatus.active,
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 10 * 86_400_000),
        gracePeriodDays: 3,
        plan: basePlan,
      },
    });
    prisma.blowerConfig.count.mockResolvedValue(2);
    prisma.tank.count.mockResolvedValue(10);

    await expect(service.assertCanAddBlower('tenant-1')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.assertCanAddTank('tenant-1')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('desconecta sockets del tenant cuando el superadmin suspende la suscripción', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      id: 'tenant-1',
      isActive: true,
      subscription: {
        planId: 'plan-basic',
        status: SubscriptionStatus.active,
        currentPeriodEnd: new Date(Date.now() + 10 * 86_400_000),
      },
    });
    prisma.subscription.upsert.mockResolvedValue({
      id: 'sub-1',
      tenantId: 'tenant-1',
      status: SubscriptionStatus.suspended,
      plan: basePlan,
    });

    await service.updateTenantSubscription('tenant-1', {
      status: SubscriptionStatus.suspended,
    });

    expect(registry.closeByTenantId).toHaveBeenCalledWith(
      'tenant-1',
      'subscription_suspended',
    );
  });

  it('respeta feature flags del plan (pushNotificationsEnabled=false)', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      id: 'tenant-1',
      isActive: true,
      subscription: {
        status: SubscriptionStatus.active,
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 10 * 86_400_000),
        gracePeriodDays: 3,
        plan: { ...basePlan, pushNotificationsEnabled: false },
      },
    });

    const allowed = await service.isFeatureEnabled(
      'tenant-1',
      'pushNotificationsEnabled',
    );
    expect(allowed).toBe(false);
  });
});
