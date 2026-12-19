// IA incluída pela plataforma: usa a chave do administrador com limite mensal por conta.
// Rode com:  node tests/platformAi.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const DB = { packs: [], mails: [], settings: [], counters: {}, members: [{ email: 'admin@plataforma.com', status: 'ativo', accountId: 'PLAT' }] };
const prisma = {
  setting: { findMany: async ({ where }) => DB.settings.filter((s) => s.userId === where.userId && s.category === 'ai' && s.isActive) },
  member: { findFirst: async ({ where }) => where.role === 'owner'
    ? { email: 'dono@cliente.com', name: 'Dono' }
    : DB.members.find((m) => where.email.in.includes(m.email) && m.status === 'ativo') || null },
  usageCounter: {
    findUnique: async ({ where }) => { const k = JSON.stringify(where.accountId_period_metric); return DB.counters[k] ? { value: DB.counters[k] } : null; },
    create: async ({ data }) => { DB.counters[JSON.stringify({ accountId: data.accountId, period: data.period, metric: data.metric })] = data.value; return data; },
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
  if (req === '../telecomStoreService') return {
    iaRepliesLeft: async () => DB.packs.reduce((a, p) => a + p.left, 0),
    consumeIaReply: async () => { const p = DB.packs.find((x) => x.left > 0); if (!p) return null; p.left -= 1; return p.id; },
    refundIaReply: async (id) => { DB.packs.find((x) => x.id === id).left += 1; }
  };
  if (req === '../email/systemMailer') return { sendSystemEmailDetailed: async (m) => { DB.mails.push(m); return {}; }, buildActionEmail: (o) => o.intro };
  if (['./OpenAiProvider', './AnthropicProvider'].includes(req)) return class {};
  if (req === './compatProviders') return {};
  if (req === './voice/catalogService') return { assertSafeUrl() {} };
  return origLoad.call(this, req, ...rest);
};
const factory = require('../src/services/ai/aiProviderFactory');
const platform = require('../src/services/ai/platformAiService');

function reset() {
  DB.counters = {};
  DB.packs = [];
  DB.mails = [];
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
  await assert.rejects(() => p.generateReply('s', [], 'oi'), (e) => e.code === 'PLATFORM_AI_LIMIT' && /cadastre a sua chave/.test(e.message));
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
const settle = () => new Promise((r) => setTimeout(r, 20));

test('passou da franquia mensal: usa o pacote comprado; falha devolve ao pacote', async () => {
  reset();
  DB.packs = [{ id: 'P1', left: 2 }];
  const p = await factory.getActiveAiProvider('CLI');
  for (let i = 0; i < 3; i++) await p.generateReply('s', [], 'oi');   // 3 da franquia
  await p.generateReply('s', [], 'oi');                                // 1 do pacote
  assert.equal(DB.packs[0].left, 1);
  replies = [new Error('falhou')];
  await assert.rejects(() => p.generateReply('s', [], 'oi'), /falhou/);
  assert.equal(DB.packs[0].left, 1, 'a resposta que falhou volta para o pacote');
  await p.generateReply('s', [], 'oi');
  await assert.rejects(() => p.generateReply('s', [], 'oi'), (e) => e.code === 'PLATFORM_AI_LIMIT');
  const st = await platform.status('CLI');
  assert.equal(st.packReplies, 0);
  assert.equal(st.remaining, 0);
});

test('aviso por e-mail uma única vez em 80% e em 100%', async () => {
  reset();
  process.env.PLATFORM_AI_LIMIT_MONTH = '10';
  const p = await factory.getActiveAiProvider('CLI');
  for (let i = 0; i < 10; i++) await p.generateReply('s', [], 'oi');
  await settle();
  assert.equal(DB.mails.length, 1);                // 80% (8ª resposta)
  assert.match(DB.mails[0].subject, /80%/);
  await assert.rejects(() => p.generateReply('s', [], 'oi'));
  await assert.rejects(() => p.generateReply('s', [], 'oi'));
  await settle();
  assert.equal(DB.mails.length, 2);                // 100%, só uma vez
  assert.match(DB.mails[1].subject, /chegou ao limite/);
  assert.equal(DB.mails[1].to, 'dono@cliente.com');
});
test.after(() => { Module._load = origLoad; });
