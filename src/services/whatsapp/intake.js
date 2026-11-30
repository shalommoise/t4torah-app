const crypto = require('crypto');
const { extractMessages } = require('./payload');

// The Time4Tefilla WhatsApp intake. The rabbi posts the shiur in an
// admin-only WhatsApp group, which the Cloud API can't see; an admin forwards
// the audio and its title from their own WhatsApp to the Time4Torah business
// number, and this turns the pair into a run of the Time4Tefilla pipeline:
//
// allowed sender? → store in whatsapp_inbox (once per message ID) → find a
// pending audio + title from that sender within the pairing window → claim
// both → download the audio → runTefillaPipeline → reply with the outcome.
//
// Only allowed senders get replies, so strangers can't make the number send
// (and pay for) messages. Commands, sent as a text on its own:
// - CANCEL: forget this sender's pending audio/title;
// - HELP: how to use it.

const CANCEL_PATTERN = /^\s*cancel\s*$/i;
const HELP_PATTERN = /^\s*help\s*$/i;
const MAX_ERROR_LENGTH = 500;
// Message types that get no reply: a 👍 on the bot's own reply, and WhatsApp's
// own system / first-contact notices.
const SILENT_TYPES = new Set(['reaction', 'system', 'request_welcome']);

const HELP_TEXT = [
  'Time4Tefilla: forward the shiur audio and its title (as a text), in either order, within a few minutes of each other.',
  'Or send the audio as a document with the title as its caption.',
  'Send CANCEL to forget a pending audio or title.',
].join('\n');

const errorMessage = (error) => (error && error.message) || String(error);

const truncate = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

const quote = (title) => `"${String(title).replace(/\s+/g, ' ').trim()}"`;

/** `05:15 Mon 30 Nov` in `timeZone`. */
const formatWhen = (at, timeZone) => {
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) {
    return String(at);
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => (parts.find((part) => part.type === type) || {}).value;
  return `${get('hour')}:${get('minute')} ${get('weekday')} ${get('day')} ${get('month')}`;
};

/**
 * The reply for a finished pipeline run.
 *
 * @param {object} result runTefillaPipeline's result.
 * @param {string} timeZone
 * @returns {string}
 */
const describeResult = (result, timeZone) => {
  const title = quote(result.title);
  if (result.status === 'dry-run') {
    return `🧪 Dry run for ${title}: converted and rendered, nothing published. (WHATSAPP_TEFILLA_MODE is dry-run.)`;
  }
  const where = result.mode === 'test' ? ' to the TEST show and audience' : '';
  const episode = result.castos && result.castos.reused ? 'existing Castos episode reused' : 'Castos episode created';
  const lines =
    result.status === 'scheduled'
      ? [`✅ ${title} scheduled${where} for ${formatWhen(result.plan.email.at, timeZone)}.`, `${episode}; email campaign scheduled.`]
      : [`✅ ${title} published and emailed${where} now.`, `${episode}.`];
  if (result.logError) {
    lines.push(`⚠️ ${result.logError}`);
  }
  return lines.join('\n');
};

/**
 * The reply for a failed run.
 *
 * @param {string} title
 * @param {Error & { stage?: string, status?: number }} error
 * @returns {string}
 */
const describeFailure = (title, error) => {
  const stage = error && error.stage ? ` at ${error.stage}` : '';
  return `❌ ${quote(title)} failed${stage}: ${truncate(errorMessage(error), MAX_ERROR_LENGTH)}`;
};

/**
 * The shiur that a sender's pending rows make, if any: the newest audio, with
 * its own caption as the title or else the newest text.
 *
 * @param {object[]} rows Pending rows, oldest first.
 * @returns {{ audio: object, titleRow: object|null, title: string } | null}
 */
const findPair = (rows) => {
  const audios = rows.filter((row) => row.kind === 'audio');
  const audio = audios[audios.length - 1];
  if (!audio) {
    return null;
  }
  if (audio.body && audio.body.trim()) {
    return { audio, titleRow: null, title: audio.body.trim() };
  }
  const texts = rows.filter((row) => row.kind === 'text' && row.body && row.body.trim());
  const titleRow = texts[texts.length - 1];
  return titleRow ? { audio, titleRow, title: titleRow.body.trim() } : null;
};

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const loadInboxModel = () => {
  const model = require('../../models/whatsappInboxModel');
  return {
    insert: model.insertInboxMessage,
    selectPending: model.selectPendingInbox,
    claim: model.claimInboxRows,
    release: model.releaseInboxClaim,
    finish: model.finishInboxClaim,
    cancel: model.cancelPendingInbox,
    supersede: model.supersedeInboxRows,
  };
};

/**
 * Builds the intake with its collaborators.
 *
 * @param {object} options
 * @param {ReturnType<import('../../config/whatsapp').getWhatsAppConfig>} options.config
 * @param {{ downloadMedia: Function, sendText: Function }} options.client
 * @param {() => object} options.getTefillaConfig The pipeline config for this run (read per shiur).
 * @param {(args: object) => Promise<object>} options.runPipeline runTefillaPipeline.
 * @param {object} [options.inbox] The inbox model (see loadInboxModel).
 * @param {() => number} [options.now]
 * @param {() => string} [options.newClaimId]
 * @param {{ log: Function, error: Function }} [options.logger]
 */
