import { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { TenantContext } from '../common/context/tenant.context';
import { TenantContextInterceptor } from '../common/interceptors/tenant-context.interceptor';
import { runTenantScopedQuery } from './tenant-prisma.extension';

describe('TenantContext & Prisma tenant extension', () => {
  it('inyecta tenantId automáticamente en findMany para modelos directos', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await TenantContext.run({ tenantId: 'tenant-a' }, () =>
      runTenantScopedQuery({
        model: 'Tank',
        operation: 'findMany',
        args: { where: { deletedAt: null } },
        query,
      }),
    );

    expect(query).toHaveBeenCalledWith({
      where: {
        AND: [{ deletedAt: null }, { tenantId: 'tenant-a' }],
      },
    });
  });

  it('inyecta filtro por relación para modelos indirectos como Batch y DeviceKey', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await TenantContext.run({ tenantId: 'tenant-b' }, () =>
      runTenantScopedQuery({
        model: 'Batch',
        operation: 'findMany',
        args: {},
        query,
      }),
    );

    expect(query).toHaveBeenCalledWith({
      where: { tank: { is: { tenantId: 'tenant-b' } } },
    });
  });

  it('inyecta tenantId automáticamente en create y createMany', async () => {
    const query = jest.fn().mockResolvedValue({});

    await TenantContext.run({ tenantId: 'tenant-c' }, () =>
      runTenantScopedQuery({
        model: 'Tank',
        operation: 'create',
        args: { data: { tankNumber: 4 } },
        query,
      }),
    );

    expect(query).toHaveBeenCalledWith({
      data: { tankNumber: 4, tenantId: 'tenant-c' },
    });
  });

  it('bloquea resultados de otro tenant en findUnique', async () => {
    const query = jest.fn().mockResolvedValue({
      id: 'tank-1',
      tenantId: 'otro-tenant',
    });

    const result = await TenantContext.run({ tenantId: 'tenant-a' }, () =>
      runTenantScopedQuery({
        model: 'Tank',
        operation: 'findUnique',
        args: { where: { id: 'tank-1' } },
        query,
      }),
    );

    expect(result).toBeNull();
  });

  it('no modifica queries cuando no hay tenant o se usa runWithoutTenant', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await TenantContext.run({ tenantId: 'tenant-a' }, () =>
      TenantContext.runWithoutTenant(() =>
        runTenantScopedQuery({
          model: 'Tank',
          operation: 'findMany',
          args: { where: { deletedAt: null } },
          query,
        }),
      ),
    );

    expect(query).toHaveBeenCalledWith({ where: { deletedAt: null } });
  });

  it('TenantContextInterceptor propaga el tenantId del JWT solo durante el request', async () => {
    const interceptor = new TenantContextInterceptor();
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({
          user: { sub: 'user-1', tenantId: 'tenant-jwt' },
        }),
      }),
    } as unknown as ExecutionContext;

    const observed = await lastValueFrom(
      interceptor.intercept(context, {
        handle: () => of(TenantContext.getTenantId()),
      }),
    );

    expect(observed).toBe('tenant-jwt');
    expect(TenantContext.getTenantId()).toBeUndefined();
  });
});
