// backend/src/routes/storeCatalog.routes.js — catálogo das lojas (Nuvemshop, Shopify, WooCommerce)
const express = require('express');
const router = express.Router();
const c = require('../controllers/storeCatalogController');
const auth = require('../middlewares/auth');

router.use(auth);
router.get('/connections', c.connections);
router.post('/connections', c.connect);
router.delete('/connections/:id', c.disconnect);
router.post('/connections/:id/sync', c.sync);
router.patch('/connections/:id', c.setAi);
router.get('/products', c.products);
router.post('/promotions', c.proposePrices);   // só PROPÕE (status pending)
router.post('/products', c.proposeCreate);     // só PROPÕE (status pending)
router.get('/changes', c.changes);
router.post('/changes/apply', c.applyMany);    // confirmação: envia para a loja
router.post('/changes/:id/apply', c.apply);
router.post('/changes/:id/revert', c.revert);
router.post('/changes/:id/reject', c.reject);

module.exports = router;
