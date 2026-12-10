// Loja de telefonia: pacotes de minutos e números (compra, webhook, consumo antes do saldo).
// Rode com:  node tests/telecomStore.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// ---- mini banco em memória (só o que o serviço usa) ----
let seq = 0;
const T = { telecomPack: [], telecomPurchase: [], pbxDid: [], wallet: [], walletTx: [], account: [], member: [] };
const match = (row, where = {}) => Object.entries(where).every(([k, v]) => {
  if (k === 'OR') return v.some((w) => match(row, w));
  const val = row[k];
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('gt' in v) return val > v.gt;
    if ('gte' in v) return val >= v.gte;
    if ('lt' in v) return val !== null && val !== undefined && val < v.lt;
    if ('in' in v) return v.in.includes(val);
    if ('startsWith' in v) return String(val).startsWith(v.startsWith);
    if ('not' in v) return val !== v.not;
    return false;
  }
  return val === v;
});
const apply = (row, data) => { for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === 'object' && 'decrement' in v ? row[k] - v.decrement : v && typeof v === 'object' && 'increment' in v ? (row[k] || 0) + v.increment : v; };
const table = (name, defaults = {}) => ({
  findUnique: async ({ where }) => T[name].find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null,
  findFirst: async ({ where, orderBy }) => T[name].filter((r) => match(r, where)).sort((a, b) => (a.number > b.number ? 1 : -1))[0] || null,
  findMany: async ({ where, orderBy, take } = {}) => {
    let rows = T[name].filter((r) => match(r, where));
    const ob = Array.isArray(orderBy) ? orderBy[0] : orderBy;
    if (ob) { const [k, d] = Object.entries(ob)[0]; rows = rows.slice().sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * (d === 'desc' ? -1 : 1)); }
    return take ? rows.slice(0, take) : rows;
  },
  create: async ({ data }) => { const r = { id: `id${++seq}`, createdAt: new Date(), ...defaults, ...data }; T[name].push(r); return r; },
  update: async ({ where, data }) => { const r = T[name].find((x) => Object.entries(where).every(([k, v]) => x[k] === v)); apply(r, data); return r; },
  updateMany: async ({ where, data }) => { const rows = T[name].filter((r) => match(r, where)); rows.forEach((r) => apply(r, data)); return { count: rows.length }; },
  upsert: async ({ where, update, create }) => {
    let r = T[name].find((x) => Object.entries(where).every(([k, v]) => x[k] === v));
    if (r) apply(r, update); else { r = { id: `id${++seq}`, ...defaults, ...create }; T[name].push(r); }
    return r;
  },
  count: async ({ where } = {}) => T[name].filter((r) => match(r, where)).length
});
const prisma = {
  telecomPack: table('telecomPack', { isActive: true, monthlyCents: 0, validDays: 30, direction: 'saida' }),
  telecomPurchase: table('telecomPurchase', { status: 'pending', remainingSeconds: 0, monthlyCents: 0 }),
  pbxDid: table('pbxDid', { accountId: null, reservedUntil: null, reservedAccountId: null }),
  wallet: table('wallet', { enabled: false, balanceBrl: 0 }),
  walletTx: table('walletTx'),
  account: table('account'),
  member: table('member')
};
// o wallet usa userId como chave de busca
const assigned = [];
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '../config/db') return prisma;
  if (req === './billing/asaasClient') return { isEnabled: () => true, createCustomer: async () => ({ id: 'cus_1' }), createPayment: async (p) => ({ id: `pay_${p.externalReference}`, invoiceUrl: 'https://asaas/fatura' }) };
  if (req === './pbx/didService') return { assign: async (didId, accountId) => { const d = T.pbxDid.find((x) => x.id === didId); d.accountId = accountId; assigned.push(d.number); return d; } };
  if (req === './pbx/pbxService') return { applyConfig: async () => {} };
  if (req === './telecomLimitService') return { voiceSecondsLeft: async () => limitLeft, recordVoice: async (a, s) => { recorded.push(s); } };
  if (req === './platformBillingSettings') return { get: async () => ({ voiceCostOutPerMinBrl: 0.05, voiceCostInPerMinBrl: 0.02, voiceCostIncrementSec: 60 }) };
  return origLoad.call(this, req, ...rest);
};
let limitLeft = null;
const recorded = [];
const store = require('../src/services/telecomStoreService');
const wallet = require('../src/services/walletService');

