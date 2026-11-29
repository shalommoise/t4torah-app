const crypto = require('crypto');

// Meta signs every webhook POST with the app secret:
// X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw request body>.
// The check must run on the exact bytes received, before any JSON parsing.

const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/i;

/**
 * Whether `header` is a valid signature of `rawBody` for `appSecret`.
 *
 * @param {Buffer} rawBody
 * @param {string|undefined} header The X-Hub-Signature-256 header.
 * @param {string} appSecret
 * @returns {boolean}
 */
const isValidSignature = (rawBody, header, appSecret) => {
  if (!Buffer.isBuffer(rawBody) || !appSecret) {
    return false;
  }
  const match = SIGNATURE_PATTERN.exec(String(header || '').trim());
  if (!match) {
    return false;
  }
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(match[1], 'hex'));
};

/**
 * The header value Meta would send for `rawBody` (for tests and local tools).
 *
 * @param {Buffer|string} rawBody
 * @param {string} appSecret
 * @returns {string}
 */
const signBody = (rawBody, appSecret) => `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;

module.exports = { isValidSignature, signBody };
