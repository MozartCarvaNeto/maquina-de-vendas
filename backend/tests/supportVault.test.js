// Suporte (/suporte) e cofre de integrações (tokens, arquivos públicos, meta tags). Rode com:  node tests/supportVault.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const ENV = { settingsEncryptionKey: 'a'.repeat(64), supportEmail: 'dono@exemplo.com', appName: 'Turbo Prospect', nuvemshop: { appId: '', clientSecret: '', userAgent: 'TurboNotas (x@y.com)' }, nfe: { secret: 's' } };
const T = { supportTicket: [], supportReply: [], platformCredential: [] };
let seq = 0; let num = 0;
const match = (r, w = {}) => Object.entries(w).every(([k, v]) => (v && typeof v === 'object' && 'in' in v ? v.in.includes(r[k]) : r[k] === v));
const tbl = (name, defaults = () => ({})) => ({
  findUnique: async ({ where, include }) => { const r = T[name].find((x) => match(x, where)); if (!r) return null; return include?.replies ? { ...r, replies: T.supportReply.filter((p) => p.ticketId === r.id) } : r; },
  findMany: async ({ where } = {}) => T[name].filter((r) => match(r, where)),
  create: async ({ data }) => {
    if (name === 'platformCredential' && T[name].some((x) => x.key === data.key)) throw Object.assign(new Error('dup'), { code: 'P2002' });
    const r = { id: `i${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...defaults(), ...data }; T[name].push(r); return r;
  },
  update: async ({ where, data }) => { const r = T[name].find((x) => match(x, where)); if (!r) throw new Error('nf'); Object.assign(r, data); return r; },
  delete: async ({ where }) => { const i = T[name].findIndex((x) => match(x, where)); if (i < 0) throw new Error('nf'); return T[name].splice(i, 1)[0]; }
});
const prisma = {
  supportTicket: tbl('supportTicket', () => ({ number: ++num, status: 'open', emailSent: false })),
  supportReply: tbl('supportReply'),
  platformCredential: tbl('platformCredential', () => ({ enabled: true }))
};
const sent = [];
let mailFails = false;
const mailer = { escapeHtml: (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), sendSystemEmailDetailed: async (m) => { if (mailFails) throw new Error('SMTP fora do ar'); sent.push(m); return { via: 'system' }; } };
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '../config/db') return prisma;
  if (/config\/env$/.test(req)) return ENV;
  if (req === './email/systemMailer') return mailer;
  return origLoad.call(this, req, ...rest);
};
const support = require('../src/services/supportService');
const vault = require('../src/services/platformCredentialsService');
const nsCfg = require('../src/services/nuvemshopConfig');
const reset = () => { for (const k of Object.keys(T)) T[k].length = 0; sent.length = 0; mailFails = false; };

const valid = { name: 'Ana', email: 'Ana@Exemplo.com', category: 'problema', subject: 'Não importa pedido', message: 'Meu pedido pago não virou nota fiscal.', storeRef: 'loja 8628429' };

test('chamado: salva, avisa o administrador (com responder-para) e confirma ao cliente com protocolo', async () => {
  reset();
  const r = await support.createTicket(valid, { ip: '1.2.3.4' });
  assert.match(r.protocol, /^TP-\d{6}$/);
  assert.equal(r.emailSent, true);
  await new Promise((res) => setImmediate(res));
  const toAdmin = sent.find((m) => m.to === 'dono@exemplo.com');
  assert.equal(toAdmin.replyTo, 'ana@exemplo.com');
  assert.match(toAdmin.subject, new RegExp(`\\[Suporte ${r.protocol}\\] Problema técnico`));
  assert.match(toAdmin.html, /loja 8628429/);
  assert.ok(sent.find((m) => m.to === 'ana@exemplo.com' && m.subject.includes(r.protocol)));
  assert.equal(T.supportTicket[0].email, 'ana@exemplo.com');
  assert.equal(T.supportTicket[0].emailSent, true);
});

test('chamado: HTML do cliente é escapado no e-mail e e-mail fora do ar não perde o chamado', async () => {
  reset();
  mailFails = true;
  const r = await support.createTicket({ ...valid, message: '<script>alert(1)</script> preciso de ajuda' });
  assert.equal(r.emailSent, false);
  assert.equal(T.supportTicket.length, 1);
  assert.match(T.supportTicket[0].emailError, /SMTP fora do ar/);
  mailFails = false;
  await support.createTicket({ ...valid, message: '<script>alert(1)</script> preciso de ajuda' });
  assert.ok(!sent[0].html.includes('<script>'));
});

test('chamado: valida campos', async () => {
  reset();
  for (const bad of [{ name: '' }, { email: 'x' }, { category: 'nada' }, { subject: 'a' }, { message: 'curto' }]) {
    await assert.rejects(support.createTicket({ ...valid, ...bad }), (e) => e.status === 400);
  }
  assert.equal(T.supportTicket.length, 0);
});

test('painel: responder envia e-mail ao cliente, marca respondido; falha de e-mail avisa mas guarda', async () => {
  reset();
  const r = await support.createTicket(valid);
  sent.length = 0;
  await support.reply(r.id, 'Já corrigimos, importe de novo.');
  assert.equal(sent[0].to, 'ana@exemplo.com');
  assert.equal(T.supportTicket[0].status, 'answered');
  mailFails = true;
  await assert.rejects(support.reply(r.id, 'outra'), /não saiu/);
  assert.equal(T.supportReply.length, 2);
  await assert.rejects(support.updateTicket(r.id, { status: 'xx' }), /Status inválido/);
  const up = await support.updateTicket(r.id, { status: 'closed', adminNote: 'resolvido' });
  assert.equal(up.status, 'closed');
  const list = await support.listTickets({ q: 'tp-0' });
  assert.equal(list.length, 1);
});

test('cofre: token fica criptografado, .env tem prioridade e desabilitar tira o efeito', async () => {
  reset();
  const item = await vault.save({ kind: 'token', key: 'nuvemshop_client_secret', label: 'Nuvemshop', value: 'segredo-123456' });
  assert.equal(item.key, 'NUVEMSHOP_CLIENT_SECRET');
  assert.ok(!T.platformCredential[0].valueEnc.includes('segredo'));
  assert.match(item.preview, /3456$/);
  assert.equal(nsCfg.clientSecret(), 'segredo-123456');
  ENV.nuvemshop.clientSecret = 'do-env';
  assert.equal(nsCfg.clientSecret(), 'do-env');
  ENV.nuvemshop.clientSecret = '';
  await vault.setEnabled(item.id, false);
  assert.equal(nsCfg.clientSecret(), '');
  await vault.setEnabled(item.id, true);
  assert.equal((await vault.reveal(item.id)).value, 'segredo-123456');
  await assert.rejects(vault.save({ kind: 'token', key: 'NUVEMSHOP_CLIENT_SECRET', label: 'x', value: 'y' }), /Já existe/);
  await assert.rejects(vault.save({ kind: 'token', key: 'a-b', label: 'x', value: 'y' }), /maiúsculas/);
  await vault.save({ kind: 'token', key: 'NUVEMSHOP_CLIENT_SECRET', label: 'Nuvemshop', notes: 'novo rótulo' }, item.id); // sem valor: mantém o atual
  assert.equal(nsCfg.clientSecret(), 'segredo-123456');
  await vault.remove(item.id);
  assert.equal(nsCfg.clientSecret(), '');
});

test('cofre: arquivo público é servido só quando habilitado e o caminho é validado', async () => {
  reset();
  const item = await vault.save({ kind: 'file', label: 'Google', publicPath: 'google123abc.html', value: 'google-site-verification: google123abc.html' });
  assert.equal(item.publicPath, '/google123abc.html');
  const run = (p, method = 'GET') => { const res = { h: {}, set(o) { Object.assign(this.h, o); }, send(b) { this.body = b; } }; let nexted = false; vault.publicFileMiddleware({ method, path: p }, res, () => { nexted = true; }); return { res, nexted }; };
  const hit = run('/google123abc.html');
  assert.equal(hit.nexted, false);
  assert.equal(hit.res.body.toString(), 'google-site-verification: google123abc.html');
  assert.match(hit.res.h['Content-Type'], /text\/html/);
  assert.equal(run('/google123abc.html', 'POST').nexted, true);
  assert.equal(run('/outro.html').nexted, true);
  await vault.setEnabled(item.id, false);
  assert.equal(run('/google123abc.html').nexted, true);
  for (const bad of ['/api/x', '/../etc/passwd', '/a//b', '/index.html', '/nfe-app/x', '/suporte', 'sem espaço/x y']) {
    await assert.rejects(vault.save({ kind: 'file', label: 'x', publicPath: bad, value: 'a' }), (e) => e.status === 400, bad);
  }
  const b64 = Buffer.from('{"ok":true}').toString('base64');
  const j = await vault.save({ kind: 'file', label: 'wk', publicPath: '/.well-known/app.json', contentBase64: b64 });
  assert.match(j.mime, /json/);
});

test('cofre: meta tag entra no <head> com escape e some ao desabilitar', async () => {
  reset();
  const m = await vault.save({ kind: 'meta', label: 'Meta', key: 'facebook-domain-verification', value: 'abc"><script>x</script>' });
  const html = vault.injectIntoHtml('<html><head><title>x</title></head><body></body></html>');
  assert.match(html, /<meta name="facebook-domain-verification" content="abc&quot;&gt;&lt;script&gt;x&lt;\/script&gt;">/);
  assert.ok(!html.includes('<script>'));
  await vault.setEnabled(m.id, false);
  assert.equal(vault.injectIntoHtml('<head></head>'), '<head></head>');
  await assert.rejects(vault.save({ kind: 'meta', label: 'x', key: 'a b', value: 'v' }), /inválido/);
});
