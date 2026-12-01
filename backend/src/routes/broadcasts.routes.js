// backend/src/routes/broadcasts.routes.js
const express = require('express');
const multer = require('multer');
const router = express.Router();
const broadcastController = require('../controllers/broadcastController');
const auth = require('../middlewares/auth');
const { requireFeature } = require('../services/featureService');
const chatMediaService = require('../services/whatsapp/chatMediaService');
const requireRole = require('../middlewares/requireRole');
// Criar, pausar e apagar disparos é do dono/administrador; o vendedor só acompanha.
const manager = requireRole(['owner', 'admin']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => {
    if (!chatMediaService.isAllowedAttachment(file)) {
      return cb(new Error('Formato não permitido. Use foto (JPG, PNG, WebP), vídeo MP4, PDF, Word, Excel, PowerPoint, TXT, CSV ou ZIP.'));
    }
    cb(null, true);
  }
});

router.use(auth);
router.use(requireFeature('disparos'));

function handleUpload(req, res, next) {
  upload.fields([{ name: 'attachments', maxCount: 5 }, { name: 'emailImage', maxCount: 1 }])(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Erro ao processar a imagem.' });

    // Separa a imagem do corpo do e-mail (banner) dos anexos comuns.
    const grouped = req.files || {};
    req.emailImageFile = (grouped.emailImage || [])[0] || null;
    req.files = grouped.attachments || [];
    if (req.emailImageFile && !/^image\/(jpeg|png|gif|webp)$/i.test(req.emailImageFile.mimetype || '')) {
      return res.status(400).json({ error: 'A imagem do e-mail deve ser JPG, PNG, GIF ou WebP.' });
    }

    // O disparo de WhatsApp leva 1 anexo (foto, vídeo, PDF...). E-mail aceita até 10 MB por arquivo.
    if (req.body?.channel === 'whatsapp' && req.files?.length > 1) {
      return res.status(400).json({ error: 'No WhatsApp, anexe apenas 1 arquivo por disparo.' });
    }
    if (req.body?.channel === 'email' && req.files?.some((f) => f.size > 10 * 1024 * 1024)) {
      return res.status(400).json({ error: 'Cada anexo de e-mail pode ter no máximo 10 MB.' });
    }

    next();
  });
}

router.get('/', broadcastController.list);
router.post('/', manager, handleUpload, broadcastController.create);
router.post('/preview-audience', broadcastController.previewAudience);
router.get('/:id', broadcastController.getById);
router.get('/:id/recipients', broadcastController.getRecipients);
router.get('/:id/progress', broadcastController.getProgress);
router.post('/:id/pause-resume', manager, broadcastController.pauseResume);
router.post('/:id/retry-failed', manager, broadcastController.retryFailed);
router.delete('/:id', manager, broadcastController.remove);

module.exports = router;
