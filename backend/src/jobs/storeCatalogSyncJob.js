// backend/src/jobs/storeCatalogSyncJob.js — mantém o catálogo das lojas atualizado (a cada 3 horas).
const cron = require('node-cron');
const { getBlockedAccountIds } = require('../services/accessService');
const store = require('../services/storeCatalog/storeCatalogService');

let running = false;
function startStoreCatalogSyncJob() {
  cron.schedule('17 */3 * * *', async () => {
    if (running) return;
    running = true;
    try {
      const skip = await getBlockedAccountIds().catch(() => []);
      await store.syncStale({ skipAccountIds: skip });
    } catch (e) { console.warn('Sincronização de catálogos:', e.message); }
    finally { running = false; }
  });
}
module.exports = { startStoreCatalogSyncJob };
