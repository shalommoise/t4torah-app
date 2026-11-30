const crypto = require('crypto');
const { isValidSignature } = require('../services/whatsapp/signature');

// The WhatsApp Cloud API webhook (GET verify, POST events). The config, intake
// and pipeline (which pull in the Castos and Mailchimp code) are required when
// a message is processed, not at load, so the public API never loads the send
// code just by starting (see __tests__/publicApp.test.js).

const errorMessage = (error) => (error && error.message) || String(error);

const isBlank = (value) => value === undefined || value === null || String(value).trim() === '';

// Hash both sides so timingSafeEqual compares equal-length buffers.
const digest = (value) => crypto.createHash('sha256').update(String(value), 'utf8').digest();
const tokensMatch = (provided, expected) => crypto.timingSafeEqual(digest(provided), digest(expected));

/**
 * Processes a verified webhook body: builds the intake from the environment
 * and runs it with the write DB pool (the API server's default user is
 * read-only; the inbox and send_log need writes).
 *
 * @param {object} body
 * @returns {Promise<object[]>}
 */
const defaultProcessBody = async (body) => {
  const { getWhatsAppConfig } = require('../config/whatsapp');
  const { getTefillaRunConfig } = require('../config/tefilla');
  const { createWhatsAppClient } = require('../services/whatsapp/client');
  const { createIntake } = require('../services/whatsapp/intake');
  const { runTefillaPipeline } = require('../services/tefilla/pipeline');
  const { runWithDatabaseRole } = require('../config/env');

  const config = getWhatsAppConfig(process.env);
  const intake = createIntake({
    config,
    client: createWhatsAppClient(config),
    getTefillaConfig: () => getTefillaRunConfig(config.tefillaMode, process.env),
    runPipeline: runTefillaPipeline,
  });
  return runWithDatabaseRole('write', () => intake.processWebhookBody(body));
};

/**
 * GET /webhooks/whatsapp: Meta's one-off check when the webhook URL is saved.
 * Echoes hub.challenge when hub.verify_token matches WHATSAPP_VERIFY_TOKEN.
 */
const verifyWebhook = (req, res) => {
  const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  if (isBlank(expected)) {
    return res.status(503).json({ error: 'WhatsApp webhook is not configured (WHATSAPP_VERIFY_TOKEN is not set)' });
  }
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string' || !tokensMatch(token, expected)) {
    return res.sendStatus(403);
  }
  return res.type('text/plain').send(challenge);
};

/**
 * POST /webhooks/whatsapp: an event from Meta. Checks the signature on the raw
 * body, answers 200 at once (Meta retries slow or failed deliveries), then
 * processes the messages in the background: a shiur takes a minute or two to
 * convert, upload and schedule.
 *
 * @param {{ processBody?: (body: object) => Promise<unknown>, logger?: Console }} [options]
 */
const createReceiveWebhook =
  ({ processBody = defaultProcessBody, logger = console } = {}) =>
  (req, res) => {
    const appSecret = process.env.WHATSAPP_APP_SECRET;
    if (isBlank(appSecret)) {
      return res.status(503).json({ error: 'WhatsApp webhook is not configured (WHATSAPP_APP_SECRET is not set)' });
    }
    if (!isValidSignature(req.body, req.get('x-hub-signature-256'), String(appSecret).trim())) {
      return res.sendStatus(401);
    }
    let body;
    try {
      body = JSON.parse(req.body.toString('utf8'));
    } catch (error) {
      return res.sendStatus(400);
    }
    res.sendStatus(200);
    setImmediate(() => {
      Promise.resolve()
        .then(() => processBody(body))
        .catch((error) => logger.error(`[whatsapp] processing a webhook failed: ${errorMessage(error)}`));
    });
    return undefined;
  };

module.exports = { verifyWebhook, createReceiveWebhook, defaultProcessBody };
