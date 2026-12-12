// backend/src/services/storeCatalog/storeCatalogService.js
//
// Catálogo das lojas do cliente (Nuvemshop, Shopify, WooCommerce):
//  - sincroniza produtos/preços/estoque para o banco;
//  - entrega à IA (WhatsApp e voz) os produtos certos para cada conversa;
//  - propõe promoções/produtos novos e SÓ envia para a loja depois da confirmação do dono/admin.
const prisma = require('../../config/db');
const { encrypt, decrypt } = require('../crypto/settingsCrypto');
const adapters = require('./adapters');
const { fail, config: httpConfig } = require('./http');
const { tokens } = require('../ai/voice/catalogService');

const brl = (cents) => `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;
const adapterOf = (platform) => {
  const a = adapters[platform];
  if (!a) throw fail(400, 'Plataforma não suportada. Use nuvemshop, shopify ou woocommerce.');
  return a;
};

// ------------------------------------------------------------------ credenciais
/** Credenciais da loja. Nuvemshop instalada pelo app usa o token do app (precisa da permissão de produtos). */
async function credsFor(conn) {
  if (conn.credsEnc) return JSON.parse(decrypt(conn.credsEnc));
  if (conn.platform === 'nuvemshop' && conn.source === 'app') {
    const st = await prisma.nuvemshopStore.findUnique({ where: { accountId: conn.accountId } });
    if (!st || st.status !== 'linked' || !st.tokenEnc) throw fail(400, 'A loja Nuvemshop não está mais vinculada ao app TurboNotas.');
    if (!String(st.scope || '').includes('read_products')) {
      throw fail(400, 'O app TurboNotas ainda não tem permissão para ler produtos nesta loja. Abra o app pelo painel da Nuvemshop e autorize de novo (ou conecte com um token manual).');
    }
    return { storeId: st.storeId, accessToken: decrypt(st.tokenEnc) };
  }
  throw fail(400, 'Conexão sem credenciais. Conecte a loja de novo.');
}

/** Cria (se preciso) a conexão da Nuvemshop vinda do app, sem pedir chaves. */
async function ensureAppConnection(accountId) {
  const st = await prisma.nuvemshopStore.findUnique({ where: { accountId } });
  if (!st || st.status !== 'linked') return null;
  const existing = await prisma.storeConnection.findUnique({ where: { accountId_platform: { accountId, platform: 'nuvemshop' } } });
  if (existing) return existing;
  return prisma.storeConnection.create({ data: { accountId, platform: 'nuvemshop', label: st.storeName, source: 'app' } });
}

async function dropAppConnection(accountId) {
  const c = await prisma.storeConnection.findUnique({ where: { accountId_platform: { accountId, platform: 'nuvemshop' } } });
  if (c && c.source === 'app') await prisma.storeConnection.delete({ where: { id: c.id } });
}

const publicConn = (c) => ({
  id: c.id, platform: c.platform, label: c.label, source: c.source, status: c.status, useForAi: c.useForAi,
  lastSyncAt: c.lastSyncAt, productCount: c.lastProductCount, lastError: c.lastError
});

async function listConnections(accountId) {
  await ensureAppConnection(accountId).catch(() => null);
  const rows = await prisma.storeConnection.findMany({ where: { accountId }, orderBy: { createdAt: 'asc' } });
  return rows.map(publicConn);
}

async function ownConnection(accountId, id) {
  const c = await prisma.storeConnection.findUnique({ where: { id } });
  if (!c || c.accountId !== accountId) throw fail(404, 'Conexão não encontrada.');
  return c;
}

async function connect(accountId, platform, input) {
  const a = adapterOf(platform);
  const creds = a.parseCreds(input || {});
  await a.validate(creds);
  const data = { label: String(input.label || '').trim() || a.label, source: 'manual', credsEnc: encrypt(JSON.stringify(creds)), status: 'active', lastError: null };
  const conn = await prisma.storeConnection.upsert({
    where: { accountId_platform: { accountId, platform } }, update: data, create: { accountId, platform, ...data }
  });
  await sync(accountId, conn.id).catch(() => null); // a conexão vale mesmo que a 1ª sincronização falhe (o erro fica registrado)
  return publicConn(await prisma.storeConnection.findUnique({ where: { id: conn.id } }));
}

async function disconnect(accountId, id) {
  const c = await ownConnection(accountId, id);
  await prisma.storeProduct.deleteMany({ where: { connectionId: c.id } });
  await prisma.storeConnection.delete({ where: { id: c.id } });
  aiCache.delete(accountId);
  return { ok: true };
}

async function setUseForAi(accountId, id, useForAi) {
  const c = await ownConnection(accountId, id);
  aiCache.delete(accountId);
  return publicConn(await prisma.storeConnection.update({ where: { id: c.id }, data: { useForAi: Boolean(useForAi) } }));
}

// ------------------------------------------------------------------ sincronização
const running = new Set();
async function sync(accountId, id) {
  const conn = await ownConnection(accountId, id);
  if (running.has(conn.id)) throw fail(409, 'Já existe uma sincronização desta loja em andamento.');
  running.add(conn.id);
  try {
    const a = adapterOf(conn.platform);
    let items;
    try {
      items = await a.listProducts(await credsFor(conn));
    } catch (e) {
      await prisma.storeConnection.update({ where: { id: conn.id }, data: { status: 'error', lastError: String(e.message).slice(0, 300) } });
      throw e;
    }
    const seen = new Set();
    for (const it of items) {
      seen.add(it.externalId);
      const data = { ...it, accountId, connectionId: conn.id, syncedAt: new Date() };
      await prisma.storeProduct.upsert({ where: { connectionId_externalId: { connectionId: conn.id, externalId: it.externalId } }, update: data, create: data });
    }
    // sumiu da loja -> sai do catálogo (a IA não deve oferecer o que não existe mais)
    await prisma.storeProduct.deleteMany({ where: { connectionId: conn.id, externalId: { notIn: [...seen] } } });
    aiCache.delete(accountId);
    return publicConn(await prisma.storeConnection.update({
      where: { id: conn.id }, data: { status: 'active', lastError: null, lastSyncAt: new Date(), lastProductCount: items.length }
    }));
  } finally { running.delete(conn.id); }
}

// ------------------------------------------------------------------ consulta (tela)
async function searchProducts(accountId, { q = '', connectionId, onlyPromo = false, page = 1, pageSize = 30 } = {}) {
  const where = { accountId, ...(connectionId ? { connectionId } : {}), ...(onlyPromo ? { NOT: { promoCents: null } } : {}) };
  let rows = await prisma.storeProduct.findMany({ where, orderBy: { name: 'asc' } });
  const wanted = tokens(q);
  if (wanted.length) rows = rows.filter((p) => { const hay = new Set(tokens(`${p.name} ${p.sku || ''}`)); return wanted.every((w) => [...hay].some((h) => h.includes(w))); });
  const total = rows.length;
  const size = Math.min(Math.max(Number(pageSize) || 30, 1), 100);
  const start = (Math.max(Number(page) || 1, 1) - 1) * size;
  return { total, products: rows.slice(start, start + size) };
}

// ------------------------------------------------------------------ propostas e confirmação
const parseMoney = (v) => {
  const n = Number(String(v ?? '').replace(/[R$\s]/g, '').replace(/\./g, (m, off, str) => (str.includes(',') ? '' : m)).replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};

/**
 * items: [{ productId, promoPrice?, percent?, clear? }]  (percent = desconto sobre o preço normal; clear = encerrar promoção)
 * Cria propostas "pending"; nada vai à loja ainda.
 */
async function proposePrices(accountId, memberId, items) {
  if (!Array.isArray(items) || !items.length) throw fail(400, 'Escolha ao menos um produto.');
  if (items.length > 200) throw fail(400, 'Máximo de 200 produtos por vez.');
  const out = [];
  for (const it of items) {
    const p = await prisma.storeProduct.findUnique({ where: { id: String(it.productId || '') } });
    if (!p || p.accountId !== accountId) throw fail(404, 'Produto não encontrado.');
    let promoCents;
    if (it.clear) promoCents = null;
    else if (it.percent !== undefined && it.percent !== null && it.percent !== '') {
      const pc = Number(it.percent);
      if (!(pc > 0 && pc < 100)) throw fail(400, `Desconto inválido em "${p.name}": use um percentual entre 1 e 99.`);
      promoCents = Math.round(p.priceCents * (1 - pc / 100));
    } else promoCents = parseMoney(it.promoPrice);
    if (promoCents !== null && (!Number.isInteger(promoCents) || promoCents <= 0 || promoCents >= p.priceCents)) {
      throw fail(400, `O preço promocional de "${p.name}" precisa ser maior que zero e menor que o preço normal (${brl(p.priceCents)}).`);
    }
    out.push(await prisma.storeChange.create({
      data: {
        accountId, connectionId: p.connectionId, kind: 'price', productId: p.id, productName: p.name, createdBy: memberId || null,
        before: JSON.stringify({ priceCents: p.priceCents, promoCents: p.promoCents ?? null }),
        after: JSON.stringify({ priceCents: p.priceCents, promoCents })
      }
    }));
  }
  return out;
}

async function proposeCreate(accountId, memberId, { connectionId, name, description, price }) {
  const conn = await ownConnection(accountId, connectionId);
  const cleanName = String(name || '').trim();
  const cents = parseMoney(price);
  if (cleanName.length < 2) throw fail(400, 'Informe o nome do produto.');
  if (!Number.isInteger(cents) || cents <= 0) throw fail(400, 'Informe um preço válido.');
  return prisma.storeChange.create({
    data: {
      accountId, connectionId: conn.id, kind: 'create', productName: cleanName.slice(0, 200), createdBy: memberId || null,
      after: JSON.stringify({ name: cleanName.slice(0, 200), description: String(description || '').slice(0, 2000), priceCents: cents })
    }
  });
}

async function ownChange(accountId, id) {
  const ch = await prisma.storeChange.findUnique({ where: { id } });
  if (!ch || ch.accountId !== accountId) throw fail(404, 'Alteração não encontrada.');
  return ch;
}

/** Envia a alteração à loja. Produtos novos entram como RASCUNHO/não publicados: você publica na loja. */
async function applyChange(accountId, id, { revert = false } = {}) {
  const ch = await ownChange(accountId, id);
  if (!revert && ch.status !== 'pending') throw fail(409, 'Esta alteração já foi tratada.');
  if (revert && !(ch.status === 'applied' && ch.kind === 'price')) throw fail(409, 'Só dá para reverter alterações de preço já aplicadas.');
  const conn = await ownConnection(accountId, ch.connectionId);
  const a = adapterOf(conn.platform);
  try {
    const creds = await credsFor(conn);
    if (ch.kind === 'price') {
      const p = await prisma.storeProduct.findUnique({ where: { id: ch.productId } });
      if (!p) throw fail(404, 'O produto não existe mais no catálogo. Sincronize a loja.');
      const target = JSON.parse(revert ? ch.before : ch.after);
      await a.updatePrice(creds, p, target);
      await prisma.storeProduct.update({ where: { id: p.id }, data: { priceCents: target.priceCents, promoCents: target.promoCents ?? null } });
    } else {
      const made = await a.createProduct(creds, JSON.parse(ch.after));
      await prisma.storeProduct.create({ data: { ...made, accountId, connectionId: conn.id } });
    }
  } catch (e) {
    await prisma.storeChange.update({ where: { id: ch.id }, data: { status: 'failed', error: String(e.message).slice(0, 300) } });
    throw e;
  }
  aiCache.delete(accountId);
  return prisma.storeChange.update({ where: { id: ch.id }, data: { status: revert ? 'reverted' : 'applied', error: null, appliedAt: new Date() } });
}

async function applyMany(accountId, ids) {
  const results = [];
  for (const id of ids.slice(0, 200)) {
    try { results.push({ id, ok: true, status: (await applyChange(accountId, id)).status }); }
    catch (e) { results.push({ id, ok: false, error: e.message }); }
    await new Promise((r) => setTimeout(r, httpConfig.pauseMs)); // respeita o limite de requisições das lojas
  }
  return results;
}

async function rejectChange(accountId, id) {
  const ch = await ownChange(accountId, id);
  if (ch.status !== 'pending') throw fail(409, 'Esta alteração já foi tratada.');
  return prisma.storeChange.update({ where: { id: ch.id }, data: { status: 'rejected' } });
}

async function listChanges(accountId, status) {
  const rows = await prisma.storeChange.findMany({ where: { accountId, ...(status ? { status } : {}) }, orderBy: { createdAt: 'desc' }, take: 200 });
  return rows.map((r) => ({ ...r, before: r.before ? JSON.parse(r.before) : null, after: JSON.parse(r.after) }));
}

// ------------------------------------------------------------------ IA
const aiCache = new Map(); // accountId -> { at, lines }
const AI_TTL_MS = 60 * 1000;

function productLine(p) {
  const parts = [`Produto: ${p.name}`];
  if (p.promoCents) parts.push(`PROMOÇÃO: de ${brl(p.priceCents)} por ${brl(p.promoCents)}`);
  else if (p.priceCents) parts.push(`preço ${brl(p.priceCents)}`);
  if (p.stock === 0) parts.push('SEM ESTOQUE no momento');
  else if (p.stock !== null && p.stock !== undefined) parts.push(`estoque: ${p.stock}`);
  if (p.sku) parts.push(`código ${p.sku}`);
  if (p.description) parts.push(p.description.slice(0, 220));
  if (p.url) parts.push(`link: ${p.url}`);
  return parts.join(' — ');
}

async function loadLines(accountId) {
  const hit = aiCache.get(accountId);
  if (hit && Date.now() - hit.at < AI_TTL_MS) return hit.lines;
  const conns = await prisma.storeConnection.findMany({ where: { accountId, useForAi: true, status: 'active' } });
  let lines = [];
  if (conns.length) {
    const products = await prisma.storeProduct.findMany({ where: { accountId, connectionId: { in: conns.map((c) => c.id) }, active: true }, orderBy: { name: 'asc' }, take: 3000 });
    lines = products.map((p) => ({ text: productLine(p), tokens: new Set(tokens(`${p.name} ${p.sku || ''} ${p.description || ''}`)), nameTokens: new Set(tokens(p.name)), promo: Boolean(p.promoCents) }));
  }
  aiCache.set(accountId, { at: Date.now(), lines });
  return lines;
}

/** Trecho de catálogo da loja para o prompt da IA (vazio se a conta não tem loja conectada). Nunca derruba o atendimento. */
async function aiContext(accountId, query) {
  try {
    const lines = await loadLines(accountId);
    if (!lines.length) return '';
    const wanted = tokens(query);
    const scored = lines
      .map((l) => { let s = 0; for (const w of wanted) { if (l.nameTokens.has(w)) s += 3; else if (l.tokens.has(w)) s += 1; } return { l, s }; })
      .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 8).map((x) => x.l);
    const promos = lines.filter((l) => l.promo && !scored.includes(l)).slice(0, scored.length ? 2 : 5);
    let out = '';
    for (const l of [...scored, ...promos]) { if (out.length + l.text.length > 4000) break; out += `- ${l.text}\n`; }
    return out.trim();
  } catch (e) {
    console.warn('Catálogo da loja indisponível para a IA:', e.message);
    return '';
  }
}

/** Sincroniza lojas com mais de `maxAgeMs` sem atualizar (chamado pelo job). */
async function syncStale({ maxAgeMs = 3 * 3600 * 1000, skipAccountIds = [] } = {}) {
  const limit = new Date(Date.now() - maxAgeMs);
  const conns = await prisma.storeConnection.findMany({ where: { status: { in: ['active', 'error'] }, OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: limit } }], accountId: { notIn: skipAccountIds } } });
  let ok = 0;
  for (const c of conns) {
    try { await sync(c.accountId, c.id); ok += 1; } catch (e) { console.warn(`Sincronização da loja ${c.platform} (${c.accountId}) falhou: ${e.message}`); }
  }
  return { tried: conns.length, ok };
}

module.exports = {
  listConnections, connect, disconnect, setUseForAi, sync, searchProducts, proposePrices, proposeCreate, applyChange, applyMany,
  rejectChange, listChanges, aiContext, syncStale, ensureAppConnection, dropAppConnection, productLine, parseMoney, _aiCache: aiCache
};
