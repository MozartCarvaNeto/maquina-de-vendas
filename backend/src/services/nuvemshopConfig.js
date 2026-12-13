// backend/src/services/nuvemshopConfig.js — dados do app TurboNotas: .env primeiro, depois o cofre (Administração > Integrações e arquivos).
const env = require('../config/env');
const vault = require('./platformCredentialsService');

module.exports = {
  appId: () => vault.envOrVault(env.nuvemshop.appId, 'NUVEMSHOP_APP_ID'),
  clientSecret: () => vault.envOrVault(env.nuvemshop.clientSecret, 'NUVEMSHOP_CLIENT_SECRET'),
  userAgent: () => vault.get('NUVEMSHOP_USER_AGENT') && !process.env.NUVEMSHOP_USER_AGENT ? vault.get('NUVEMSHOP_USER_AGENT') : env.nuvemshop.userAgent
};
