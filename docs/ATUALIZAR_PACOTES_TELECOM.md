# Atualização: loja de pacotes de minutos e números

**O que muda**: nova aba **🛒 Pacotes e números** em Gateway de telecom. O cliente compra minutos e números sozinho (saldo ou Asaas); o administrador cadastra os pacotes. Minutos de pacote são gastos antes do saldo em reais.

**Arquivos novos**: `backend/src/services/telecomStoreService.js`, `frontend/src/components/gateway/LojaTelecom.jsx`, `docs/atualizar_banco_pacotes_telecom.sql`, `backend/tests/telecomStore.test.js`.
**Alterados**: `schema.prisma` (2 tabelas + 2 colunas), `gatewayController.js`, `gateway.routes.js`, `walletService.js`, `didService.js`, `billingService.js` (webhook), `GatewayTelecom.jsx`, `SaldoExtras.jsx`.

**Instalar**: copie por cima, depois no servidor `bash deploy/atualizar-servidor.sh --banco` (ou rode o SQL no Supabase e o script sem `--banco`). Teste: `node backend/tests/telecomStore.test.js`.
**Guia completo de uso e de operação**: `docs/GUIA_COMERCIALIZAR_TELEFONIA_E_COBRANCA.md`.
