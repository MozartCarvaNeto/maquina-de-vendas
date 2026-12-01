// Fixar o público de um disparo com várias listas, ordem intercalada/aleatória e "quem não recebeu primeiro".
// Rode com:  node --test tests/broadcastSnapshotOrder.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const D = (s) => new Date(`2026-${s}T12:00:00Z`);
const leads = {
  // lista A: a1..a4 | lista B: b1..b2 (b2 repete o telefone do a2)
  a1: { id: 'a1', phone: '+5511900000001', email: 'a1@x.com' },
  a2: { id: 'a2', phone: '+5511900000002', email: 'a2@x.com' },
  a3: { id: 'a3', phone: '+5511900000003', email: 'a3@x.com' },
  a4: { id: 'a4', phone: '+5511900000004', email: 'a4@x.com' },
  b1: { id: 'b1', phone: '+5511900000011', email: 'b1@x.com' },
  b2: { id: 'b2', phone: '+5511900000002', email: 'b2@x.com' }
};
const members = { listA: ['a1', 'a2', 'a3', 'a4'], listB: ['b1', 'b2'] };

const state = { created: [], update: null, history: [] };
const prisma = {
  leadList: {
    findFirst: async ({ where }) => (members[where.id] ? { id: where.id, type: 'static', filterRules: null } : null),
    findMany: async ({ where }) => where.id.in.filter((i) => members[i]).map((id) => ({ id, type: 'static', filterRules: null }))
  },
  lead: {
    findMany: async ({ where }) => {
      const wanted = JSON.stringify(where);
      const listId = Object.keys(members).find((k) => wanted.includes(`"${k}"`));
      return members[listId].map((id) => leads[id]);
    }
  },
  broadcastRecipient: {
    deleteMany: async () => {},
    createMany: async ({ data }) => { state.created.push(...data); },
    groupBy: async () => state.history
  },
  broadcastCampaign: { update: async ({ data }) => { state.update = data; } }
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '../config/db') return prisma;
  if (req === './leadListService') return { buildListLeadWhere: (u, list) => ({ listMemberships: { some: { listId: list.id } } }) };
  if (req === '../config/env') return {};
  if (req.startsWith('./') && !req.includes('broadcastOrder')) return new Proxy(function () {}, { get: () => () => ({}) });
  return origLoad.call(this, req, ...rest);
};
const svc = require('../src/services/broadcastService');
Module._load = origLoad;

const run = async (filter) => {
  state.created = [];
  const b = { id: 'c1', name: 'T', userId: 'u1', channel: 'whatsapp', scheduleType: 'now', audienceFilter: filter };
  await svc.__ensureAudienceSnapshot(b);
  return state.created.sort((x, y) => x.position - y.position).map((r) => r.leadId);
};

test('sequencial com 2 listas: lista por lista e telefone repetido entra uma vez só', async () => {
  assert.deepEqual(await run({ listIds: ['listA', 'listB'], order: { mode: 'sequencial' } }), ['a1', 'a2', 'a3', 'a4', 'b1']);
});

test('intercalar listas: alterna A e B', async () => {
  assert.deepEqual(await run({ listIds: ['listA', 'listB'], order: { mode: 'intercalar' } }), ['a1', 'b1', 'a2', 'a3', 'a4']);
});

test('aleatório: mesmos contatos, posições 0..n-1 sem buracos', async () => {
  const out = await run({ listIds: ['listA', 'listB'], order: { mode: 'aleatorio' } });
  assert.deepEqual([...out].sort(), ['a1', 'a2', 'a3', 'a4', 'b1']);
  assert.deepEqual(state.created.map((r) => r.position).sort((a, b) => a - b), [0, 1, 2, 3, 4]);
});

test('priorizar quem não recebeu: já recebidos vão para o fim, o mais antigo primeiro', async () => {
  state.history = [{ leadId: 'a1', _max: { sentAt: D('11-20') } }, { leadId: 'a3', _max: { sentAt: D('11-01') } }];
  const out = await run({ listIds: ['listA', 'listB'], order: { mode: 'sequencial', deprioritizeReceived: true } });
  assert.deepEqual(out, ['a2', 'a4', 'b1', 'a3', 'a1']);
  assert.equal(state.update.audienceFilter.snapshotAlreadyReceived, 2);
  state.history = [];
});

test('disparo sem ordem definida (antigo) continua sequencial', async () => {
  assert.deepEqual(await run({ listIds: ['listA'] }), ['a1', 'a2', 'a3', 'a4']);
});
