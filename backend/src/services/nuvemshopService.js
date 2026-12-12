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
const { isPlatformAdminEmail } = require('./accessService');
const storeCatalog = () => require('./storeCatalog/storeCatalogService');

const TOKEN_URL = 'https://www.tiendanube.com/apps/authorize/token';
const API = 'https://api.nuvemshop.com.br/v1';
const LINK_TTL = 30 * 60;
const WEBHOOK_EVENTS = ['order/paid', 'app/uninstalled'];
const fail = (status, message) => Object.assign(new Error(message), { status });

const enabled = () => Boolean(env.nuvemshop.appId && env.nuvemshop.clientSecret && env.nfe.secret);

// ------------------------------------------------------------------ chamadas à Nuvemshop
async function nsFetch(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { 'User-Agent': env.nuvemshop.userAgent, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  let json = null;
  try { json = await res.json(); } catch { /* sem corpo */ }
  return { ok: res.ok, status: res.status, json };
}

async function exchangeCode(code) {
  const r = await nsFetch(TOKEN_URL, {
    method: 'POST',
    body: JSON.stringify({ client_id: env.nuvemshop.appId, client_secret: env.nuvemshop.clientSecret, grant_type: 'authorization_code', code })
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

async function pendingInfo(t) {
  const p = readLinkToken(t);
  const row = await prisma.nuvemshopStore.findUnique({ where: { id: p.s } });
  if (!row || row.status === 'uninstalled') throw fail(404, 'Loja não encontrada ou app desinstalado. Instale o app de novo.');
  return { storeName: row.storeName || `Loja ${row.storeId}`, storeUrl: row.storeUrl, linked: Boolean(row.accountId) };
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
  if (!env.nuvemshop.clientSecret || !rawBody || !header) return false;
  const expected = crypto.createHmac('sha256', env.nuvemshop.clientSecret).update(rawBody).digest('hex');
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
  enabled, exchangeCode, handleCallback, entryForAccount, pendingInfo, link, unlink, statusForAccount,
  syncCredentials, verifyHmac, handleWebhook, scheduleImport, ensureWebhooks, TOKEN_URL, API
};
