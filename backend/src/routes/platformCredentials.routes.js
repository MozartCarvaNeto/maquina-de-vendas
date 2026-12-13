// backend/src/routes/platformCredentials.routes.js — só o administrador da plataforma
const express = require('express');
const router = express.Router();
const c = require('../controllers/platformCredentialsController');
const auth = require('../middlewares/auth');
const requirePlatformAdmin = require('../middlewares/requirePlatformAdmin');

router.use(auth, requirePlatformAdmin);
router.get('/', c.list);
router.post('/', c.create);
router.put('/:id', c.update);
router.patch('/:id/enabled', c.toggle);
router.get('/:id/reveal', c.reveal);
router.delete('/:id', c.remove);

module.exports = router;
