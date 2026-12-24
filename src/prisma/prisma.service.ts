import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { createTenantPrismaExtension } from './tenant-prisma.extension';

const TENANT_PROXIED_DELEGATES = [
  'user',
  'blowerConfig',
  'pressureReading',
  'tank',
  'batch',
  'deviceKey',
  'pushToken',
  'tankMovement',
] as const;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);
  private pool: Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is not defined');
    }

    const pool = new Pool({
      connectionString,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      max: 20,
    });

    pool.on('error', (err) => {
      this.logger.warn(`Pool idle connection error: ${err.message}`);
    });

    const adapter = new PrismaPg(pool);
    super({ adapter });
    this.pool = pool;

    const extended = this.$extends(createTenantPrismaExtension());

    for (const delegate of TENANT_PROXIED_DELEGATES) {
      Object.defineProperty(this, delegate, {
        value: extended[delegate],
        configurable: true,
        writable: false,
      });
    }

    Object.defineProperty(this, '$transaction', {
      value: extended.$transaction.bind(extended),
      configurable: true,
      writable: false,
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
    await this.pool.end();
  }
}
