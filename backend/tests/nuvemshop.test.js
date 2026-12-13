// App TurboNotas (Nuvemshop): OAuth, vínculo, webhooks (HMAC) e LGPD. Rode com:  node tests/nuvemshop.test.js
process.env.NUVEMSHOP_APP_ID = '58134';
process.env.NUVEMSHOP_CLIENT_SECRET = 'segredo-da-nuvemshop';
process.env.NFE_INTERNAL_SECRET = 'segredo-interno-teste';
process.env.FRONTEND_URL = 'https://app.exemplo.com';
process.env.BACKEND_PUBLIC_URL = 'https://app.exemplo.com';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const Module = require('module');

const T = { nuvemshopStore: [], nuvemshopLgpdRequest: [], member: [] };
let seq = 0;
const tbl = (name) => ({
  findUnique: async ({ where }) => T[name].find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null,
  findFirst: async ({ where }) => T[name].find((r) => Object.entries(where).every(([k, v]) => (k === 'NOT' ? r.id !== v.id : r[k] === v))) || null,
  create: async ({ data }) => { const r = { id: `i${++seq}`, status: 'pending', accountId: null, ...data }; T[name].push(r); return r; },
  update: async ({ where, data }) => { const r = T[name].find((x) => Object.entries(where).every(([k, v]) => x[k] === v)); Object.assign(r, data); return r; }
});
const prisma = { nuvemshopStore: tbl('nuvemshopStore'), nuvemshopLgpdRequest: tbl('nuvemshopLgpdRequest'), member: tbl('member') };
prisma.member.findFirst = async ({ where }) => T.member.find((r) => Object.entries(where).every(([k, v]) => (v && typeof v === 'object' && 'equals' in v ? String(r[k]).toLowerCase() === String(v.equals).toLowerCase() : r[k] === v))) || null;
prisma.account = { create: async ({ data }) => { const { members, ...rest } = data; const acc = { id: `acc${++seq}`, ...rest }; const m = { id: `mem${++seq}`, accountId: acc.id, status: 'ativo', ...members.create }; T.member.push(m); T.accounts = (T.accounts || []).concat(acc); return { ...acc, members: [m] }; } };
prisma.crmBoard = { create: async () => ({}) };
prisma.accessLog = { create: async () => ({}) };
const mails = [];
const pyCalls = [];
const ENV = {
  superAdminEmails: ['admin@plataforma.com'], graceDays: 3, registrationMode: 'approval', trialDays: 0, appName: 'Turbo Prospect', settingsEncryptionKey: 'a'.repeat(64), frontendUrl: 'https://app.exemplo.com', backendPublicUrl: 'https://app.exemplo.com',
  nfe: { secret: 'segredo-interno-teste', url: 'http://127.0.0.1:5001', prefix: '/nfe-app' },
  nuvemshop: { appId: '58134', clientSecret: 'segredo-da-nuvemshop', userAgent: 'TurboNotas (t@x.com)' }
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '../config/db') return prisma;
  if (req === 'bcryptjs') return { hash: async () => 'hash' };
  if (req === './legalService') return { load: async () => ({ version: 'v-test' }) };
  if (req === '../controllers/authController') return { buildSession: async (id) => (T.blockSession ? { blocked: true } : { token: `jwt-${id}`, restricted: T.restricted === true, user: { id }, access: {} }) };
  if (req === './email/passwordResetService') return { issueLink: async () => 'https://app.exemplo.com/redefinir-senha?token=x' };
  if (req === './email/systemMailer') return { sendSystemEmailDetailed: async (m) => { mails.push(m); }, buildActionEmail: (o) => JSON.stringify(o) };
  if (req === './storeCatalog/storeCatalogService') return { ensureAppConnection: async () => null, dropAppConnection: async () => null };
  if (req === '../config/env' || req === '../../config/env') return ENV;
  if (req === './nfe/nfeService') return { getState: async () => ({ status: 'ativa', limit: null, storageMb: null }) };
  if (req === './nfe/nfeBridge') {
    const real = origLoad.call(this, req, ...rest);
    return { ...real, pyJson: async (method, path, ctx, body) => { pyCalls.push({ method, path, ctx, body }); return { status: 200, json: { ok: true } }; } };
  }
  return origLoad.call(this, req, ...rest);
};
const svc = require('../src/services/nuvemshopService');
const bridge = require('../src/services/nfe/nfeBridge');

