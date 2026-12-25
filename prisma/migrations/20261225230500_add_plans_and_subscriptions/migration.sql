-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('trialing', 'active', 'past_due', 'suspended', 'canceled');

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "priceMonthlyMxn" INTEGER NOT NULL DEFAULT 0,
    "maxBlowers" INTEGER NOT NULL DEFAULT 1,
    "maxTanks" INTEGER NOT NULL DEFAULT 5,
    "maxUsers" INTEGER NOT NULL DEFAULT 2,
    "historyDays" INTEGER NOT NULL DEFAULT 7,
    "pushNotificationsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "realtimeAlertsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'trialing',
    "currentPeriodStart" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "currentPeriodEnd" TIMESTAMPTZ(3) NOT NULL,
    "gracePeriodDays" INTEGER NOT NULL DEFAULT 3,
    "externalProvider" TEXT,
    "externalCustomerId" TEXT,
    "externalSubscriptionId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plans_code_key" ON "plans"("code");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_tenantId_key" ON "subscriptions"("tenantId");

-- CreateIndex
CREATE INDEX "subscriptions_status_idx" ON "subscriptions"("status");

-- CreateIndex
CREATE INDEX "subscriptions_currentPeriodEnd_idx" ON "subscriptions"("currentPeriodEnd");

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_planId_fkey" FOREIGN KEY ("planId") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seed default plans
INSERT INTO "plans" ("code", "name", "description", "priceMonthlyMxn", "maxBlowers", "maxTanks", "maxUsers", "historyDays", "pushNotificationsEnabled", "realtimeAlertsEnabled")
VALUES
  ('TRIAL', 'Prueba', 'Plan de prueba gratuito por 14 días', 0, 1, 5, 2, 7, true, true),
  ('BASIC', 'Básico', 'Hasta 2 sopladores, 10 tanques y 30 días de historial', 1490, 2, 10, 3, 30, true, true),
  ('PRO', 'Pro', 'Hasta 6 sopladores, 50 tanques, 15 usuarios y 1 año de historial', 2990, 6, 50, 15, 365, true, true)
ON CONFLICT ("code") DO NOTHING;

-- Assign active PRO subscription (1 year) to existing tenants so production is never interrupted
INSERT INTO "subscriptions" ("tenantId", "planId", "status", "currentPeriodStart", "currentPeriodEnd", "externalProvider", "notes")
SELECT t."id", p."id", 'active'::"SubscriptionStatus", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '365 days', 'manual', 'Migración inicial automática'
FROM "tenants" t
CROSS JOIN "plans" p
WHERE p."code" = 'PRO'
  AND NOT EXISTS (SELECT 1 FROM "subscriptions" s WHERE s."tenantId" = t."id");
