-- Pacotes de minutos e números vendidos pelo aplicativo. Rode no Supabase > SQL Editor (pode repetir sem problema).
-- (Alternativa: "bash deploy/atualizar-servidor.sh --banco".)

ALTER TABLE "pbx_dids" ADD COLUMN IF NOT EXISTS "reservedAccountId" TEXT;
ALTER TABLE "pbx_dids" ADD COLUMN IF NOT EXISTS "reservedUntil" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "telecom_packs" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "minutes" INTEGER,
    "direction" TEXT NOT NULL DEFAULT 'saida',
    "validDays" INTEGER NOT NULL DEFAULT 30,
    "priceCents" INTEGER NOT NULL,
    "monthlyCents" INTEGER NOT NULL DEFAULT 0,
    "didPrefix" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "telecom_packs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "telecom_purchases" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "packId" TEXT,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "direction" TEXT NOT NULL DEFAULT 'saida',
    "priceCents" INTEGER NOT NULL,
    "monthlyCents" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "method" TEXT NOT NULL DEFAULT 'asaas',
    "asaasPaymentId" TEXT,
    "invoiceUrl" TEXT,
    "didNumber" TEXT,
    "remainingSeconds" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    CONSTRAINT "telecom_purchases_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "telecom_purchases_asaasPaymentId_key" ON "telecom_purchases"("asaasPaymentId");
CREATE INDEX IF NOT EXISTS "telecom_purchases_accountId_status_expiresAt_idx" ON "telecom_purchases"("accountId", "status", "expiresAt");
