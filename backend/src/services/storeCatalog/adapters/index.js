// Um adaptador por plataforma. Para incluir outra (Mercado Livre, Tray, VTEX...) basta criar o arquivo e registrar aqui:
// { label, parseCreds(input), validate(creds), listProducts(creds), updatePrice(creds, product, {priceCents, promoCents}), createProduct(creds, {...}) }
module.exports = {
  nuvemshop: require('./nuvemshop'),
  shopify: require('./shopify'),
  woocommerce: require('./woocommerce')
};