const reset = () => {
  for (const k of Object.keys(T)) T[k].length = 0;
  assigned.length = 0; recorded.length = 0; limitLeft = null;
  T.account.push({ id: 'A1', name: 'Loja do Zé', billingCustomerId: 'cus_1' });
};

test('catálogo: valida pacote de minutos e de número', () => {
  const m = store.cleanPack({ kind: 'minutes', name: '500 min', minutes: 500, priceBrl: '59,90', validDays: 30 });
  assert.equal(m.priceCents, 5990); assert.equal(m.minutes, 500);
  assert.throws(() => store.cleanPack({ kind: 'minutes', name: 'x', minutes: 0, priceBrl: 10 }), /minutos/);
  assert.throws(() => store.cleanPack({ kind: 'minutes', name: 'x', minutes: 10, priceBrl: 1 }), /Preço/);
  const d = store.cleanPack({ kind: 'did', name: 'Número SP', priceBrl: 39.9, monthlyBrl: 29.9, didPrefix: '+55 11' });
  assert.equal(d.monthlyCents, 2990); assert.equal(d.didPrefix, '5511');
});

test('minutos: compra pelo Asaas, webhook credita uma vez só', async () => {
  reset();
  const pack = await prisma.telecomPack.create({ data: { kind: 'minutes', name: '100 min', minutes: 100, priceCents: 2990 } });
  const r = await store.purchase({ accountId: 'A1', packId: pack.id, method: 'asaas' });
  assert.equal(r.paid, false); assert.ok(r.payUrl);
  const row = T.telecomPurchase[0];
  const pay = { id: 'pay_x', externalReference: `${store.REF}${row.id}`, value: 29.9 };
  assert.equal(store.isPackPayment(pay), true);
  assert.equal((await store.applyPaid(pay)).status, 'applied');
  assert.equal(row.remainingSeconds, 6000);
  assert.ok(row.expiresAt > new Date());
  assert.equal((await store.applyPaid(pay)).status, 'duplicate');
  assert.equal(row.remainingSeconds, 6000);
});

test('minutos: valor pago menor que o pedido não libera', async () => {
  reset();
  const pack = await prisma.telecomPack.create({ data: { kind: 'minutes', name: '100 min', minutes: 100, priceCents: 2990 } });
  await store.purchase({ accountId: 'A1', packId: pack.id, method: 'asaas' });
  const row = T.telecomPurchase[0];
  const out = await store.applyPaid({ id: 'p', externalReference: `${store.REF}${row.id}`, value: 5 });
  assert.equal(out.status, 'ignored'); assert.equal(row.remainingSeconds, 0);
});

test('minutos: compra pelo saldo é instantânea e sem saldo dá erro claro', async () => {
  reset();
  const pack = await prisma.telecomPack.create({ data: { kind: 'minutes', name: '100 min', minutes: 100, priceCents: 2990 } });
  await prisma.wallet.create({ data: { userId: 'A1', enabled: true, balanceBrl: 10 } });
  await assert.rejects(() => store.purchase({ accountId: 'A1', packId: pack.id, method: 'wallet' }), /Saldo insuficiente/);
  assert.equal(T.telecomPurchase[0].status, 'cancelled');
  T.wallet[0].balanceBrl = 50;
  const r = await store.purchase({ accountId: 'A1', packId: pack.id, method: 'wallet' });
  assert.equal(r.paid, true);
  assert.equal(Math.round(T.wallet[0].balanceBrl * 100), 2010);
  assert.equal(T.telecomPurchase[1].remainingSeconds, 6000);
});

