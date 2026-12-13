// backend/src/controllers/nuvemshopController.js
const svc = require('../services/nuvemshopService');
const env = require('../config/env');

const isManager = (req) => ['owner', 'admin'].includes(req.memberRole);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const errPage = (res, status, text) =>
  res.status(status).type('html').send(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TurboNotas</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px;color:#223">` +
      `<h2>TurboNotas</h2><p>${esc(text)}</p></body>`
  );

/** Abre aqui quando o lojista instala OU abre o app pelo painel da Nuvemshop (?code=...). */
exports.callback = async (req, res) => {
  try {
    const out = await svc.handleCallback(String(req.query.code || ''));
    return res.redirect(out.redirect);
  } catch (e) {
    if (!e.status) console.error('Nuvemshop callback:', e);
    return errPage(res, e.status || 500, e.status ? e.message : 'Não foi possível concluir a instalação agora. Tente de novo em instantes.');
  }
};

/** Webhooks da Nuvemshop: confere a assinatura do corpo cru e responde 200 rápido (limite de 3 s). */
exports.webhook = async (req, res) => {
  if (!svc.verifyHmac(req.rawBody, req.headers['x-linkedstore-hmac-sha256'])) return res.status(401).json({ error: 'assinatura inválida' });
  const body = req.body || {};
  if (!body.event && req.params.kind) body.event = req.params.kind.replace('-', '/').replace('_', '/');
  res.status(200).json({ ok: true });
  svc.handleWebhook(body).catch((e) => console.error('Nuvemshop webhook:', body.event, e.message));
};

exports.pending = async (req, res) => {
  try { res.json(await svc.pendingInfo(req.query.t)); } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Erro' }); }
};

exports.quickStart = async (req, res, next) => {
  try { res.status(201).json(await svc.quickStart(req.body?.t, { acceptTerms: req.body?.acceptTerms, ip: req.ip })); }
  catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); next(e); }
};

exports.link = async (req, res, next) => {
  try {
    if (!isManager(req)) return res.status(403).json({ error: 'Só o proprietário ou administrador da conta pode vincular a loja.' });
    res.json(await svc.link(req.body?.t, req.userId));
  } catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); next(e); }
};

exports.status = async (req, res, next) => {
  try { res.json({ enabled: svc.enabled(), ...(await svc.statusForAccount(req.userId)) }); } catch (e) { next(e); }
};

exports.unlink = async (req, res, next) => {
  try {
    if (!isManager(req)) return res.status(403).json({ error: 'Só o proprietário ou administrador da conta pode desvincular a loja.' });
    res.json(await svc.unlink(req.userId));
  } catch (e) { next(e); }
};
