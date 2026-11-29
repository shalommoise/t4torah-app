const express = require('express');
const { verifyWebhook, createReceiveWebhook } = require('../controllers/whatsappController');

// Webhook bodies are small JSON; media is downloaded separately.
const MAX_BODY = '1mb';

/**
 * The WhatsApp Cloud API webhook, mounted at /webhooks/whatsapp. It must be
 * mounted before express.json(): the signature check needs the raw body.
 *
 * @param {Parameters<typeof createReceiveWebhook>[0]} [options] For tests.
 */
const createWhatsAppWebhookRouter = (options) => {
  const router = express.Router();
  router.get('/', verifyWebhook);
  router.post('/', express.raw({ type: '*/*', limit: MAX_BODY }), createReceiveWebhook(options));
  return router;
};

module.exports = { createWhatsAppWebhookRouter };
