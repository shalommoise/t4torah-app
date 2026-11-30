// Settings for the WhatsApp webhook (src/services/whatsapp), which turns a
// forwarded Time4Tefilla audio + title into a run of the Time4Tefilla
// pipeline. Like ./tefilla.js, this doesn't load dotenv; callers pass the
// environment in.
//
// See docs/WHATSAPP.md for the Meta setup that produces these values.

const DEFAULTS = {
  WHATSAPP_GRAPH_VERSION: 'v23.0',
  WHATSAPP_PAIR_WINDOW_MINUTES: '15',
  WHATSAPP_TEFILLA_MODE: 'dry-run',
};

const REQUIRED = [
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
  'WHATSAPP_ALLOWED_SENDERS',
];

const GRAPH_VERSION_PATTERN = /^v\d+\.\d+$/;
const PHONE_NUMBER_ID_PATTERN = /^\d+$/;
const MAX_WINDOW_MINUTES = 120;

const isBlank = (value) => value === undefined || value === null || String(value).trim() === '';

const readValue = (env, name) => (isBlank(env[name]) ? DEFAULTS[name] || '' : String(env[name]).trim());

/**
 * A phone number as WhatsApp sends it in webhooks (`from`): digits only, with
 * the country code and no `+`. `+44 7700 900123` → `447700900123`.
 *
 * @param {string} value
 * @returns {string}
 */
const normalisePhone = (value) => String(value == null ? '' : value).replace(/\D/g, '');

/**
 * The comma-separated WHATSAPP_ALLOWED_SENDERS as a set of normalised numbers.
 *
 * @param {string} value
 * @returns {Set<string>}
 */
const parseSenders = (value) =>
  new Set(
    String(value || '')
      .split(',')
      .map(normalisePhone)
      .filter(Boolean)
  );

/**
 * Reads and validates the webhook's settings. Throws one error listing every
 * problem; messages name variables, never the secrets' values.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {{
 *   accessToken: string,
 *   phoneNumberId: string,
 *   appSecret: string,
 *   verifyToken: string,
 *   allowedSenders: Set<string>,
 *   graphVersion: string,
 *   pairWindowMs: number,
 *   tefillaMode: string,
 * }}
 */
const getWhatsAppConfig = (env = process.env) => {
  const problems = REQUIRED.filter((name) => isBlank(env[name])).map((name) => `${name} is not set`);

  const phoneNumberId = readValue(env, 'WHATSAPP_PHONE_NUMBER_ID');
  if (phoneNumberId && !PHONE_NUMBER_ID_PATTERN.test(phoneNumberId)) {
    problems.push('WHATSAPP_PHONE_NUMBER_ID must be the numeric phone number ID from Meta, not the phone number');
  }

  const allowedSenders = parseSenders(env.WHATSAPP_ALLOWED_SENDERS);
  if (!isBlank(env.WHATSAPP_ALLOWED_SENDERS) && allowedSenders.size === 0) {
    problems.push('WHATSAPP_ALLOWED_SENDERS has no phone numbers in it');
  }

  const graphVersion = readValue(env, 'WHATSAPP_GRAPH_VERSION');
  if (!GRAPH_VERSION_PATTERN.test(graphVersion)) {
    problems.push(`WHATSAPP_GRAPH_VERSION must look like v23.0 (got "${graphVersion}")`);
  }

  const windowText = readValue(env, 'WHATSAPP_PAIR_WINDOW_MINUTES');
  const windowMinutes = Number(windowText);
  if (!/^\d+$/.test(windowText) || windowMinutes < 1 || windowMinutes > MAX_WINDOW_MINUTES) {
    problems.push(`WHATSAPP_PAIR_WINDOW_MINUTES must be a whole number from 1 to ${MAX_WINDOW_MINUTES} (got "${windowText}")`);
  }

  if (problems.length) {
    throw new Error(`WhatsApp config: ${problems.join('; ')}`);
  }

  return {
    accessToken: readValue(env, 'WHATSAPP_ACCESS_TOKEN'),
    phoneNumberId,
    appSecret: readValue(env, 'WHATSAPP_APP_SECRET'),
    verifyToken: readValue(env, 'WHATSAPP_VERIFY_TOKEN'),
    allowedSenders,
    graphVersion,
    pairWindowMs: windowMinutes * 60 * 1000,
    tefillaMode: readValue(env, 'WHATSAPP_TEFILLA_MODE'),
  };
};

module.exports = { DEFAULTS, normalisePhone, parseSenders, getWhatsAppConfig };