const realFetch = global.fetch;
let fetchLog = [];
const fakeFetch = (token = 'tok_abc', storeId = 777) => async (url, opts = {}) => {
  fetchLog.push({ url: String(url), opts });
  const ok = (json) => ({ ok: true, status: 200, json: async () => json });
  if (String(url).includes('/apps/authorize/token')) return JSON.parse(opts.body).code === 'bom' ? ok({ access_token: token, user_id: storeId, scope: 'read_orders' }) : { ok: false, status: 400, json: async () => ({}) };
  if (String(url).endsWith('/store')) return ok({ name: { pt: 'Loja Teste' }, email: 'l@x.com', url_with_protocol: 'https://lojateste.com' });
  if (String(url).endsWith('/webhooks') && !opts.method) return ok([]);
  return ok({});
};
const reset = () => { for (const k of Object.keys(T)) T[k].length = 0; pyCalls.length = 0; fetchLog = []; global.fetch = fakeFetch(); };
const sign = (body) => crypto.createHmac('sha256', 'segredo-da-nuvemshop').update(body).digest('hex');
const tokenFrom = (redirect) => decodeURIComponent(new URL(redirect).searchParams.get('t'));

test('HMAC do webhook: aceita assinatura certa e recusa errada/ausente', () => {
  const raw = Buffer.from('{"event":"order/paid","store_id":1}');
  assert.equal(svc.verifyHmac(raw, sign(raw)), true);
  assert.equal(svc.verifyHmac(raw, sign(raw).toUpperCase()), true);
  assert.equal(svc.verifyHmac(raw, 'a'.repeat(64)), false);
  assert.equal(svc.verifyHmac(raw, ''), false);
  assert.equal(svc.verifyHmac(null, sign(raw)), false);
});

test('instalação nova: troca o code, guarda token criptografado e manda para a página de vínculo', async () => {
  reset();
  const out = await svc.handleCallback('bom');
  assert.match(out.redirect, /^https:\/\/app\.exemplo\.com\/nuvemshop\/vincular\?t=/);
  const row = T.nuvemshopStore[0];
  assert.equal(row.storeId, '777');
  assert.notEqual(row.tokenEnc, 'tok_abc');
  assert.ok(row.tokenEnc && !row.tokenEnc.includes('tok_abc'));
  assert.equal(row.storeName, 'Loja Teste');
  const tokenCall = fetchLog.find((f) => f.url.includes('/apps/authorize/token'));
  assert.deepEqual(JSON.parse(tokenCall.opts.body), { client_id: '58134', client_secret: 'segredo-da-nuvemshop', grant_type: 'authorization_code', code: 'bom' });
  assert.equal(JSON.parse(tokenCall.opts.body).grant_type, 'authorization_code');
  const info = await svc.pendingInfo(tokenFrom(out.redirect));
  assert.equal(info.storeName, 'Loja Teste');
});

test('code inválido e ausente dão erro claro', async () => {
  reset();
  await assert.rejects(svc.handleCallback('ruim'), /não aceitou/);
  await assert.rejects(svc.handleCallback(''), /código/);
});

test('vínculo: conta liga a loja, envia credenciais ao emissor e devolve entrada', async () => {
  reset();
  T.member.push({ id: 'M1', accountId: 'A1', role: 'owner', status: 'ativo', email: 'dono@x.com' });
  const out = await svc.handleCallback('bom');
  const r = await svc.link(tokenFrom(out.redirect), 'A1');
  assert.equal(r.linked, true);
  assert.match(r.entryUrl, /^\/nfe-app\/entrar\?t=/);
  assert.equal(T.nuvemshopStore[0].accountId, 'A1');
  const push = pyCalls.find((c) => c.method === 'POST' && c.path === '/interno/nuvemshop');
  assert.deepEqual(push.body, { store_id: '777', access_token: 'tok_abc' });
  assert.equal(push.ctx.role, 'owner');
});

