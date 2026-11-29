const axios = require('axios');

// Thin wrapper over the WhatsApp Cloud API (Graph API) calls the intake needs:
// download a media file a user sent, and send a text reply. Auth is a bearer
// header, and error messages never include the token.

const GRAPH_BASE = 'https://graph.facebook.com';
const DEFAULT_TIMEOUT_MS = 30000;
const DOWNLOAD_TIMEOUT_MS = 2 * 60 * 1000;
// A 3-5 minute voice note is well under 10 MB; this leaves room for long files.
const DEFAULT_MAX_MEDIA_BYTES = 50 * 1024 * 1024;
const MAX_DETAIL_LENGTH = 300;
// WhatsApp text messages are limited to 4096 characters.
const MAX_TEXT_LENGTH = 4096;

class WhatsAppError extends Error {
  constructor(message, { status = null } = {}) {
    super(message);
    this.name = 'WhatsAppError';
    this.status = status;
  }
}

const redact = (text, secret) => (secret ? String(text).split(secret).join('[redacted]') : String(text));

const describeBody = (data) => {
  if (data && typeof data === 'object' && data.error) {
    return [data.error.message, data.error.code && `(code ${data.error.code})`].filter(Boolean).join(' ');
  }
  return typeof data === 'string' ? data : '';
};

const toWhatsAppError = (what, error, token) => {
  const response = error && error.response;
  if (!response) {
    return new WhatsAppError(`WhatsApp ${what} failed: ${redact((error && error.message) || error, token)}`);
  }
  const detail = redact(describeBody(response.data), token).slice(0, MAX_DETAIL_LENGTH);
  return new WhatsAppError(`WhatsApp ${what} returned ${response.status}: ${detail || response.statusText || 'request failed'}`, {
    status: response.status,
  });
};

/**
 * @param {object} options
 * @param {string} options.accessToken
 * @param {string} options.phoneNumberId
 * @param {string} options.graphVersion e.g. `v23.0`
 * @param {number} [options.maxMediaBytes]
 * @param {(config: object) => Promise<{ data: any, headers?: object }>} [options.request] Defaults to axios.request.
 */
const createWhatsAppClient = ({
  accessToken,
  phoneNumberId,
  graphVersion,
  maxMediaBytes = DEFAULT_MAX_MEDIA_BYTES,
  request = axios.request,
}) => {
  if (!accessToken || !phoneNumberId || !graphVersion) {
    throw new Error('createWhatsAppClient needs accessToken, phoneNumberId and graphVersion');
  }
  const headers = { Authorization: `Bearer ${accessToken}` };
  const graphUrl = (path) => `${GRAPH_BASE}/${graphVersion}/${path}`;

  const call = async (what, config) => {
    try {
      return await request({ timeout: DEFAULT_TIMEOUT_MS, ...config, headers: { ...headers, ...config.headers } });
    } catch (error) {
      throw toWhatsAppError(what, error, accessToken);
    }
  };

  /**
   * Downloads a media file by its ID: looks up its short-lived URL, then
   * fetches it with the same token (the URL alone is not enough).
   *
   * @param {string} mediaId
   * @returns {Promise<{ buffer: Buffer, mimeType: string|null }>}
   */
  const downloadMedia = async (mediaId) => {
    const { data: media } = await call('media lookup', { method: 'GET', url: graphUrl(encodeURIComponent(mediaId)) });
    if (!media || !media.url) {
      throw new WhatsAppError(`WhatsApp media lookup for ${mediaId} returned no URL`);
    }
    if (Number(media.file_size) > maxMediaBytes) {
      throw new WhatsAppError(`WhatsApp media ${mediaId} is ${media.file_size} bytes, over the ${maxMediaBytes}-byte limit`);
    }
    const { data } = await call('media download', {
      method: 'GET',
      url: media.url,
      responseType: 'arraybuffer',
      timeout: DOWNLOAD_TIMEOUT_MS,
      maxContentLength: maxMediaBytes,
    });
    const buffer = Buffer.from(data);
    if (!buffer.length) {
      throw new WhatsAppError(`WhatsApp media ${mediaId} downloaded empty`);
    }
    return { buffer, mimeType: media.mime_type || null };
  };

  /**
   * Sends a plain text message (no link previews).
   *
   * @param {string} to Digits only, with the country code.
   * @param {string} body
   * @returns {Promise<string|null>} The sent message's ID.
   */
  const sendText = async (to, body) => {
    const text = String(body).slice(0, MAX_TEXT_LENGTH);
    const { data } = await call('send', {
      method: 'POST',
      url: graphUrl(`${phoneNumberId}/messages`),
      headers: { 'Content-Type': 'application/json' },
      data: { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text, preview_url: false } },
    });
    return (data && Array.isArray(data.messages) && data.messages[0] && data.messages[0].id) || null;
  };

  return { downloadMedia, sendText };
};

module.exports = { GRAPH_BASE, WhatsAppError, createWhatsAppClient };
