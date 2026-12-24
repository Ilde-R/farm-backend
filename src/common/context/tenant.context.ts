import { AsyncLocalStorage } from 'async_hooks';

export interface TenantStore {
  tenantId?: string;
  userId?: string;
  bypass?: boolean;
}

class TenantContextManager {
  private readonly storage = new AsyncLocalStorage<TenantStore>();

  run<T>(store: TenantStore, fn: () => T): T {
    return this.storage.run(store, fn);
  }

  runWithoutTenant<T>(fn: () => T): T {
    const current = this.storage.getStore();
    return this.storage.run({ ...current, bypass: true }, fn);
  }

  getStore(): TenantStore | undefined {
    return this.storage.getStore();
  }

  getTenantId(): string | undefined {
    const store = this.storage.getStore();
    if (!store || store.bypass) return undefined;
    return store.tenantId;
  }

  getUserId(): string | undefined {
    return this.storage.getStore()?.userId;
  }
}

export const TenantContext = new TenantContextManager();
