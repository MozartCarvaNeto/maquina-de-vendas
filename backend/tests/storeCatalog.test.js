// Catálogo das lojas: adaptadores (Nuvemshop/Shopify/Woo), sincronização, promoções com confirmação e contexto da IA.
// Rode com:  node tests/storeCatalog.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const ENV = { settingsEncryptionKey: 'a'.repeat(64), nuvemshop: { appId: '1', clientSecret: 's', userAgent: 'TurboNotas (t@x.com)' }, nfe: { secret: 'x' }, superAdminEmails: [] };
const T = { storeConnection: [], storeProduct: [], storeChange: [], nuvemshopStore: [] };
let seq = 0;
const get = (r, k) => r[k];
const matchOne = (r, k, v) => {
  if (k === 'NOT') return !Object.entries(v).every(([kk, vv]) => (vv === null ? r[kk] === null || r[kk] === undefined : r[kk] === vv));
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('in' in v) return v.in.includes(r[k]);
    if ('notIn' in v) return !v.notIn.includes(r[k]);
    return false;
  }
  return get(r, k) === v;
};
const match = (r, where = {}) => Object.entries(where).every(([k, v]) => matchOne(r, k, v));
const flat = (where) => { const o = {}; for (const [k, v] of Object.entries(where)) { if (k.includes('_') && v && typeof v === 'object' && !('in' in v) && !('notIn' in v)) Object.assign(o, v); else o[k] = v; } return o; };
const tbl = (name, defaults = {}) => ({
  findUnique: async ({ where }) => T[name].find((r) => match(r, flat(where))) || null,
  findMany: async ({ where, orderBy, take } = {}) => { let rows = T[name].filter((r) => match(r, where)); if (orderBy?.name) rows = rows.sort((a, b) => a.name.localeCompare(b.name)); return take ? rows.slice(0, take) : rows; },
  create: async ({ data }) => { const r = { id: `i${++seq}`, ...defaults, ...data }; T[name].push(r); return r; },
  update: async ({ where, data }) => { const r = T[name].find((x) => match(x, flat(where))); Object.assign(r, data); return r; },
  upsert: async ({ where, update, create }) => { const r = T[name].find((x) => match(x, flat(where))); if (r) { Object.assign(r, update); return r; } const n = { id: `i${++seq}`, ...defaults, ...create }; T[name].push(n); return n; },
  delete: async ({ where }) => { const i = T[name].findIndex((x) => match(x, flat(where))); const [r] = T[name].splice(i, 1); if (name === 'storeConnection') T.storeProduct = T.storeProduct.filter((p) => p.connectionId !== r.id); return r; },
  deleteMany: async ({ where }) => { const keep = T[name].filter((r) => !match(r, where)); const n = T[name].length - keep.length; T[name] = keep; return { count: n }; }
});
const prisma = {
  storeConnection: tbl('storeConnection', { status: 'active', useForAi: true, source: 'manual', lastProductCount: 0, createdAt: new Date() }),
  storeProduct: tbl('storeProduct', { promoCents: null, active: true }),
  storeChange: tbl('storeChange', { status: 'pending', createdAt: new Date() }),
  nuvemshopStore: tbl('nuvemshopStore')
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === '../../config/db' || req === '../config/db') return prisma;
  if (/config\/env$/.test(req)) return ENV;
  if (req === 'axios') return {};
  return origLoad.call(this, req, ...rest);
};
const svc = require('../src/services/storeCatalog/storeCatalogService');
const H = require('../src/services/storeCatalog/http');
H.config.pauseMs = 0;
const { encrypt } = require('../src/services/crypto/settingsCrypto');

const realFetch = global.fetch;
let calls = [];
const respond = (json, status = 200) => ({ ok: status < 400, status, headers: new Headers(), json: async () => json });
const setFetch = (fn) => { global.fetch = async (url, opts = {}) => { calls.push({ url: String(url), opts, body: opts.body ? JSON.parse(opts.body) : null }); return fn(String(url), opts); }; };
const reset = () => { for (const k of Object.keys(T)) T[k].length = 0; calls = []; svc._aiCache.clear(); };

