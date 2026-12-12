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

-- ---- Loja online: catálogo das lojas (Nuvemshop, Shopify, WooCommerce), IA e promoções ----
CREATE TABLE IF NOT EXISTS "store_connections" (
  "id" TEXT PRIMARY KEY,
  "accountId" TEXT NOT NULL REFERENCES "accounts"("id") ON DELETE CASCADE,
  "platform" TEXT NOT NULL,
  "label" TEXT,
  "source" TEXT NOT NULL DEFAULT 'manual',
  "credsEnc" TEXT,
  "status" TEXT NOT NULL DEFAULT 'active',
  "useForAi" BOOLEAN NOT NULL DEFAULT true,
  "lastSyncAt" TIMESTAMP(3),
  "lastProductCount" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "store_connections_accountId_platform_key" ON "store_connections"("accountId","platform");

CREATE TABLE IF NOT EXISTS "store_products" (
  "id" TEXT PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL REFERENCES "store_connections"("id") ON DELETE CASCADE,
  "externalId" TEXT NOT NULL,
  "variantId" TEXT,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "sku" TEXT,
  "priceCents" INTEGER NOT NULL DEFAULT 0,
  "promoCents" INTEGER,
  "stock" INTEGER,
  "url" TEXT,
  "imageUrl" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "store_products_connectionId_externalId_key" ON "store_products"("connectionId","externalId");
CREATE INDEX IF NOT EXISTS "store_products_accountId_idx" ON "store_products"("accountId");

CREATE TABLE IF NOT EXISTS "store_changes" (
  "id" TEXT PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL REFERENCES "store_connections"("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL,
  "productId" TEXT,
  "productName" TEXT NOT NULL,
  "before" TEXT,
  "after" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "error" TEXT,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "appliedAt" TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS "store_changes_accountId_status_idx" ON "store_changes"("accountId","status");
