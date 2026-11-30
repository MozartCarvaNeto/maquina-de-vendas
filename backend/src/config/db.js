// backend/src/config/db.js
const { PrismaClient } = require('@prisma/client');

const base = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error']
});

// Quedas curtas de rede entre o servidor e o banco (Supabase) davam "Can't reach database server" (P1001) e derrubavam
// disparos, watchdogs e telas. Aqui repetimos a consulta algumas vezes antes de desistir.
//  - P1001: a consulta nem chegou ao banco → seguro repetir (leitura ou escrita).
//  - P1002/P1008/P1017: timeout/conexão fechada → só repetimos LEITURAS (uma escrita pode já ter sido gravada).
const ALWAYS_RETRY = new Set(['P1001']);
const READ_RETRY = new Set(['P1002', 'P1008', 'P1017']);
const READ_OPS = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
const WAITS_MS = [400, 1500, 4000];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const prisma = base.$extends({
  query: {
    $allOperations: async ({ operation, args, query }) => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await query(args);
        } catch (error) {
          const code = error && error.code;
          const retryable = ALWAYS_RETRY.has(code) || (READ_RETRY.has(code) && READ_OPS.has(operation));
          if (!retryable || attempt >= WAITS_MS.length) throw error;
          await sleep(WAITS_MS[attempt]);
        }
      }
    }
  }
});

module.exports = prisma;