test('consumo: pacote que vence primeiro é gasto primeiro e respeita a direção', async () => {
  reset();
  const now = Date.now();
  await prisma.telecomPurchase.create({ data: { accountId: 'A1', kind: 'minutes', status: 'paid', direction: 'saida', remainingSeconds: 120, expiresAt: new Date(now + 5 * 864e5), priceCents: 1000, name: 'A' } });
  await prisma.telecomPurchase.create({ data: { accountId: 'A1', kind: 'minutes', status: 'paid', direction: 'saida', remainingSeconds: 600, expiresAt: new Date(now + 20 * 864e5), priceCents: 1000, name: 'B' } });
  await prisma.telecomPurchase.create({ data: { accountId: 'A1', kind: 'minutes', status: 'paid', direction: 'saida', remainingSeconds: 999, expiresAt: new Date(now - 864e5), priceCents: 1000, name: 'vencido' } });
  assert.equal(await store.bundleSeconds('A1', 'saida'), 720);
  assert.equal(await store.bundleSeconds('A1', 'entrada'), 0);
  assert.equal(await store.consumeMinutes('A1', 'saida', 300), 300);
  assert.equal(T.telecomPurchase[0].remainingSeconds, 0);
  assert.equal(T.telecomPurchase[1].remainingSeconds, 420);
  assert.equal(await store.consumeMinutes('A1', 'saida', 1000), 420);
  assert.equal(T.telecomPurchase[2].remainingSeconds, 999);
});

test('ligação: minutos do pacote evitam cobrança em reais; o que passa é cobrado do saldo', async () => {
  reset();
  await prisma.wallet.create({ data: { userId: 'A1', enabled: true, balanceBrl: 20, voiceOutPerMinBrl: 0.3, voiceInPerMinBrl: 0.1, voiceIncrementSec: 60 } });
  await prisma.telecomPurchase.create({ data: { accountId: 'A1', kind: 'minutes', status: 'paid', direction: 'saida', remainingSeconds: 120, expiresAt: new Date(Date.now() + 864e5), priceCents: 1000, name: 'A' } });
  const cost = await wallet.chargeCall('A1', { direction: 'saida', seconds: 180, refId: 'c1', description: 'Ligação' });
  assert.equal(T.telecomPurchase[0].remainingSeconds, 0);
  assert.equal(cost, 0.3); // sobrou 1 minuto
  assert.deepEqual(recorded, [60]);
  assert.equal(Math.round(T.wallet[0].balanceBrl * 100), 1970);
  // registro de custo da operadora para o pacote (valor 0, custo 2 min x 0,05)
  const tx = T.walletTx.find((t) => /pacote de minutos/.test(t.description));
  assert.ok(tx); assert.equal(tx.amountBrl, 0); assert.equal(tx.costBrl, 0.1);
});

test('ligação: com limite de minutos no plano, pacote só cobre o excedente', async () => {
  reset();
  limitLeft = 60; // sobra 1 min no plano
  await prisma.telecomPurchase.create({ data: { accountId: 'A1', kind: 'minutes', status: 'paid', direction: 'saida', remainingSeconds: 600, expiresAt: new Date(Date.now() + 864e5), priceCents: 1000, name: 'A' } });
  await wallet.chargeCall('A1', { direction: 'saida', seconds: 180, refId: 'c2', description: 'Ligação' });
  assert.equal(T.telecomPurchase[0].remainingSeconds, 600 - 120);
  assert.deepEqual(recorded, [60]);
});

test('voiceAllowance: pacote soma ao saldo e libera ligar com saldo zerado', async () => {
  reset();
  await prisma.wallet.create({ data: { userId: 'A1', enabled: true, balanceBrl: 0, voiceOutPerMinBrl: 0.3 } });
  assert.equal((await wallet.voiceAllowance('A1')).allowed, false);
  await prisma.telecomPurchase.create({ data: { accountId: 'A1', kind: 'minutes', status: 'paid', direction: 'ambos', remainingSeconds: 600, expiresAt: new Date(Date.now() + 864e5), priceCents: 1000, name: 'A' } });
  const a = await wallet.voiceAllowance('A1');
  assert.equal(a.allowed, true); assert.equal(a.maxSeconds, 600);
  T.wallet[0].balanceBrl = 3; // 10 min em reais
  assert.equal((await wallet.voiceAllowance('A1')).maxSeconds, 1200);
});

