// backend/src/services/nuvemshopService.js
//
// App "TurboNotas" na loja de aplicativos da Nuvemshop (aplicativo EXTERNO, rodando neste mesmo servidor):
//   1) o lojista instala -> a Nuvemshop manda para /api/nuvemshop/callback?code=...  (OAuth)
//   2) trocamos o code por access_token + store_id e guardamos (criptografado) em nuvemshop_stores
//   3) loja nova: o lojista entra (ou cria conta) no Turbo Prospect e vincula a loja à conta
//      loja já vinculada: entra direto no TurboNotas (emissor de NF-e) com a sessão do dono da conta
//   4) as credenciais seguem para o emissor, que importa os pedidos pagos como rascunhos de nota
//   5) webhooks: order/paid (importa sozinho), app/uninstalled e os 3 de LGPD (store/redact, customers/*)
const crypto = require('crypto');
const env = require('../config/env');
const prisma = require('../config/db');
const { encrypt, decrypt } = require('./crypto/settingsCrypto');
const bridge = require('./nfe/nfeBridge');
const nfe = require('./nfe/nfeService');
const { isPlatformAdminEmail, startOfNextMoment, addLog } = require('./accessService');
const storeCatalog = () => require('./storeCatalog/storeCatalogService');

const TOKEN_URL = 'https://www.tiendanube.com/apps/authorize/token';
const API = 'https://api.nuvemshop.com.br/v1';
const LINK_TTL = 30 * 60;
const WEBHOOK_EVENTS = ['order/paid', 'app/uninstalled'];
const fail = (status, message) => Object.assign(new Error(message), { status });

const cfg = require('./nuvemshopConfig');
const enabled = () => Boolean(cfg.appId() && cfg.clientSecret() && env.nfe.secret);

// ------------------------------------------------------------------ chamadas à Nuvemshop
async function nsFetch(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { 'User-Agent': cfg.userAgent(), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  let json = null;
  try { json = await res.json(); } catch { /* sem corpo */ }
  return { ok: res.ok, status: res.status, json };
}

async function exchangeCode(code) {
  const r = await nsFetch(TOKEN_URL, {
    method: 'POST',
    body: JSON.stringify({ client_id: cfg.appId(), client_secret: cfg.clientSecret(), grant_type: 'authorization_code', code })
  });
  const j = r.json || {};
  const storeId = String(j.user_id ?? j.store_id ?? '');
  if (!r.ok || !j.access_token || !storeId) throw fail(400, 'A Nuvemshop não aceitou a autorização (o código expira em 5 minutos). Instale o app de novo.');
  return { accessToken: j.access_token, storeId, scope: j.scope || '' };
}

const tokenOf = (row) => (row.tokenEnc ? decrypt(row.tokenEnc) : null);
const authHeaders = (token) => ({ Authentication: `bearer ${token}` });

async function storeInfo(storeId, token) {
  const r = await nsFetch(`${API}/${storeId}/store`, { headers: authHeaders(token) });
  if (!r.ok || !r.json) return {};
  const pick = (v) => (v && typeof v === 'object' ? v.pt || v.es || Object.values(v)[0] : v) || null;
  return { name: pick(r.json.name), email: r.json.email || null, url: r.json.url_with_protocol || r.json.original_domain || null };
}

/** Cadastra os webhooks do app na loja (sem duplicar). Falha aqui não impede a instalação. */
async function ensureWebhooks(storeId, token) {
  const target = `${env.backendPublicUrl.replace(/\/$/, '')}/api/nuvemshop/webhooks`;
  try {
    const list = await nsFetch(`${API}/${storeId}/webhooks`, { headers: authHeaders(token) });
    const have = new Set((Array.isArray(list.json) ? list.json : []).filter((w) => w.url === target).map((w) => w.event));
    for (const event of WEBHOOK_EVENTS) {
      if (have.has(event)) continue;
      await nsFetch(`${API}/${storeId}/webhooks`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ event, url: target }) });
    }
    return true;
  } catch (e) {
    console.warn('Nuvemshop: não consegui cadastrar webhooks:', e.message);
    return false;
  }
}