test('reabrir o app com loja já vinculada entra direto no TurboNotas', async () => {
  reset();
  T.member.push({ id: 'M1', accountId: 'A1', role: 'owner', status: 'ativo', email: 'dono@x.com' });
  T.nuvemshopStore.push({ id: 'S1', storeId: '777', accountId: 'A1', status: 'linked', tokenEnc: 'x' });
  const out = await svc.handleCallback('bom');
  assert.match(out.redirect, /^\/nfe-app\/entrar\?t=/);
});

test('uma loja não pode estar em duas contas, nem uma conta em duas lojas', async () => {
  reset();
  T.nuvemshopStore.push({ id: 'S0', storeId: '1', accountId: 'A1', status: 'linked', storeName: 'Outra' });
  const out = await svc.handleCallback('bom');
  await assert.rejects(svc.link(tokenFrom(out.redirect), 'A1'), /já está vinculada à loja/);
  T.nuvemshopStore.find((s) => s.storeId === '777').accountId = 'A2';
  await assert.rejects(svc.link(tokenFrom(out.redirect), 'A3'), /outra conta/);
});

test('token de vínculo adulterado ou de outro tipo é recusado', async () => {
  reset();
  await assert.rejects(svc.pendingInfo('lixo.lixo'), /expirou/);
  await assert.rejects(svc.pendingInfo(bridge.signToken('t', { s: 'x' }, 60)), /expirou/);
});

test('webhook app/uninstalled apaga o token e avisa o emissor', async () => {
  reset();
  T.member.push({ id: 'M1', accountId: 'A1', role: 'owner', status: 'ativo', email: 'dono@x.com' });
  T.nuvemshopStore.push({ id: 'S1', storeId: '777', accountId: 'A1', status: 'linked', tokenEnc: 'x' });
  await svc.handleWebhook({ event: 'app/uninstalled', store_id: 777 });
  assert.equal(T.nuvemshopStore[0].tokenEnc, null);
  assert.equal(T.nuvemshopStore[0].status, 'uninstalled');
  assert.ok(pyCalls.some((c) => c.method === 'DELETE' && c.path === '/interno/nuvemshop'));
});

test('LGPD: store/redact limpa a loja; customers/* ficam registrados', async () => {
  reset();
  T.nuvemshopStore.push({ id: 'S1', storeId: '777', accountId: null, status: 'pending', tokenEnc: 'x', storeName: 'N', storeEmail: 'e', storeUrl: 'u' });
  await svc.handleWebhook({ event: 'store/redact', store_id: 777 });
  assert.equal(T.nuvemshopStore[0].storeEmail, null);
  await svc.handleWebhook({ event: 'customers/redact', store_id: 777, customer: { id: 5 } });
  await svc.handleWebhook({ event: 'customers/data_request', store_id: 777, customer: { id: 5 } });
  assert.deepEqual(T.nuvemshopLgpdRequest.map((r) => r.kind), ['store/redact', 'customers/redact', 'customers/data_request']);
});

test('order/paid de loja vinculada agenda importação; de loja desconhecida é ignorado', async () => {
  reset();
  T.nuvemshopStore.push({ id: 'S1', storeId: '777', accountId: 'A1', status: 'linked', tokenEnc: 'x' });
  const timers = [];
  const origST = global.setTimeout;
  global.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  try {
    await svc.handleWebhook({ event: 'order/paid', store_id: 777, id: 1 });
    await svc.handleWebhook({ event: 'order/paid', store_id: 777, id: 2 });
    await svc.handleWebhook({ event: 'order/paid', store_id: 999 });
  } finally { global.setTimeout = origST; }
  assert.equal(timers.length, 2); // dois agendamentos, mas o primeiro é cancelado (clearTimeout) → só o último dispara
  assert.ok(T.nuvemshopStore[0].lastOrderAt instanceof Date);
});