test('número: reserva, pagamento, atribuição, mensalidade e carteira ligada', async () => {
  reset();
  const pack = await prisma.telecomPack.create({ data: { kind: 'did', name: 'Número SP', priceCents: 6890, monthlyCents: 2990, didPrefix: '5511' } });
  await prisma.pbxDid.create({ data: { number: '551130000001' } });
  await prisma.pbxDid.create({ data: { number: '552130000002' } });
  const free = await store.availableNumbers(pack.id, 'A1');
  assert.deepEqual(free.map((n) => n.number), ['551130000001']);
  await assert.rejects(() => store.purchase({ accountId: 'A1', packId: pack.id, method: 'asaas' }), /Escolha o número/);
  await assert.rejects(() => store.purchase({ accountId: 'A1', packId: pack.id, method: 'asaas', didNumber: '552130000002' }), /não está mais disponível/);
  const r = await store.purchase({ accountId: 'A1', packId: pack.id, method: 'asaas', didNumber: '551130000001' });
  assert.equal(r.paid, false);
  // outro cliente não vê nem consegue o número reservado
  assert.deepEqual(await store.availableNumbers(pack.id, 'A2'), []);
  await assert.rejects(() => store.purchase({ accountId: 'A2', packId: pack.id, method: 'asaas', didNumber: '551130000001' }), /não está mais disponível|reservado/);
  const row = T.telecomPurchase.find((p) => p.accountId === 'A1');
  const out = await store.applyPaid({ id: 'p1', externalReference: `${store.REF}${row.id}`, value: 68.9 });
  assert.equal(out.status, 'applied'); assert.equal(out.number, '551130000001');
  const did = T.pbxDid[0];
  assert.equal(did.accountId, 'A1');
  assert.equal(did.monthlyFeeBrl, 29.9);
  assert.ok(did.nextBillAt > new Date());
  assert.equal(did.reservedUntil, null);
  assert.equal(T.wallet[0].enabled, true); // para a mensalidade poder ser cobrada
  assert.equal((await store.applyPaid({ id: 'p1', externalReference: `${store.REF}${row.id}`, value: 68.9 })).status, 'duplicate');
  assert.deepEqual(assigned, ['551130000001']);
});

test('número: se o escolhido sumiu, entrega outro igual; se não há nenhum, devolve em saldo', async () => {
  reset();
  const pack = await prisma.telecomPack.create({ data: { kind: 'did', name: 'Número SP', priceCents: 5000, monthlyCents: 0, didPrefix: '5511' } });
  await prisma.pbxDid.create({ data: { number: '551130000001' } });
  await prisma.pbxDid.create({ data: { number: '551130000003' } });
  await store.purchase({ accountId: 'A1', packId: pack.id, method: 'asaas', didNumber: '551130000001' });
  T.pbxDid[0].accountId = 'OUTRO'; // admin atribuiu na mão enquanto o cliente pagava
  const row = T.telecomPurchase[0];
  const out = await store.applyPaid({ id: 'p2', externalReference: `${store.REF}${row.id}`, value: 50 });
  assert.equal(out.number, '551130000003');
  // sem estoque
  reset();
  const pack2 = await prisma.telecomPack.create({ data: { kind: 'did', name: 'N', priceCents: 5000, didPrefix: '5511' } });
  await prisma.pbxDid.create({ data: { number: '551130000001' } });
  await store.purchase({ accountId: 'A1', packId: pack2.id, method: 'asaas', didNumber: '551130000001' });
  T.pbxDid[0].accountId = 'OUTRO';
  const r2 = T.telecomPurchase[0];
  const o2 = await store.applyPaid({ id: 'p3', externalReference: `${store.REF}${r2.id}`, value: 50 });
  assert.equal(o2.status, 'refunded');
  assert.equal(T.wallet[0].balanceBrl, 50);
});