// ------------------------------------------------------------------ instalação / entrada
/** Resultado do callback OAuth. Devolve o destino: { redirect } ou { page: {title,text} }. */
async function handleCallback(code) {
  if (!enabled()) throw fail(503, 'O app TurboNotas ainda não foi configurado neste servidor.');
  if (!code) throw fail(400, 'Faltou o código de autorização da Nuvemshop. Abra o app pelo painel da sua loja.');
  const t = await exchangeCode(code);
  const info = await storeInfo(t.storeId, t.accessToken).catch(() => ({}));
  const data = { tokenEnc: encrypt(t.accessToken), scope: t.scope, storeName: info.name || null, storeEmail: info.email || null, storeUrl: info.url || null };
  const existing = await prisma.nuvemshopStore.findUnique({ where: { storeId: t.storeId } });
  let row;
  if (existing) {
    row = await prisma.nuvemshopStore.update({
      where: { storeId: t.storeId },
      data: { ...data, ...(existing.status === 'uninstalled' ? { status: existing.accountId ? 'linked' : 'pending', uninstalledAt: null } : {}) }
    });
  } else {
    row = await prisma.nuvemshopStore.create({ data: { storeId: t.storeId, ...data } });
  }
  ensureWebhooks(t.storeId, t.accessToken).catch(() => null);

  if (row.accountId) {
    storeCatalog().ensureAppConnection(row.accountId).catch(() => null);
    const entry = await entryForAccount(row.accountId);
    if (entry.url) {
      await syncCredentials(row.accountId).catch((e) => console.warn('Nuvemshop: sincronizar credenciais:', e.message));
      return { redirect: entry.url };
    }
    return { redirect: `${env.frontendUrl.replace(/\/$/, '')}/notas-fiscais` };
  }
  const link = bridge.signToken('n', { s: row.id }, LINK_TTL);
  return { redirect: `${env.frontendUrl.replace(/\/$/, '')}/nuvemshop/vincular?t=${encodeURIComponent(link)}` };
}

/** Ticket de entrada no emissor (mesmo mecanismo da aba Notas Fiscais) para o dono da conta. */
async function entryForAccount(accountId) {
  const owner = await prisma.member.findFirst({ where: { accountId, role: 'owner', status: 'ativo' } });
  if (!owner) return { url: null, reason: 'sem_dono' };
  const state = await nfe.getState(accountId, { isPlatformAdmin: isPlatformAdminEmail(owner.email) });
  if (state.status === 'sem_plano') return { url: null, reason: 'sem_plano' };
  const t = bridge.signToken('t', { a: accountId, m: owner.id }, 120);
  return { url: `${env.nfe.prefix}/entrar?t=${encodeURIComponent(t)}`, readOnly: state.status === 'vencida' };
}

async function emissorContext(accountId) {
  const owner = await prisma.member.findFirst({ where: { accountId, role: 'owner', status: 'ativo' } });
  if (!owner) return null;
  const state = await nfe.getState(accountId, { isPlatformAdmin: isPlatformAdminEmail(owner.email) });
  if (state.status === 'sem_plano') return null;
  return { accountId, userEmail: owner.email, role: 'owner', limit: state.limit, storageMb: state.storageMb, readOnly: state.status === 'vencida' };
}