test('instalação sem senha: 1 clique cria a conta com o e-mail da loja, vincula e já entra', async () => {
  reset(); mails.length = 0; T.restricted = false;
  T.nuvemshopStore.push({ id: 'S1', storeId: '777', accountId: null, status: 'pending', tokenEnc: 'x', storeName: 'Loja do João', storeEmail: 'Joao@Loja.com' });
  const link = bridge.signToken('n', { s: 'S1' }, 60);
  const info = await svc.pendingInfo(link);
  assert.equal(info.canQuickStart, true);
  assert.equal(info.storeEmail, 'Joao@Loja.com');
  await assert.rejects(svc.quickStart(link, { acceptTerms: false }), /Termos/);
  const r = await svc.quickStart(link, { acceptTerms: true, ip: '9.9.9.9' });
  assert.equal(r.token.startsWith('jwt-'), true);
  assert.match(r.entryUrl, /^\/nfe-app\/entrar\?t=/);
  const acc = T.accounts[0];
  assert.equal(acc.termsVersion, 'v-test');
  assert.equal(acc.termsAcceptedIp, '9.9.9.9');
  assert.equal(acc.accessStatus, 'pendente'); // modo "approval": mesma regra do cadastro normal
  assert.equal(T.member.find((m) => m.email === 'Joao@Loja.com').role, 'owner');
  assert.equal(T.nuvemshopStore[0].accountId, acc.id);
  assert.equal(T.nuvemshopStore[0].status, 'linked');
  await new Promise((res) => setImmediate(res));
  assert.equal(mails[0].to, 'Joao@Loja.com');
  assert.match(mails[0].html, /Criar minha senha/);
  await assert.rejects(svc.quickStart(link, { acceptTerms: true }), /já está vinculada/);
});

test('instalação sem senha: não cria conta se o e-mail já existe, é de admin ou o cadastro está fechado', async () => {
  reset();
  T.member.push({ id: 'M1', accountId: 'A1', role: 'owner', status: 'ativo', email: 'joao@loja.com' });
  T.nuvemshopStore.push({ id: 'S1', storeId: '1', accountId: null, status: 'pending', storeName: 'L', storeEmail: 'JOAO@loja.com' });
  const link = bridge.signToken('n', { s: 'S1' }, 60);
  let info = await svc.pendingInfo(link);
  assert.deepEqual([info.canQuickStart, info.emailTaken], [false, true]);
  await assert.rejects(svc.quickStart(link, { acceptTerms: true }), /Entre ou crie/);
  T.nuvemshopStore[0].storeEmail = 'admin@plataforma.com';
  assert.equal((await svc.pendingInfo(link)).canQuickStart, false);
  T.nuvemshopStore[0].storeEmail = null;
  assert.equal((await svc.pendingInfo(link)).canQuickStart, false);
  T.nuvemshopStore[0].storeEmail = 'novo@loja.com';
  ENV.registrationMode = 'closed';
  assert.equal((await svc.pendingInfo(link)).canQuickStart, false);
  ENV.registrationMode = 'approval';
  assert.equal((await svc.pendingInfo(link)).canQuickStart, true);
  assert.equal((T.accounts || []).length, 0);
});

test('instalação sem senha: conta aguardando aprovação sem cobrança automática devolve aviso e não sessão', async () => {
  reset(); T.blockSession = true;
  T.nuvemshopStore.push({ id: 'S1', storeId: '1', accountId: null, status: 'pending', storeName: 'L', storeEmail: 'novo@loja.com' });
  const r = await svc.quickStart(bridge.signToken('n', { s: 'S1' }, 60), { acceptTerms: true });
  T.blockSession = false;
  assert.equal(r.pending, true);
  assert.equal(r.token, undefined);
});

test.after(() => { global.fetch = realFetch; });
