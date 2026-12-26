import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import { TenantContext } from '../../common/context/tenant.context';
import { DeviceConnectionRegistry } from '../../common/device-connection.registry';
import { PrismaService } from '../../prisma/prisma.service';
import { CreatePlanDto } from './dto/create-plan.dto';
import { UpdatePlanDto } from './dto/update-plan.dto';
import { UpdateTenantSubscriptionDto } from './dto/update-tenant-subscription.dto';

export interface TenantEntitlements {
  tenantId: string;
  tenantName: string | null;
  tenantActive: boolean;
  hasSubscription: boolean;
  isAllowed: boolean;
  blockReason:
    | 'TENANT_INACTIVE'
    | 'SUBSCRIPTION_SUSPENDED'
    | 'SUBSCRIPTION_CANCELED'
    | 'SUBSCRIPTION_EXPIRED'
    | 'NO_SUBSCRIPTION'
    | null;
  status: SubscriptionStatus | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  gracePeriodDays: number;
  inGracePeriod: boolean;
  daysRemaining: number;
  plan: {
    code: string;
    name: string;
    priceMonthlyMxn: number;
    maxBlowers: number;
    maxTanks: number;
    maxUsers: number;
    historyDays: number;
    pushNotificationsEnabled: boolean;
    realtimeAlertsEnabled: boolean;
  } | null;
}

interface CacheEntry {
  entitlements: TenantEntitlements;
  expiresAt: number;
}

