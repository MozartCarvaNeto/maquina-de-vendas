// backend/src/controllers/platformCredentialsController.js — Administração > Integrações e arquivos
const svc = require('../services/platformCredentialsService');

const wrap = (fn) => async (req, res, next) => {
  try { res.json(await fn(req)); } catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); next(e); }
};
exports.list = wrap(() => svc.list());
exports.create = wrap((req) => svc.save(req.body || {}));
exports.update = wrap((req) => svc.save(req.body || {}, req.params.id));
exports.toggle = wrap((req) => svc.setEnabled(req.params.id, req.body?.enabled));
exports.remove = wrap((req) => svc.remove(req.params.id));
exports.reveal = wrap((req) => svc.reveal(req.params.id));