const nsProducts = [
  { id: 11, name: { pt: 'Labret Titânio' }, description: { pt: '<p>Joia em titânio</p>' }, canonical_url: 'https://loja/labret', published: true, images: [{ src: 'img1' }], variants: [{ id: 111, price: '80.00', promotional_price: null, stock: 5, sku: 'LAB1' }] },
  { id: 12, name: { pt: 'Argola Aço' }, description: { pt: '' }, published: true, images: [], variants: [{ id: 121, price: '50.00', promotional_price: '40.00', stock: 0, sku: 'ARG1' }] }
];

test('parseMoney entende formatos brasileiros', () => {
  assert.equal(svc.parseMoney('59,90'), 5990); assert.equal(svc.parseMoney('1.299,90'), 129990);
  assert.equal(svc.parseMoney('R$ 59.90'), 5990); assert.ok(Number.isNaN(svc.parseMoney('abc')));
});

test('Nuvemshop: conecta com token manual, sincroniza e normaliza preço/promoção/estoque', async () => {
  reset();
  setFetch((url) => (url.includes('page=1') || url.includes('per_page=1') ? respond(nsProducts) : respond([], 404)));
  const conn = await svc.connect('A1', 'nuvemshop', { storeId: '777', accessToken: 'tok' });
  assert.equal(conn.productCount, 2);
  const stored = T.storeConnection[0];
  assert.ok(stored.credsEnc && !stored.credsEnc.includes('tok'));
  assert.match(calls[0].opts.headers.Authentication, /^bearer tok$/);
  const argola = T.storeProduct.find((p) => p.name === 'Argola Aço');
  assert.deepEqual([argola.priceCents, argola.promoCents, argola.stock], [5000, 4000, 0]);
  assert.equal(T.storeProduct.find((p) => p.name === 'Labret Titânio').description, 'Joia em titânio');
});

test('sync remove do catálogo o que sumiu da loja', async () => {
  reset();
  setFetch(() => respond(nsProducts));
  const conn = await svc.connect('A1', 'nuvemshop', { storeId: '777', accessToken: 'tok' });
  setFetch(() => respond([nsProducts[0]]));
  await svc.sync('A1', conn.id);
  assert.equal(T.storeProduct.length, 1);
});

test('erro de acesso marca a conexão e explica', async () => {
  reset();
  setFetch(() => respond({}, 401));
  await assert.rejects(svc.connect('A1', 'nuvemshop', { storeId: '1', accessToken: 'x' }), /recusou o acesso/);
  await assert.rejects(svc.connect('A1', 'nuvemshop', { storeId: 'abc', accessToken: 'x' }), /ID da loja/);
  await assert.rejects(svc.connect('A1', 'tray', {}), /não suportada/);
});

test('promoção: só propõe; a loja só é alterada ao confirmar; dá para reverter', async () => {
  reset();
  setFetch(() => respond(nsProducts));
  const conn = await svc.connect('A1', 'nuvemshop', { storeId: '777', accessToken: 'tok' });
  const lab = T.storeProduct.find((p) => p.name === 'Labret Titânio');
  calls = [];
  const [ch] = await svc.proposePrices('A1', 'M1', [{ productId: lab.id, percent: 25 }]);
  assert.equal(JSON.parse(ch.after).promoCents, 6000);
  assert.equal(calls.length, 0, 'propor não pode falar com a loja');
  assert.equal(lab.promoCents, null);
  setFetch(() => respond({}));
  const done = await svc.applyChange('A1', ch.id);
  assert.equal(done.status, 'applied');
  const put = calls.find((c) => c.opts.method === 'PUT');
  assert.match(put.url, /\/products\/11\/variants\/111$/);
  assert.deepEqual(put.body, { price: '80.00', promotional_price: '60.00' });
  assert.equal(lab.promoCents, 6000);
  await assert.rejects(svc.applyChange('A1', ch.id), /já foi tratada/);
  const back = await svc.applyChange('A1', ch.id, { revert: true });
  assert.equal(back.status, 'reverted');
  assert.equal(lab.promoCents, null);
  assert.equal(calls.filter((c) => c.opts.method === 'PUT').pop().body.promotional_price, null);
  void conn;
});

