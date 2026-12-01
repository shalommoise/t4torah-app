// Pure helpers that turn a WhatsApp Cloud API webhook body into the messages
// the Time4Tefilla intake cares about. Delivery statuses, Coexistence echoes
// (field `smb_message_echoes`, if the number is ever shared with the WhatsApp
// Business app) and every other change are ignored.

const AUDIO_EXTENSIONS = /\.(mp3|m4a|mp4|ogg|opus|aac|wav)$/i;

/** A forwarded audio can arrive as `audio`, or as a `document` with an audio file. */
const isAudioDocument = (document) =>
  Boolean(document) &&
  (/^audio\//i.test(document.mime_type || '') || AUDIO_EXTENSIONS.test(document.filename || ''));

const toMillis = (timestamp) => {
  const seconds = Number(timestamp);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
};

/**
 * One webhook message as `{ id, from, receivedAt, kind, text, mediaId, mimeType, forwarded }`:
 * - kind `audio`: an audio/voice message, or a document holding an audio file.
 *   `text` is the document's caption when it has one (then it is the title);
 * - kind `text`: a text message (`text` is its body);
 * - kind `other`: anything else (image, sticker, reaction, …).
 *
 * @param {object} message A `value.messages[]` item.
 * @param {number} fallbackNow Used when the message has no usable timestamp.
 */
const toInboundMessage = (message, fallbackNow) => {
  const base = {
    id: String(message.id || ''),
    from: String(message.from || ''),
    receivedAt: toMillis(message.timestamp) || fallbackNow,
    forwarded: Boolean(message.context && (message.context.forwarded || message.context.frequently_forwarded)),
    text: '',
    mediaId: null,
    mimeType: null,
  };
  if (message.type === 'text' && message.text) {
    return { ...base, kind: 'text', text: String(message.text.body || '') };
  }
  if (message.type === 'audio' && message.audio && message.audio.id) {
    return { ...base, kind: 'audio', mediaId: String(message.audio.id), mimeType: message.audio.mime_type || null };
  }
  if (message.type === 'document' && isAudioDocument(message.document) && message.document.id) {
    return {
      ...base,
      kind: 'audio',
      mediaId: String(message.document.id),
      mimeType: message.document.mime_type || null,
      text: String(message.document.caption || ''),
    };
  }
  return { ...base, kind: 'other', type: String(message.type || 'unknown') };
};

/**
 * Every inbound message in a webhook body, oldest first.
 *
 * @param {object} body The parsed webhook JSON.
 * @param {number} [now] Milliseconds; the fallback receive time.
 * @returns {ReturnType<typeof toInboundMessage>[]}
 */
const extractMessages = (body, now = Date.now()) => {
  if (!body || body.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) {
    return [];
  }
  const messages = [];
  body.entry.forEach((entry) => {
    (Array.isArray(entry && entry.changes) ? entry.changes : []).forEach((change) => {
      if (!change || change.field !== 'messages' || !change.value || !Array.isArray(change.value.messages)) {
        return;
      }
      change.value.messages.forEach((message) => {
        if (message && message.id && message.from) {
          messages.push(toInboundMessage(message, now));
        }
      });
    });
  });
  return messages.sort((a, b) => a.receivedAt - b.receivedAt);
};

module.exports = { extractMessages, toInboundMessage, isAudioDocument };
