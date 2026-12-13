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

-- ---- Suporte (/suporte) e Cofre de integrações (Administração > Integrações e arquivos) ----
CREATE TABLE IF NOT EXISTS "support_tickets" (
  "id" TEXT PRIMARY KEY,
  "number" SERIAL NOT NULL,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "pageUrl" TEXT,
  "storeRef" TEXT,
  "status" TEXT NOT NULL DEFAULT 'open',
  "emailSent" BOOLEAN NOT NULL DEFAULT false,
  "emailError" TEXT,
  "adminNote" TEXT,
  "ip" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "support_tickets_number_key" ON "support_tickets"("number");
CREATE INDEX IF NOT EXISTS "support_tickets_status_createdAt_idx" ON "support_tickets"("status","createdAt");
CREATE INDEX IF NOT EXISTS "support_tickets_email_idx" ON "support_tickets"("email");

CREATE TABLE IF NOT EXISTS "support_replies" (
  "id" TEXT PRIMARY KEY,
  "ticketId" TEXT NOT NULL REFERENCES "support_tickets"("id") ON DELETE CASCADE,
  "body" TEXT NOT NULL,
  "sentOk" BOOLEAN NOT NULL DEFAULT false,
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "support_replies_ticketId_idx" ON "support_replies"("ticketId");

CREATE TABLE IF NOT EXISTS "platform_credentials" (
  "id" TEXT PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "valueEnc" TEXT,
  "publicPath" TEXT,
  "mime" TEXT,
  "notes" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "platform_credentials_key_key" ON "platform_credentials"("key");