test('promoção inválida e de outra conta são recusadas', async () => {
  reset();
  setFetch(() => respond(nsProducts));
  await svc.connect('A1', 'nuvemshop', { storeId: '777', accessToken: 'tok' });
  const lab = T.storeProduct.find((p) => p.name === 'Labret Titânio');
  await assert.rejects(svc.proposePrices('A1', 'M1', [{ productId: lab.id, promoPrice: '90,00' }]), /menor que o preço normal/);
  await assert.rejects(svc.proposePrices('A1', 'M1', [{ productId: lab.id, percent: 100 }]), /entre 1 e 99/);
  await assert.rejects(svc.proposePrices('OUTRA', 'M1', [{ productId: lab.id, percent: 10 }]), /não encontrado/);
  assert.equal(T.storeChange.length, 0);
});

test('falha na loja não perde a alteração: fica "failed" com o motivo', async () => {
  reset();
  setFetch(() => respond(nsProducts));
  await svc.connect('A1', 'nuvemshop', { storeId: '777', accessToken: 'tok' });
  const lab = T.storeProduct.find((p) => p.name === 'Labret Titânio');
  const [ch] = await svc.proposePrices('A1', 'M1', [{ productId: lab.id, percent: 10 }]);
  setFetch(() => respond({ message: 'x' }, 500));
  await assert.rejects(svc.applyChange('A1', ch.id));
  assert.equal(T.storeChange[0].status, 'failed');
  assert.equal(lab.promoCents, null);
});

test('Shopify: usa GraphQL, compareAtPrice vira preço normal e promoção grava price+compareAt', async () => {
  reset();
  const node = { id: 'gid://shopify/Product/1', title: 'Piercing', descriptionHtml: '<b>Lindo</b>', status: 'ACTIVE', totalInventory: 3, onlineStoreUrl: 'https://s/p', featuredImage: { url: 'i' }, variants: { edges: [{ node: { id: 'gid://shopify/ProductVariant/9', price: '70.00', compareAtPrice: '100.00', sku: 'P1' } }] } };
  setFetch((url, o) => { const b = JSON.parse(o.body); return b.query.includes('productVariantsBulkUpdate') ? respond({ data: { productVariantsBulkUpdate: { userErrors: [] } } }) : respond({ data: { shop: { name: 'x' }, products: { edges: [{ node }], pageInfo: { hasNextPage: false } } } }); });
  await svc.connect('A1', 'shopify', { shop: 'https://Minha-Loja.myshopify.com/', accessToken: 'shpat' });
  assert.match(calls[0].url, /^https:\/\/minha-loja\.myshopify\.com\/admin\/api\/[\d-]+\/graphql\.json$/);
  assert.equal(calls[0].opts.headers['X-Shopify-Access-Token'], 'shpat');
  const p = T.storeProduct[0];
  assert.deepEqual([p.priceCents, p.promoCents], [10000, 7000]);
  const [ch] = await svc.proposePrices('A1', 'M1', [{ productId: p.id, clear: true }]);
  calls = [];
  await svc.applyChange('A1', ch.id);
  assert.deepEqual(calls[0].body.variables.v[0], { id: 'gid://shopify/ProductVariant/9', price: '100.00', compareAtPrice: null });
  await assert.rejects(svc.connect('A1', 'shopify', { shop: 'evil.com', accessToken: 'x' }), /myshopify\.com/);
});

test('WooCommerce: exige https, usa Basic, grava sale_price; variável não é alterado', async () => {
  reset();
  const list = [{ id: 5, name: 'Camiseta', type: 'simple', regular_price: '60.00', sale_price: '', price: '60.00', status: 'publish', manage_stock: true, stock_quantity: 4, permalink: 'https://w/c', images: [] },
                { id: 6, name: 'Tênis', type: 'variable', regular_price: '', price: '200', status: 'publish', images: [] }];
  setFetch(() => respond(list));
  await assert.rejects(svc.connect('A1', 'woocommerce', { url: 'http://w.com', consumerKey: 'a', consumerSecret: 'b' }), /https/);
  await assert.rejects(svc.connect('A1', 'woocommerce', { url: 'https://localhost', consumerKey: 'a', consumerSecret: 'b' }), /locais/);
  await svc.connect('A1', 'woocommerce', { url: 'w.com', consumerKey: 'ck', consumerSecret: 'cs' });
  assert.equal(calls[0].opts.headers.Authorization, `Basic ${Buffer.from('ck:cs').toString('base64')}`);
  const cam = T.storeProduct.find((p) => p.name === 'Camiseta');
  const [ch] = await svc.proposePrices('A1', 'M1', [{ productId: cam.id, promoPrice: '49,90' }]);
  setFetch(() => respond({}));
  calls = [];
  await svc.applyChange('A1', ch.id);
  assert.deepEqual(calls[0].body, { regular_price: '60.00', sale_price: '49.90' });
  const tenis = T.storeProduct.find((p) => p.name === 'Tênis');
  const [ch2] = await svc.proposePrices('A1', 'M1', [{ productId: tenis.id, percent: 10 }]);
  await assert.rejects(svc.applyChange('A1', ch2.id), /variável/);
});

