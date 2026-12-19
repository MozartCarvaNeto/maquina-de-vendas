// IA incluída pela plataforma: usa a chave do administrador com limite mensal por conta.
// Rode com:  node tests/platformAi.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const DB = { settings: [], counters: {}, members: [{ email: 'admin@plataforma.com', status: 'ativo', accountId: 'PLAT' }] };
const prisma = {
  setting: { findMany: async ({ where }) => DB.settings.filter((s) => s.userId === where.userId && s.category === 'ai' && s.isActive) },
  member: { findFirst: async ({ where }) => DB.members.find((m) => where.email.in.includes(m.email) && m.status === 'ativo') || null },
  usageCounter: {
    findUnique: async ({ where }) => { const k = JSON.stringify(where.accountId_period_metric); return DB.counters[k] ? { value: DB.counters[k] } : null; },
    upsert: async ({ where, update, create }) => {
      const k = JSON.stringify(where.accountId_period_metric);
      DB.counters[k] = DB.counters[k] ? DB.counters[k] + update.value.increment : create.value;
      return { value: DB.counters[k] };
    },
    update: async ({ where, data }) => { const k = JSON.stringify(where.accountId_period_metric); DB.counters[k] = (DB.counters[k] || 0) + (data.value.decrement ? -data.value.decrement : 0); return { value: DB.counters[k] }; }
  }
};
let replies = [];
class FakeGemini { constructor(c) { this.c = c; } async generateReply() { const r = replies.shift(); if (r instanceof Error) throw r; return r || 'ok'; } }

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '../../config/db' || req === '../config/db') return prisma;
  if (req === '../../config/env') return { superAdminEmails: ['admin@plataforma.com'] };
  if (req === '../crypto/settingsCrypto') return { decrypt: (v) => v };
  if (req === './GeminiProvider') return FakeGemini;
  if (['./OpenAiProvider', './AnthropicProvider'].includes(req)) return class {};
  if (req === './compatProviders') return {};
  if (req === './voice/catalogService') return { assertSafeUrl() {} };
  return origLoad.call(this, req, ...rest);
};
const factory = require('../src/services/ai/aiProviderFactory');
const platform = require('../src/services/ai/platformAiService');

function reset() {
  DB.counters = {};
  DB.settings = [{ userId: 'PLAT', category: 'ai', provider: 'gemini', key: 'apiKey', value: 'k-plataforma', isActive: true }];
  replies = [];
  process.env.PLATFORM_AI_LIMIT_MONTH = '3';
  platform.resetCache();
}

test('cliente sem chave usa a IA da plataforma e o uso é contado', async () => {
  reset();
  const p = await factory.getActiveAiProvider('CLI');
  assert.ok(p && p.included);
  assert.equal(await p.generateReply('s', [], 'oi'), 'ok');
  const st = await platform.status('CLI');
  assert.deepEqual([st.available, st.used, st.limit, st.remaining], [true, 1, 3, 2]);
});

test('passou do limite: erro claro, sem consumir além do limite', async () => {
  reset();
  const p = await factory.getActiveAiProvider('CLI');
  for (let i = 0; i < 3; i++) await p.generateReply('s', [], 'oi');
  await assert.rejects(() => p.generateReply('s', [], 'oi'), (e) => e.code === 'PLATFORM_AI_LIMIT' && /Cadastre a sua chave/.test(e.message));
  assert.equal((await platform.status('CLI')).used, 3);
});

test('falha da IA devolve a reserva (cliente não paga por erro)', async () => {
  reset();
  const p = await factory.getActiveAiProvider('CLI');
  replies = [new Error('timeout')];
  await assert.rejects(() => p.generateReply('s', [], 'oi'), /timeout/);
  assert.equal((await platform.status('CLI')).used, 0);
});

test('quem tem chave própria usa a dela, sem limite nem contagem', async () => {
  reset();
  DB.settings.push({ userId: 'CLI', category: 'ai', provider: 'gemini', key: 'apiKey', value: 'k-cliente', isActive: true });
  const p = await factory.getActiveAiProvider('CLI');
  assert.ok(p && !p.included);
  assert.equal(p.c.apiKey, 'k-cliente');
  assert.equal((await platform.status('CLI')).used, 0);
});

test('sem chave da plataforma, desligado ou na própria conta da plataforma: nada é emprestado', async () => {
  reset();
  DB.settings = [];
  assert.equal(await factory.getActiveAiProvider('CLI'), null);
  assert.equal((await platform.status('CLI')).available, false);
  reset();
  process.env.PLATFORM_AI_LIMIT_MONTH = '0';
  assert.equal(await factory.getActiveAiProvider('CLI'), null);
  reset();
  DB.settings = [];   // a conta da plataforma sem chave própria não "empresta" para si mesma
  assert.equal(await factory.getActiveAiProvider('PLAT'), null);
});

test('limite padrão é 300 quando a variável não existe', () => {
  delete process.env.PLATFORM_AI_LIMIT_MONTH;
  assert.equal(platform.monthlyLimit(), 300);
  process.env.PLATFORM_AI_LIMIT_MONTH = 'abc';   // valor inválido = desligado (mais seguro que gastar sem limite)
  assert.equal(platform.monthlyLimit(), 0);
});
Module._load = origLoad;
