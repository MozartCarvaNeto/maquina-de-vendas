// Shopify: Admin GraphQL (a REST de produtos é legada). Preço: price = valor de venda; compareAtPrice = preço "de".
// Normalizamos: priceCents = preço normal, promoCents = valor promocional (quando compareAtPrice > price).
const H = require('../http');

const VERSION = '2026-07';
const MAX_PAGES = 40;

function endpoint(c) {
  return `https://${c.shop}/admin/api/${c.version || VERSION}/graphql.json`;
}
async function gql(c, query, variables = {}) {
  const { json } = await H.request(endpoint(c), {
    method: 'POST', platform: 'a Shopify', headers: { 'X-Shopify-Access-Token': c.accessToken }, body: { query, variables }
  });
  if (json?.errors) throw H.fail(400, `A Shopify recusou a consulta: ${JSON.stringify(json.errors).slice(0, 220)}`);
  return json?.data || {};
}
const userErrors = (errs) => {
  if (errs && errs.length) throw H.fail(400, `A Shopify não aceitou: ${errs.map((e) => e.message).join('; ').slice(0, 220)}`);
};

function normalize(n) {
  const v = n.variants?.edges?.[0]?.node || {};
  const price = H.toCents(v.price) || 0;
  const compare = H.toCents(v.compareAtPrice);
  const onSale = compare && compare > price;
  return {
    externalId: n.id, variantId: v.id || null, name: n.title || 'Produto',
    description: H.stripHtml(n.descriptionHtml).slice(0, 1200), sku: v.sku || null,
    priceCents: onSale ? compare : price, promoCents: onSale ? price : null,
    stock: n.totalInventory === null || n.totalInventory === undefined ? null : Number(n.totalInventory),
    url: n.onlineStoreUrl || null, imageUrl: n.featuredImage?.url || null, active: n.status ? n.status === 'ACTIVE' : true
  };
}
const FIELDS = `id title descriptionHtml status totalInventory onlineStoreUrl featuredImage { url }
  variants(first: 1) { edges { node { id price compareAtPrice sku } } }`;

module.exports = {
  label: 'Shopify',
  parseCreds(input) {
    const shop = String(input.shop || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const accessToken = String(input.accessToken || '').trim();
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) throw H.fail(400, 'Informe o endereço da loja no formato minhaloja.myshopify.com.');
    if (!accessToken) throw H.fail(400, 'Informe o token de acesso da Shopify (app personalizado com leitura e escrita de produtos).');
    return { shop, accessToken };
  },
  async validate(c) { await gql(c, '{ shop { name } }'); },
  async listProducts(c) {
    const out = [];
    let after = null;
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const data = await gql(c, `query($after: String) { products(first: 50, after: $after) { edges { node { ${FIELDS} } } pageInfo { hasNextPage endCursor } } }`, { after });
      const conn = data.products || { edges: [], pageInfo: {} };
      out.push(...conn.edges.map((e) => normalize(e.node)));
      if (!conn.pageInfo.hasNextPage) break;
      after = conn.pageInfo.endCursor;
      await H.sleep(H.config.pauseMs / 2);
    }
    return out;
  },
  async updatePrice(c, product, { priceCents, promoCents }) {
    if (!product.variantId) throw H.fail(400, 'Este produto não tem variação editável.');
    const variant = promoCents
      ? { id: product.variantId, price: H.fromCents(promoCents), compareAtPrice: H.fromCents(priceCents) }
      : { id: product.variantId, price: H.fromCents(priceCents), compareAtPrice: null };
    const data = await gql(c, `mutation($pid: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $pid, variants: $v) { userErrors { message } } }`, { pid: product.externalId, v: [variant] });
    userErrors(data.productVariantsBulkUpdate?.userErrors);
  },
  async createProduct(c, { name, description, priceCents }) {
    const data = await gql(c, `mutation($p: ProductCreateInput!) { productCreate(product: $p) { product { ${FIELDS} } userErrors { message } } }`, { p: { title: name, descriptionHtml: description || '', status: 'DRAFT' } });
    userErrors(data.productCreate?.userErrors);
    const created = data.productCreate.product;
    const vid = created.variants?.edges?.[0]?.node?.id;
    if (vid) {
      const up = await gql(c, `mutation($pid: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $pid, variants: $v) { userErrors { message } } }`, { pid: created.id, v: [{ id: vid, price: H.fromCents(priceCents) }] });
      userErrors(up.productVariantsBulkUpdate?.userErrors);
    }
    return normalize({ ...created, variants: { edges: [{ node: { id: vid, price: H.fromCents(priceCents) } }] } });
  }
};
