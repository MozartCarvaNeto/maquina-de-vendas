// WooCommerce REST v3: /wp-json/wc/v3/products (Basic com consumer key/secret, só por HTTPS).
// Produtos simples: regular_price + sale_price. Produtos variáveis são importados mas o preço deles não é alterado aqui.
const H = require('../http');
const { assertSafeUrl } = require('../../ai/voice/catalogService');

const MAX_PAGES = 40;

const auth = (c) => ({ Authorization: `Basic ${Buffer.from(`${c.consumerKey}:${c.consumerSecret}`).toString('base64')}` });
const call = (c, path, opts = {}) => H.request(`${c.url}/wp-json/wc/v3${path}`, { platform: 'o WooCommerce', headers: auth(c), ...opts });

function normalize(p) {
  const regular = H.toCents(p.regular_price) || H.toCents(p.price) || 0;
  const sale = H.toCents(p.sale_price);
  return {
    externalId: String(p.id), variantId: p.type === 'variable' ? 'variable' : null,
    name: p.name || 'Produto', description: H.stripHtml(p.short_description || p.description).slice(0, 1200), sku: p.sku || null,
    priceCents: regular, promoCents: sale && regular && sale < regular ? sale : null,
    stock: p.manage_stock && p.stock_quantity !== null ? Number(p.stock_quantity) : p.stock_status === 'outofstock' ? 0 : null,
    url: p.permalink || null, imageUrl: (p.images || [])[0]?.src || null, active: p.status === 'publish'
  };
}

module.exports = {
  label: 'WooCommerce',
  parseCreds(input) {
    let raw = String(input.url || '').trim();
    if (raw && !/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
    const u = assertSafeUrl(raw);
    if (u.protocol !== 'https:') throw H.fail(400, 'O endereço da loja precisa ser https:// (as chaves não podem trafegar sem criptografia).');
    const consumerKey = String(input.consumerKey || '').trim();
    const consumerSecret = String(input.consumerSecret || '').trim();
    if (!consumerKey || !consumerSecret) throw H.fail(400, 'Informe a consumer key e o consumer secret (WooCommerce > Configurações > Avançado > API REST, com permissão de leitura/escrita).');
    return { url: u.origin, consumerKey, consumerSecret };
  },
  async validate(c) { await call(c, '/products?per_page=1'); },
  async listProducts(c) {
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { json } = await call(c, `/products?per_page=100&page=${page}&status=publish`);
      const list = Array.isArray(json) ? json : [];
      out.push(...list.map(normalize));
      if (list.length < 100) break;
    }
    return out;
  },
  async updatePrice(c, product, { priceCents, promoCents }) {
    if (product.variantId === 'variable') throw H.fail(400, 'Produto variável: altere o preço das variações direto no painel do WooCommerce.');
    await call(c, `/products/${product.externalId}`, { method: 'PUT', body: { regular_price: H.fromCents(priceCents), sale_price: promoCents ? H.fromCents(promoCents) : '' } });
  },
  async createProduct(c, { name, description, priceCents }) {
    const { json } = await call(c, '/products', { method: 'POST', body: { name, description: description || '', regular_price: H.fromCents(priceCents), status: 'draft', type: 'simple' } });
    return normalize(json);
  }
};
