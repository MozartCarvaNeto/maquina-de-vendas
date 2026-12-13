// backend/src/routes/support.routes.js — suporte: público (abrir chamado) e Administração (tratar chamados)
const express = require('express');
const c = require('../controllers/supportController');
const auth = require('../middlewares/auth');
const requirePlatformAdmin = require('../middlewares/requirePlatformAdmin');
const { createRateLimiter } = require('../middlewares/rateLimit');

const HOUR = 60 * 60 * 1000;
const limitIp = createRateLimiter({ windowMs: HOUR, max: 8, message: 'Muitos chamados deste endereço. Tente de novo mais tarde ou escreva para o e-mail de suporte.' });
const limitEmail = createRateLimiter({ windowMs: HOUR, max: 4, keyFn: (req) => `sup:${String(req.body?.email || '').toLowerCase()}`, message: 'Já recebemos chamados deste e-mail agora há pouco. Aguarde nossa resposta.' });

const pub = express.Router();
pub.get('/categories', c.categories);
pub.post('/tickets', limitIp, limitEmail, c.create);

const admin = express.Router();
admin.use(auth, requirePlatformAdmin);
admin.get('/tickets', c.list);
admin.get('/tickets/:id', c.get);
admin.patch('/tickets/:id', c.update);
admin.post('/tickets/:id/reply', c.reply);

module.exports = { pub, admin };