const createIntake = ({
  config,
  client,
  getTefillaConfig,
  runPipeline,
  inbox = loadInboxModel(),
  now = () => Date.now(),
  newClaimId = () => crypto.randomUUID(),
  logger = console,
}) => {
  const log = (text) => logger.log(`[whatsapp] ${text}`);

  /** Replies, logging (not throwing) on failure: the reply is a courtesy. */
  const reply = async (to, text) => {
    try {
      await client.sendText(to, text);
    } catch (error) {
      logger.error(`[whatsapp] reply to ${to} failed: ${errorMessage(error)}`);
    }
  };

  const runShiur = async (sender, pair, claimId, superseded) => {
    const { title } = pair;
    let succeeded = false;
    try {
      const tefillaConfig = getTefillaConfig();
      const dropped = superseded ? ` (${plural(superseded, 'older pending message')} dropped)` : '';
      await reply(sender, `⏳ Got ${quote(title)}. Publishing (${tefillaConfig.mode})…${dropped}`);
      const { buffer } = await client.downloadMedia(pair.audio.media_id);
      log(`downloaded ${buffer.length} bytes for ${quote(title)}`);
      const result = await runPipeline({ audio: buffer, title, config: tefillaConfig });
      succeeded = true;
      log(`${quote(title)}: ${result.status}`);
      await reply(sender, describeResult(result, tefillaConfig.timeZone));
      return { action: 'published', status: result.status, title };
    } catch (error) {
      logger.error(`[whatsapp] ${quote(title)} failed${error.stage ? ` at ${error.stage}` : ''}: ${errorMessage(error)}`);
      await reply(sender, describeFailure(title, error));
      return { action: 'failed', title, error: errorMessage(error) };
    } finally {
      try {
        await inbox.finish(claimId, succeeded ? 'done' : 'failed');
      } catch (error) {
        logger.error(`[whatsapp] recording the outcome for ${quote(title)} failed: ${errorMessage(error)}`);
      }
    }
  };

  /**
   * Handles one inbound message.
   *
   * @param {ReturnType<import('./payload').toInboundMessage>} message
   * @returns {Promise<{ action: string }>}
   */
  /** Cancels superseded rows, logging (not throwing) on failure. */
  const supersedeQuietly = async (ids) => {
    if (!ids.length) {
      return 0;
    }
    try {
      return await inbox.supersede(ids);
    } catch (error) {
      logger.error(`[whatsapp] cancelling superseded rows ${ids.join('+')} failed: ${errorMessage(error)}`);
      return 0;
    }
  };

  const handleMessage = async (message) => {
    const sender = message.from;
    if (!config.allowedSenders.has(sender)) {
      log(`ignored a ${message.kind} message from ${sender}: not in WHATSAPP_ALLOWED_SENDERS`);
      return { action: 'ignored' };
    }
    if (message.kind === 'text' && CANCEL_PATTERN.test(message.text)) {
      const count = await inbox.cancel(sender);
      await reply(sender, count ? `🗑️ Cancelled ${plural(count, 'pending message')}.` : 'Nothing pending to cancel.');
      return { action: 'cancelled', count };
    }
    if (message.kind === 'text' && HELP_PATTERN.test(message.text)) {
      await reply(sender, HELP_TEXT);
      return { action: 'help' };
    }
    if (message.kind === 'other' && SILENT_TYPES.has(message.type)) {
      log(`ignored a ${message.type} message from ${sender}`);
      return { action: 'ignored' };
    }
    if (message.kind === 'other') {
      await reply(sender, `That ${message.type} message isn't used. ${HELP_TEXT}`);
      return { action: 'unsupported' };
    }
    if (message.kind === 'text' && !message.text.trim()) {
      return { action: 'empty' };
    }

    if (!(await inbox.insert(message))) {
      log(`message ${message.id} was already received; skipping`);
      return { action: 'duplicate' };
    }

    const rows = await inbox.selectPending(sender, now() - config.pairWindowMs);
    const pair = findPair(rows);
    if (!pair) {
      await reply(
        sender,
        message.kind === 'audio' ? '🎧 Got the audio. Now send its title.' : `📝 Got the title ${quote(message.text)}. Now forward the audio.`
      );
      return { action: 'waiting', kind: message.kind };
    }

    const ids = [pair.audio.whatsapp_inbox_id, pair.titleRow && pair.titleRow.whatsapp_inbox_id].filter(Boolean);
    const claimId = newClaimId();
    const claimed = await inbox.claim(ids, claimId);
    if (claimed !== ids.length) {
      // Another delivery is handling (part of) this pair.
      await inbox.release(claimId);
      log(`pair ${ids.join('+')} is already being handled; skipping`);
      return { action: 'raced' };
    }
    // The other pending rows in the window (an earlier title, an audio sent
    // twice) lose to this pair. Left pending, they would pair with the next
    // audio or title and publish it under the wrong title.
    const others = rows.map((row) => row.whatsapp_inbox_id).filter((id) => !ids.includes(id));
    const superseded = await supersedeQuietly(others);
    return runShiur(sender, pair, claimId, superseded);
  };

  /**
   * Handles every message in a webhook body, one at a time, oldest first.
   * Never throws: each message's failure is logged.
   *
   * @param {object} body
   * @returns {Promise<object[]>}
   */
  const processWebhookBody = async (body) => {
    const outcomes = [];
    for (const message of extractMessages(body, now())) {
      try {
        // eslint-disable-next-line no-await-in-loop
        outcomes.push(await handleMessage(message));
      } catch (error) {
        logger.error(`[whatsapp] message ${message.id} from ${message.from} failed: ${errorMessage(error)}`);
        outcomes.push({ action: 'error', error: errorMessage(error) });
      }
    }
    return outcomes;
  };

  return { handleMessage, processWebhookBody };
};

module.exports = { HELP_TEXT, createIntake, findPair, describeResult, describeFailure, formatWhen };
