// backend/src/controllers/supportController.js
const svc = require('../services/supportService');

const wrap = (fn) => async (req, res, next) => {
  try { res.json(await fn(req)); } catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); next(e); }
};

/** Pública. Campo "website" é uma armadilha para robôs: pessoas não o veem nem preenchem. */
exports.create = async (req, res, next) => {
  try {
    if (req.body?.website) return res.json({ protocol: 'TP-000000', emailSent: true }); // robô: finge sucesso e descarta
    res.status(201).json(await svc.createTicket(req.body || {}, { ip: req.ip }));
  } catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); next(e); }
};
exports.categories = (req, res) => res.json(svc.CATEGORIES);

exports.list = wrap((req) => svc.listTickets({ status: req.query.status, q: req.query.q }));
exports.get = wrap((req) => svc.getTicket(req.params.id));
exports.update = wrap((req) => svc.updateTicket(req.params.id, req.body || {}));
exports.reply = wrap((req) => svc.reply(req.params.id, req.body?.message));
