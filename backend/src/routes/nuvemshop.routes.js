// backend/src/routes/nuvemshop.routes.js — app TurboNotas na Nuvemshop
const express = require('express');
const router = express.Router();
const c = require('../controllers/nuvemshopController');
const auth = require('../middlewares/auth');
const { createRateLimiter } = require('../middlewares/rateLimit');
const limitQuick = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10, message: 'Muitas tentativas. Tente novamente mais tarde.' });

// públicas (quem chama é a Nuvemshop ou o navegador do lojista recém-instalado)
router.get('/callback', c.callback);
router.get('/pending', c.pending);
router.post('/quick-start', limitQuick, c.quickStart);
router.post('/webhooks', c.webhook);
router.post('/webhooks/:kind', c.webhook); // store-redact, customers-redact, customers-data_request

// da conta logada
router.get('/status', auth, c.status);
router.post('/link', auth, c.link);
router.post('/unlink', auth, c.unlink);

module.exports = router;
