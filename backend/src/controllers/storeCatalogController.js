// backend/src/controllers/storeCatalogController.js
const svc = require('../services/storeCatalog/storeCatalogService');

const manager = (req) => ['owner', 'admin'].includes(req.memberRole);
const deny = (res) => res.status(403).json({ error: 'Só o proprietário ou administrador da conta pode alterar a loja.' });
const wrap = (fn, needManager = false) => async (req, res, next) => {
  try {
    if (needManager && !manager(req)) return deny(res);
    res.json(await fn(req));
  } catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); next(e); }
};

exports.connections = wrap((req) => svc.listConnections(req.userId));
exports.connect = wrap((req) => svc.connect(req.userId, req.body?.platform, req.body || {}), true);
exports.disconnect = wrap((req) => svc.disconnect(req.userId, req.params.id), true);
exports.sync = wrap((req) => svc.sync(req.userId, req.params.id), true);
exports.setAi = wrap((req) => svc.setUseForAi(req.userId, req.params.id, req.body?.useForAi), true);
exports.products = wrap((req) => svc.searchProducts(req.userId, {
  q: String(req.query.q || ''), connectionId: req.query.connectionId || undefined,
  onlyPromo: req.query.onlyPromo === '1', page: req.query.page, pageSize: req.query.pageSize
}));
exports.proposePrices = wrap((req) => svc.proposePrices(req.userId, req.memberId, req.body?.items), true);
exports.proposeCreate = wrap((req) => svc.proposeCreate(req.userId, req.memberId, req.body || {}), true);
exports.changes = wrap((req) => svc.listChanges(req.userId, req.query.status || undefined));
exports.apply = wrap((req) => svc.applyChange(req.userId, req.params.id), true);
exports.applyMany = wrap((req) => svc.applyMany(req.userId, Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []), true);
exports.revert = wrap((req) => svc.applyChange(req.userId, req.params.id, { revert: true }), true);
exports.reject = wrap((req) => svc.rejectChange(req.userId, req.params.id), true);
