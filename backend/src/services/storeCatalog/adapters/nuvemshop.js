// Nuvemshop: GET/PUT/POST https://api.nuvemshop.com.br/v1/{loja}/products  (token do app TurboNotas ou token manual).
// Preço normal = variants[0].price; promoção = variants[0].promotional_price. Limite: 2 requisições por segundo.
const env = require('../../../config/env');
const H = require('../http');

const API = 'https://api.nuvemshop.com.br/v1';
const MAX_PAGES = 40; // 40 x 100 = 4.000 produtos

const headers = (c) => ({ Authentication: `bearer ${c.accessToken}`, 'User-Agent': env.nuvemshop.userAgent });
const base = (c) => `${API}/${c.storeId}`;
const call = (c, path, opts = {}) => H.request(`${base(c)}${path}`, { platform: 'a Nuvemshop', headers: headers(c), ...opts });

function normalize(p) {
  const v = (p.variants || [])[0] || {};
  const price = H.toCents(v.price);
  const promo = H.toCents(v.promotional_price);
  return {
    externalId: String(p.id), variantId: v.id ? String(v.id) : null,
    name: H.pick(p.name) || 'Produto', description: H.stripHtml(H.pick(p.description)).slice(0, 1200),
    sku: v.sku || null, priceCents: price || 0, promoCents: promo && price && promo < price ? promo : null,
    stock: v.stock === null || v.stock === undefined ? null : Number(v.stock),
    url: p.canonical_url || null, imageUrl: (p.images || [])[0]?.src || null, active: p.published !== false
  };
}

module.exports = {
  label: 'Nuvemshop',
  parseCreds(input) {
    const storeId = String(input.storeId || '').trim();
    const accessToken = String(input.accessToken || '').trim();
    if (!/^\d+$/.test(storeId) || !accessToken) throw H.fail(400, 'Informe o ID da loja (só números) e o token de acesso da Nuvemshop.');
    return { storeId, accessToken };
  },
  async validate(c) { await call(c, '/products?per_page=1'); },
  async listProducts(c) {
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { json } = await call(c, `/products?per_page=100&page=${page}`).catch((e) => {
        if (e.status === 404 && page > 1) return { json: [] }; // a Nuvemshop responde 404 depois da última página
        throw e;
      });
      const list = Array.isArray(json) ? json : [];
      out.push(...list.map(normalize));
      if (list.length < 100) break;
      await H.sleep(H.config.pauseMs);
    }
    return out;
  },
  async updatePrice(c, product, { priceCents, promoCents }) {
    if (!product.variantId) throw H.fail(400, 'Este produto não tem variação editável.');
    await call(c, `/products/${product.externalId}/variants/${product.variantId}`, {
      method: 'PUT', body: { price: H.fromCents(priceCents), promotional_price: promoCents ? H.fromCents(promoCents) : null }
    });
  },
  async createProduct(c, { name, description, priceCents }) {
    const { json } = await call(c, '/products', {
      method: 'POST', body: { name: { pt: name }, description: { pt: description || '' }, variants: [{ price: H.fromCents(priceCents) }], published: false }
    });
    return normalize(json);
  }
};