test('criar produto: proposta, confirmação e entrada no catálogo (como rascunho)', async () => {
  reset();
  setFetch(() => respond(nsProducts));
  const conn = await svc.connect('A1', 'nuvemshop', { storeId: '777', accessToken: 'tok' });
  const ch = await svc.proposeCreate('A1', 'M1', { connectionId: conn.id, name: 'Kit Cuidados', description: 'Soro', price: '29,90' });
  assert.equal(calls.filter((c) => c.opts.method === 'POST').length, 0);
  setFetch(() => respond({ id: 99, name: { pt: 'Kit Cuidados' }, description: { pt: 'Soro' }, published: false, images: [], variants: [{ id: 990, price: '29.90' }] }));
  calls = [];
  await svc.applyChange('A1', ch.id);
  assert.equal(calls[0].body.published, false);
  assert.ok(T.storeProduct.find((p) => p.externalId === '99'));
});

test('IA: traz produtos relevantes, promoções e avisa falta de estoque; vazio sem loja; respeita useForAi', async () => {
  reset();
  assert.equal(await svc.aiContext('A1', 'labret'), '');
  setFetch(() => respond(nsProducts));
  const conn = await svc.connect('A1', 'nuvemshop', { storeId: '777', accessToken: 'tok' });
  svc._aiCache.clear();
  const ctx = await svc.aiContext('A1', 'quero um labret de titânio');
  assert.match(ctx, /Labret Titânio — preço R\$ 80,00 — estoque: 5/);
  assert.match(ctx, /PROMOÇÃO: de R\$ 50,00 por R\$ 40,00 — SEM ESTOQUE/);
  assert.match(ctx, /link: https:\/\/loja\/labret/);
  await svc.setUseForAi('A1', conn.id, false);
  assert.equal(await svc.aiContext('A1', 'labret'), '');
  assert.equal(await svc.aiContext('OUTRA', 'labret'), '');
});

test('Nuvemshop pelo app: usa o token do app e exige permissão de produtos', async () => {
  reset();
  T.nuvemshopStore.push({ id: 'n1', storeId: '555', accountId: 'A9', status: 'linked', storeName: 'Minha Loja', tokenEnc: encrypt('apptok'), scope: 'read_orders' });
  const conns = await svc.listConnections('A9');
  assert.equal(conns[0].source, 'app');
  setFetch(() => respond(nsProducts));
  await assert.rejects(svc.sync('A9', conns[0].id), /permissão para ler produtos/);
  T.nuvemshopStore[0].scope = 'read_orders,read_products,write_products';
  await svc.sync('A9', conns[0].id);
  assert.match(calls[0].url, /\/v1\/555\/products/);
  assert.equal(calls[0].opts.headers.Authentication, 'bearer apptok');
  await svc.dropAppConnection('A9');
  assert.equal(T.storeConnection.length, 0);
  assert.equal(T.storeProduct.length, 0);
});

test('isolamento: uma conta não mexe na conexão de outra', async () => {
  reset();
  setFetch(() => respond(nsProducts));
  const conn = await svc.connect('A1', 'nuvemshop', { storeId: '777', accessToken: 'tok' });
  await assert.rejects(svc.sync('A2', conn.id), /não encontrada/);
  await assert.rejects(svc.disconnect('A2', conn.id), /não encontrada/);
});

test.after(() => { global.fetch = realFetch; });
