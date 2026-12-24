import { Prisma } from '@prisma/client';
import { TenantContext } from '../common/context/tenant.context';

export const DIRECT_TENANT_MODELS = new Set([
  'User',
  'BlowerConfig',
  'PressureReading',
  'Tank',
]);

export const RELATION_TENANT_FILTERS: Record<
  string,
  (tenantId: string) => Record<string, unknown>
> = {
  Batch: (tenantId) => ({ tank: { is: { tenantId } } }),
  DeviceKey: (tenantId) => ({ blowerConfig: { is: { tenantId } } }),
  PushToken: (tenantId) => ({ user: { is: { tenantId } } }),
  TankMovement: (tenantId) => ({ sourceTank: { is: { tenantId } } }),
};

const WHERE_SCOPED_OPERATIONS = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'deleteMany',
]);

function getTenantFilter(
  model: string,
  tenantId: string,
): Record<string, unknown> | undefined {
  if (DIRECT_TENANT_MODELS.has(model)) {
    return { tenantId };
  }
  const relationBuilder = RELATION_TENANT_FILTERS[model];
  return relationBuilder ? relationBuilder(tenantId) : undefined;
}

function attachTenantToCreateRow(
  row: Record<string, unknown>,
  tenantId: string,
): Record<string, unknown> {
  if ('tenantId' in row || 'tenant' in row) {
    return row;
  }
  return { ...row, tenantId };
}

export async function runTenantScopedQuery({
  model,
  operation,
  args,
  query,
}: {
  model?: string;
  operation: string;
  args: Record<string, unknown>;
  query: (args: Record<string, unknown>) => Promise<unknown>;
}) {
  const tenantId = TenantContext.getTenantId();
  if (!tenantId || !model) {
    return query(args);
  }

  const tenantFilter = getTenantFilter(model, tenantId);
  if (!tenantFilter) {
    return query(args);
  }

  const nextArgs: Record<string, unknown> = { ...(args ?? {}) };

  if (WHERE_SCOPED_OPERATIONS.has(operation)) {
    nextArgs.where = nextArgs.where
      ? { AND: [nextArgs.where, tenantFilter] }
      : tenantFilter;
    return query(nextArgs);
  }

  if (
    DIRECT_TENANT_MODELS.has(model) &&
    (operation === 'create' ||
      operation === 'createMany' ||
      operation === 'createManyAndReturn')
  ) {
    const data = nextArgs.data;
    if (Array.isArray(data)) {
      nextArgs.data = data.map((row) =>
        row && typeof row === 'object'
          ? attachTenantToCreateRow(row as Record<string, unknown>, tenantId)
          : row,
      );
    } else if (data && typeof data === 'object') {
      nextArgs.data = attachTenantToCreateRow(
        data as Record<string, unknown>,
        tenantId,
      );
    }
    return query(nextArgs);
  }

  if (
    DIRECT_TENANT_MODELS.has(model) &&
    (operation === 'findUnique' || operation === 'findUniqueOrThrow')
  ) {
    const result = await query(nextArgs);
    if (
      result &&
      typeof result === 'object' &&
      'tenantId' in result &&
      (result as { tenantId?: string | null }).tenantId !== tenantId
    ) {
      if (operation === 'findUniqueOrThrow') {
        throw new Error(`Record in ${model} does not belong to current tenant`);
      }
      return null;
    }
    return result;
  }

  return query(nextArgs);
}

export function createTenantPrismaExtension() {
  return Prisma.defineExtension({
    name: 'tenant-isolation',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          return runTenantScopedQuery({
            model,
            operation,
            args: (args ?? {}) as Record<string, unknown>,
            query: query as (args: Record<string, unknown>) => Promise<unknown>,
          });
        },
      },
    },
  });
}