const ENTITLEMENTS_CACHE_TTL_MS = 30 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly connectionRegistry: DeviceConnectionRegistry,
  ) {}

  invalidateCache(tenantId?: string) {
    if (tenantId) {
      this.cache.delete(tenantId);
    } else {
      this.cache.clear();
    }
  }

  async getTenantEntitlements(
    tenantId: string,
    skipCache = false,
  ): Promise<TenantEntitlements> {
    if (!skipCache) {
      const cached = this.cache.get(tenantId);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.entitlements;
      }
    }

    const tenant = await TenantContext.runWithoutTenant(() =>
      this.prisma.tenant.findUnique({
        where: { id: tenantId },
        include: {
          subscription: {
            include: { plan: true },
          },
        },
      }),
    );

    if (!tenant) {
      return {
        tenantId,
        tenantName: null,
        tenantActive: false,
        hasSubscription: false,
        isAllowed: false,
        blockReason: 'TENANT_INACTIVE',
        status: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        gracePeriodDays: 0,
        inGracePeriod: false,
        daysRemaining: 0,
        plan: null,
      };
    }

    const sub = tenant.subscription;
    const now = Date.now();

    let isAllowed = true;
    let blockReason: TenantEntitlements['blockReason'] = null;
    let inGracePeriod = false;
    let daysRemaining = 0;

    if (!tenant.isActive) {
      isAllowed = false;
      blockReason = 'TENANT_INACTIVE';
    } else if (!sub) {
      isAllowed = false;
      blockReason = 'NO_SUBSCRIPTION';
    } else {
      const endMs = sub.currentPeriodEnd.getTime();
      const graceEndMs = endMs + sub.gracePeriodDays * DAY_MS;
      daysRemaining = Math.max(0, Math.ceil((endMs - now) / DAY_MS));

      if (sub.status === SubscriptionStatus.suspended) {
        isAllowed = false;
        blockReason = 'SUBSCRIPTION_SUSPENDED';
      } else if (sub.status === SubscriptionStatus.canceled) {
        isAllowed = false;
        blockReason = 'SUBSCRIPTION_CANCELED';
      } else if (now > graceEndMs) {
        isAllowed = false;
        blockReason = 'SUBSCRIPTION_EXPIRED';
      } else if (now > endMs) {
        inGracePeriod = true;
      }
    }

    const entitlements: TenantEntitlements = {
      tenantId,
      tenantName: tenant.name,
      tenantActive: tenant.isActive,
      hasSubscription: Boolean(sub),
      isAllowed,
      blockReason,
      status: sub?.status ?? null,
      currentPeriodStart: sub?.currentPeriodStart ?? null,
      currentPeriodEnd: sub?.currentPeriodEnd ?? null,
      gracePeriodDays: sub?.gracePeriodDays ?? 0,
      inGracePeriod,
      daysRemaining,
      plan: sub?.plan
        ? {
            code: sub.plan.code,
            name: sub.plan.name,
            priceMonthlyMxn: sub.plan.priceMonthlyMxn,
            maxBlowers: sub.plan.maxBlowers,
            maxTanks: sub.plan.maxTanks,
            maxUsers: sub.plan.maxUsers,
            historyDays: sub.plan.historyDays,
            pushNotificationsEnabled: sub.plan.pushNotificationsEnabled,
            realtimeAlertsEnabled: sub.plan.realtimeAlertsEnabled,
          }
        : null,
    };

    this.cache.set(tenantId, {
      entitlements,
      expiresAt: now + ENTITLEMENTS_CACHE_TTL_MS,
    });

    return entitlements;
  }

  async isTenantActive(tenantId: string): Promise<boolean> {
    const entitlements = await this.getTenantEntitlements(tenantId);
    return entitlements.isAllowed;
  }

  async assertTenantActive(tenantId: string): Promise<TenantEntitlements> {
    const entitlements = await this.getTenantEntitlements(tenantId);
    if (!entitlements.isAllowed) {
      const messages: Record<string, string> = {
        TENANT_INACTIVE:
          'Tu cuenta de granja está suspendida. Contacta a soporte para reactivarla.',
        SUBSCRIPTION_SUSPENDED:
          'Tu suscripción está suspendida por falta de pago.',
        SUBSCRIPTION_CANCELED: 'Tu suscripción fue cancelada.',
        SUBSCRIPTION_EXPIRED:
          'Tu suscripción ha vencido. Renueva tu plan para continuar.',
        NO_SUBSCRIPTION:
          'No cuentas con una suscripción activa. Selecciona un plan para continuar.',
      };

      throw new HttpException(
        {
          statusCode: HttpStatus.PAYMENT_REQUIRED,
          code: entitlements.blockReason ?? 'SUBSCRIPTION_REQUIRED',
          message:
            messages[entitlements.blockReason ?? ''] ??
            'Suscripción inactiva o vencida.',
        },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }

    return entitlements;
  }

  async assertCanAddBlower(tenantId: string): Promise<void> {
    const entitlements = await this.assertTenantActive(tenantId);
    const maxBlowers = entitlements.plan?.maxBlowers ?? 1;
    if (maxBlowers < 0) return;

    const currentCount = await TenantContext.runWithoutTenant(() =>
      this.prisma.blowerConfig.count({ where: { tenantId } }),
    );

    if (currentCount >= maxBlowers) {
      throw new ForbiddenException(
        `Alcanzaste el límite de ${maxBlowers} soplador(es) de tu plan ${entitlements.plan?.name ?? ''}. Actualiza tu plan para agregar más.`,
      );
    }
  }

  async assertCanAddTank(tenantId: string): Promise<void> {
    const entitlements = await this.assertTenantActive(tenantId);
    const maxTanks = entitlements.plan?.maxTanks ?? 5;
    if (maxTanks < 0) return;

    const currentCount = await TenantContext.runWithoutTenant(() =>
      this.prisma.tank.count({ where: { tenantId, deletedAt: null } }),
    );

    if (currentCount >= maxTanks) {
      throw new ForbiddenException(
        `Alcanzaste el límite de ${maxTanks} tanque(s) de tu plan ${entitlements.plan?.name ?? ''}. Actualiza tu plan para agregar más.`,
      );
    }
  }

  async assertCanAddUser(tenantId: string): Promise<void> {
    const entitlements = await this.assertTenantActive(tenantId);
    const maxUsers = entitlements.plan?.maxUsers ?? 2;
    if (maxUsers < 0) return;

    const currentCount = await TenantContext.runWithoutTenant(() =>
      this.prisma.user.count({ where: { tenantId } }),
    );

    if (currentCount >= maxUsers) {
      throw new ForbiddenException(
        `Alcanzaste el límite de ${maxUsers} usuario(s) de tu plan ${entitlements.plan?.name ?? ''}. Actualiza tu plan para agregar más.`,
      );
    }
  }

  async isFeatureEnabled(
    tenantId: string,
    feature: 'pushNotificationsEnabled' | 'realtimeAlertsEnabled',
  ): Promise<boolean> {
    const entitlements = await this.getTenantEntitlements(tenantId);
    if (!entitlements.isAllowed || !entitlements.plan) {
      return false;
    }
    return Boolean(entitlements.plan[feature]);
  }

  async getHistoryCutoffDate(tenantId: string): Promise<Date | undefined> {
    const entitlements = await this.getTenantEntitlements(tenantId);
    const historyDays = entitlements.plan?.historyDays;
    if (!historyDays || historyDays < 0) return undefined;
    return new Date(Date.now() - historyDays * DAY_MS);
  }

  async getMySubscriptionSummary(tenantId: string) {
    const entitlements = await this.getTenantEntitlements(tenantId, true);

    const [blowersUsed, tanksUsed, usersUsed] = await TenantContext.runWithoutTenant(
      () =>
        Promise.all([
          this.prisma.blowerConfig.count({ where: { tenantId } }),
          this.prisma.tank.count({ where: { tenantId, deletedAt: null } }),
          this.prisma.user.count({ where: { tenantId } }),
        ]),
    );

    const {
      tenantId: _omitTenantId,
      tenantName: _omitTenantName,
      ...publicEntitlements
    } = entitlements;

    return {
      ...publicEntitlements,
      usage: {
        blowers: {
          used: blowersUsed,
          limit: entitlements.plan?.maxBlowers ?? 0,
        },
        tanks: {
          used: tanksUsed,
          limit: entitlements.plan?.maxTanks ?? 0,
        },
        users: {
          used: usersUsed,
          limit: entitlements.plan?.maxUsers ?? 0,
        },
      },
    };
  }

  async assignDefaultTrial(tenantId: string, days = 14) {
    return TenantContext.runWithoutTenant(async () => {
      const existing = await this.prisma.subscription.findUnique({
        where: { tenantId },
      });
      if (existing) return existing;

      let trialPlan = await this.prisma.plan.findUnique({
        where: { code: 'TRIAL' },
      });

      if (!trialPlan) {
        trialPlan = await this.prisma.plan.create({
          data: {
            code: 'TRIAL',
            name: 'Prueba',
            description: 'Plan de prueba gratuito por 14 días',
            priceMonthlyMxn: 0,
            maxBlowers: 1,
            maxTanks: 5,
            maxUsers: 2,
            historyDays: 7,
            pushNotificationsEnabled: true,
            realtimeAlertsEnabled: true,
          },
        });
      }

      const now = new Date();
      const end = new Date(now.getTime() + days * DAY_MS);
      const sub = await this.prisma.subscription.create({
        data: {
          tenantId,
          planId: trialPlan.id,
          status: SubscriptionStatus.trialing,
          currentPeriodStart: now,
          currentPeriodEnd: end,
          externalProvider: 'manual',
          notes: 'Prueba gratuita inicial',
        },
      });
      this.invalidateCache(tenantId);
      return sub;
    });
  }

  // --- Superadmin methods ---

  async listPlans() {
    return TenantContext.runWithoutTenant(() =>
      this.prisma.plan.findMany({
        orderBy: { priceMonthlyMxn: 'asc' },
      }),
    );
  }

  async createPlan(dto: CreatePlanDto) {
    const code = dto.code.trim().toUpperCase();
    return TenantContext.runWithoutTenant(async () => {
      const exists = await this.prisma.plan.findUnique({ where: { code } });
      if (exists) {
        throw new BadRequestException(`El plan ${code} ya existe`);
      }
      return this.prisma.plan.create({
        data: {
          ...dto,
          code,
        },
      });
    });
  }

  async updatePlan(code: string, dto: UpdatePlanDto) {
    const normalized = code.trim().toUpperCase();
    return TenantContext.runWithoutTenant(async () => {
      const plan = await this.prisma.plan.findUnique({
        where: { code: normalized },
      });
      if (!plan) {
        throw new NotFoundException(`Plan ${normalized} no encontrado`);
      }
      const updated = await this.prisma.plan.update({
        where: { id: plan.id },
        data: dto,
      });
      this.invalidateCache();
      return updated;
    });
  }

  async listTenantsWithSubscriptions() {
    return TenantContext.runWithoutTenant(() =>
      this.prisma.tenant.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
          subscription: { include: { plan: true } },
          _count: {
            select: {
              users: true,
              blowerConfigs: true,
              tanks: { where: { deletedAt: null } },
            },
          },
        },
      }),
    );
  }

  async updateTenantSubscription(
    tenantId: string,
    dto: UpdateTenantSubscriptionDto,
  ) {
    return TenantContext.runWithoutTenant(async () => {
      const tenant = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        include: { subscription: true },
      });
      if (!tenant) {
        throw new NotFoundException(`Tenant ${tenantId} no encontrado`);
      }

      let planId = tenant.subscription?.planId;
      if (dto.planCode) {
        const plan = await this.prisma.plan.findUnique({
          where: { code: dto.planCode.trim().toUpperCase() },
        });
        if (!plan) {
          throw new NotFoundException(`Plan ${dto.planCode} no encontrado`);
        }
        planId = plan.id;
      }

      if (!planId) {
        throw new BadRequestException(
          'Debe especificar planCode para crear una suscripción',
        );
      }

      const now = new Date();
      let currentPeriodEnd = tenant.subscription?.currentPeriodEnd;
      if (dto.currentPeriodEnd) {
        currentPeriodEnd = new Date(dto.currentPeriodEnd);
      } else if (dto.extendDays) {
        const base =
          currentPeriodEnd && currentPeriodEnd.getTime() > now.getTime()
            ? currentPeriodEnd
            : now;
        currentPeriodEnd = new Date(base.getTime() + dto.extendDays * DAY_MS);
      } else if (!currentPeriodEnd) {
        currentPeriodEnd = new Date(now.getTime() + 30 * DAY_MS);
      }

      const status =
        dto.status ?? tenant.subscription?.status ?? SubscriptionStatus.active;

      const subscription = await this.prisma.subscription.upsert({
        where: { tenantId },
        create: {
          tenantId,
          planId,
          status,
          currentPeriodStart: now,
          currentPeriodEnd,
          gracePeriodDays: dto.gracePeriodDays ?? 3,
          externalProvider: dto.externalProvider ?? 'manual',
          externalCustomerId: dto.externalCustomerId,
          externalSubscriptionId: dto.externalSubscriptionId,
          notes: dto.notes,
        },
        update: {
          planId,
          status,
          currentPeriodEnd,
          ...(dto.gracePeriodDays !== undefined
            ? { gracePeriodDays: dto.gracePeriodDays }
            : {}),
          ...(dto.externalProvider !== undefined
            ? { externalProvider: dto.externalProvider }
            : {}),
          ...(dto.externalCustomerId !== undefined
            ? { externalCustomerId: dto.externalCustomerId }
            : {}),
          ...(dto.externalSubscriptionId !== undefined
            ? { externalSubscriptionId: dto.externalSubscriptionId }
            : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        },
        include: { plan: true },
      });

      this.invalidateCache(tenantId);

      if (
        status === SubscriptionStatus.suspended ||
        status === SubscriptionStatus.canceled
      ) {
        this.connectionRegistry.closeByTenantId(
          tenantId,
          'subscription_suspended',
        );
      }

      this.logger.log(
        `Suscripción actualizada para tenant=${tenantId} plan=${subscription.plan.code} status=${subscription.status}`,
      );

      return subscription;
    });
  }

  async setTenantActive(tenantId: string, isActive: boolean) {
    return TenantContext.runWithoutTenant(async () => {
      const tenant = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
      });
      if (!tenant) {
        throw new NotFoundException(`Tenant ${tenantId} no encontrado`);
      }

      const updated = await this.prisma.tenant.update({
        where: { id: tenantId },
        data: { isActive },
      });

      this.invalidateCache(tenantId);

      if (!isActive) {
        this.connectionRegistry.closeByTenantId(tenantId, 'tenant_suspended');
      }

      this.logger.log(`Tenant ${tenantId} isActive=${isActive}`);
      return updated;
    });
  }
}
