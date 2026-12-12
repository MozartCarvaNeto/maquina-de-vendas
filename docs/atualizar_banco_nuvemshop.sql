-- App TurboNotas (Nuvemshop): tabelas novas. Seguro rodar mais de uma vez.
CREATE TABLE IF NOT EXISTS "nuvemshop_stores" (
  "id" TEXT PRIMARY KEY,
  "storeId" TEXT NOT NULL,
  "accountId" TEXT,
  "tokenEnc" TEXT,
  "scope" TEXT,
  "storeName" TEXT,
  "storeEmail" TEXT,
  "storeUrl" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "linkedAt" TIMESTAMP(3),
  "uninstalledAt" TIMESTAMP(3),
  "lastOrderAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX IF NOT EXISTS "nuvemshop_stores_storeId_key" ON "nuvemshop_stores"("storeId");
CREATE UNIQUE INDEX IF NOT EXISTS "nuvemshop_stores_accountId_key" ON "nuvemshop_stores"("accountId");

CREATE TABLE IF NOT EXISTS "nuvemshop_lgpd_requests" (
  "id" TEXT PRIMARY KEY,
  "storeId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "handledAt" TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS "nuvemshop_lgpd_requests_storeId_idx" ON "nuvemshop_lgpd_requests"("storeId");