// ------------------------------------------------------------------ vínculo loja <-> conta
function readLinkToken(t) {
  const p = bridge.verifyToken('n', String(t || ''));
  if (!p) throw fail(400, 'Este link de instalação expirou. Abra o app TurboNotas pelo painel da sua loja Nuvemshop de novo.');
  return p;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Dá para criar a conta com o e-mail da loja? (cadastro aberto, e-mail válido e ainda sem conta no sistema) */
async function quickStartAvailable(row) {
  if (env.registrationMode === 'closed') return false;
  const email = String(row.storeEmail || '').trim();
  if (!EMAIL_RE.test(email) || isPlatformAdminEmail(email)) return false;
  const exists = await prisma.member.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  return !exists;
}

async function pendingInfo(t) {
  const p = readLinkToken(t);
  const row = await prisma.nuvemshopStore.findUnique({ where: { id: p.s } });
  if (!row || row.status === 'uninstalled') throw fail(404, 'Loja não encontrada ou app desinstalado. Instale o app de novo.');
  const canQuickStart = !row.accountId && (await quickStartAvailable(row));
  return {
    storeName: row.storeName || `Loja ${row.storeId}`, storeUrl: row.storeUrl, linked: Boolean(row.accountId),
    canQuickStart, storeEmail: canQuickStart ? row.storeEmail : null,
    emailTaken: !row.accountId && Boolean(row.storeEmail) && !canQuickStart && env.registrationMode !== 'closed' && EMAIL_RE.test(String(row.storeEmail))
  };
}

/**
 * Modelo "sem senha na instalação": com 1 clique (aceitando os termos) cria a conta com o e-mail da loja,
 * vincula a loja e já devolve a sessão. A senha é definida depois, por um link enviado ao e-mail da loja.
 * Só vale quando o e-mail ainda não tem conta (senão a pessoa precisa entrar para provar que a conta é dela).
 */
const quickLocks = new Set();
async function quickStart(t, { acceptTerms, ip } = {}) {
  const p = readLinkToken(t);
  if (acceptTerms !== true) throw fail(400, 'Para criar a conta é preciso aceitar os Termos de Uso e a Política de Privacidade.');
  const row = await prisma.nuvemshopStore.findUnique({ where: { id: p.s } });
  if (!row || row.status === 'uninstalled') throw fail(404, 'Loja não encontrada ou app desinstalado. Instale o app de novo.');
  if (row.accountId) throw fail(409, 'Esta loja já está vinculada a uma conta. Entre para continuar.');
  if (!(await quickStartAvailable(row))) throw fail(409, 'Não foi possível criar a conta automaticamente. Entre ou crie sua conta para vincular a loja.');

  if (quickLocks.has(row.id)) throw fail(409, 'Já estamos criando sua conta. Aguarde um instante.');
  quickLocks.add(row.id);
  try {
  const bcrypt = require('bcryptjs');
  const legal = await require('./legalService').load();
  const email = String(row.storeEmail).trim();
  const now = new Date();
  const accessData = env.registrationMode === 'open'
    ? { accessStatus: 'ativa', subscriptionStartsAt: now, subscriptionEndsAt: env.trialDays > 0 ? startOfNextMoment(now, env.trialDays) : null, plan: env.trialDays > 0 ? 'Teste grátis' : null }
    : { accessStatus: 'pendente' };
  // Senha aleatória que ninguém conhece: o acesso fora da Nuvemshop só existe depois do link "Criar minha senha".
  const passwordHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
  const account = await prisma.account.create({
    data: {
      name: row.storeName || email, termsAcceptedAt: now, termsVersion: legal.version, termsAcceptedIp: String(ip || '').slice(0, 60), ...accessData,
      members: { create: { name: row.storeName || email.split('@')[0], email, passwordHash, role: 'owner', status: 'ativo' } }
    },
    include: { members: true }
  });
  const owner = account.members[0];
  await prisma.crmBoard.create({
    data: {
      userId: account.id, name: 'Funil Principal',
      columns: { create: [['Novos', '#00b4d8'], ['Em Qualificação', '#48cae4'], ['Qualificado', '#0096c7'], ['Em Negociação', '#0077b6'], ['Fechado', '#22c55e'], ['Perdido', '#ef4444']].map(([name, color], position) => ({ name, position, color })) }
    }
  });
  await addLog(account.id, 'cadastro', `Conta criada pela instalação do TurboNotas na Nuvemshop (${row.storeName || row.storeId})`, owner.email);
  await prisma.nuvemshopStore.update({ where: { id: row.id }, data: { accountId: account.id, status: 'linked', linkedAt: now } });
  storeCatalog().ensureAppConnection(account.id).catch(() => null);

  // e-mail para definir a senha (não trava o fluxo se o e-mail falhar)
  (async () => {
    const resetSvc = require('./email/passwordResetService');
    const mailer = require('./email/systemMailer');
    const url = await resetSvc.issueLink(owner, 24 * 60);
    await mailer.sendSystemEmailDetailed({
      to: owner.email, accountId: account.id, subject: `Sua conta ${env.appName} foi criada`,
      html: mailer.buildActionEmail({
        greeting: `Olá, ${owner.name}.`,
        intro: 'Sua conta foi criada quando você instalou o TurboNotas na sua loja Nuvemshop. Pelo app da Nuvemshop você já entra direto. Crie uma senha para também acessar o sistema completo pelo navegador. O link vale por 24 horas.',
        buttonText: 'Criar minha senha', url, footer: 'Se você não instalou o app, ignore este e-mail.'
      })
    });
  })().catch((e) => console.warn('Nuvemshop: e-mail de definição de senha não enviado:', e.message));

  const session = await require('../controllers/authController').buildSession(owner.id);
  if (!session || session.blocked) {
    return { pending: true, storeName: row.storeName, email, message: 'Conta criada! Ela será liberada assim que for aprovada. Enviamos um e-mail para criar sua senha.' };
  }
  let entryUrl = null;
  let needsPlan = false;
  if (!session.restricted) {
    const entry = await entryForAccount(account.id);
    entryUrl = entry.url;
    needsPlan = entry.reason === 'sem_plano';
    if (entryUrl) await syncCredentials(account.id).catch(() => null);
  }
  return { ...session, storeName: row.storeName, email, entryUrl, needsPlan };
  } finally { quickLocks.delete(row.id); }
}

async function link(t, accountId) {
  const p = readLinkToken(t);
  const row = await prisma.nuvemshopStore.findUnique({ where: { id: p.s } });
  if (!row || row.status === 'uninstalled') throw fail(404, 'Loja não encontrada ou app desinstalado. Instale o app de novo.');
  if (row.accountId && row.accountId !== accountId) throw fail(409, 'Esta loja já está vinculada a outra conta do Turbo Prospect.');
  const other = await prisma.nuvemshopStore.findFirst({ where: { accountId, NOT: { id: row.id } } });
  if (other) throw fail(409, `Sua conta já está vinculada à loja "${other.storeName || other.storeId}". Desvincule antes de ligar outra.`);
  await prisma.nuvemshopStore.update({ where: { id: row.id }, data: { accountId, status: 'linked', linkedAt: new Date() } });
  storeCatalog().ensureAppConnection(accountId).catch(() => null);
  const entry = await entryForAccount(accountId);
  if (entry.url) await syncCredentials(accountId).catch((e) => console.warn('Nuvemshop: sincronizar credenciais:', e.message));
  return { linked: true, storeName: row.storeName, entryUrl: entry.url, needsPlan: entry.reason === 'sem_plano' };
}

async function unlink(accountId) {
  const row = await prisma.nuvemshopStore.findUnique({ where: { accountId } });
  if (!row) return { ok: true };
  const ctx = await emissorContext(accountId);
  if (ctx) await bridge.pyJson('DELETE', '/interno/nuvemshop', ctx).catch(() => null);
  await storeCatalog().dropAppConnection(accountId).catch(() => null);
  await prisma.nuvemshopStore.update({ where: { id: row.id }, data: { accountId: null, status: 'pending', linkedAt: null } });
  return { ok: true };
}

async function statusForAccount(accountId) {
  const row = await prisma.nuvemshopStore.findUnique({ where: { accountId } });
  if (!row) return { linked: false };
  return { linked: true, storeName: row.storeName, storeUrl: row.storeUrl, storeId: row.storeId, linkedAt: row.linkedAt, lastOrderAt: row.lastOrderAt };
}

/** Entrega ao emissor o token da loja da conta (para ele importar os pedidos). Idempotente. */
async function syncCredentials(accountId) {
  const row = await prisma.nuvemshopStore.findUnique({ where: { accountId } });
  if (!row || row.status !== 'linked' || !row.tokenEnc) return false;
  const ctx = await emissorContext(accountId);
  if (!ctx || ctx.readOnly) return false;
  const r = await bridge.pyJson('POST', '/interno/nuvemshop', ctx, { store_id: row.storeId, access_token: tokenOf(row) });
  return Boolean(r && r.status === 200);
}

// ------------------------------------------------------------------ webhooks
function verifyHmac(rawBody, header) {
  const secret = cfg.clientSecret();
  if (!secret || !rawBody || !header) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(String(header).trim().toLowerCase());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const importTimers = new Map();
/** Vários pedidos seguidos viram uma única importação (espera 20 s). */
function scheduleImport(row, delayMs = 20000) {
  if (!row.accountId) return;
  clearTimeout(importTimers.get(row.storeId));
  importTimers.set(row.storeId, setTimeout(async () => {
    importTimers.delete(row.storeId);
    try {
      const ctx = await emissorContext(row.accountId);
      if (!ctx || ctx.readOnly) return;
      await syncCredentials(row.accountId);
      await bridge.pyJson('POST', '/interno/nuvemshop/importar', ctx, { dias: 2 }, 120000);
    } catch (e) { console.warn('Nuvemshop: importação automática falhou:', e.message); }
  }, delayMs));
}

async function wipeStore(storeId, { keepRow = true } = {}) {
  const row = await prisma.nuvemshopStore.findUnique({ where: { storeId } });
  if (!row) return;
  if (row.accountId) {
    const ctx = await emissorContext(row.accountId).catch(() => null);
    if (ctx) await bridge.pyJson('DELETE', '/interno/nuvemshop', ctx).catch(() => null);
  }
  if (row.accountId) await storeCatalog().dropAppConnection(row.accountId).catch(() => null);
  await prisma.nuvemshopStore.update({ where: { storeId }, data: { tokenEnc: null, status: 'uninstalled', uninstalledAt: new Date(), ...(keepRow ? {} : { storeName: null, storeEmail: null, storeUrl: null }) } });
}

async function handleWebhook(body) {
  const event = String(body?.event || '');
  const storeId = String(body?.store_id ?? '');
  if (!event || !storeId) return { ignored: true };
  if (event === 'order/paid') {
    const row = await prisma.nuvemshopStore.findUnique({ where: { storeId } });
    if (row && row.status === 'linked') {
      await prisma.nuvemshopStore.update({ where: { id: row.id }, data: { lastOrderAt: new Date() } });
      scheduleImport(row);
    }
    return { handled: event };
  }
  if (event === 'app/uninstalled') { await wipeStore(storeId); return { handled: event }; }
  if (event === 'store/redact') {
    await wipeStore(storeId, { keepRow: false });
    await prisma.nuvemshopLgpdRequest.create({ data: { storeId, kind: event, payload: JSON.stringify(body) } });
    return { handled: event };
  }
  if (event === 'customers/redact' || event === 'customers/data_request') {
    await prisma.nuvemshopLgpdRequest.create({ data: { storeId, kind: event, payload: JSON.stringify(body) } });
    return { handled: event };
  }
  return { ignored: true };
}

module.exports = {
  enabled, exchangeCode, handleCallback, entryForAccount, pendingInfo, quickStart, link, unlink, statusForAccount,
  syncCredentials, verifyHmac, handleWebhook, scheduleImport, ensureWebhooks, TOKEN_URL, API
};
