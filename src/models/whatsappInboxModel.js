const { query } = require('../config/env');

// The WhatsApp inbox (db/migrations/004_whatsapp_inbox.sql): audio and text
// messages forwarded to the business number, waiting to be paired into a
// Time4Tefilla shiur.

/**
 * Stores a message. A message ID already stored (Meta redelivering a webhook)
 * is not stored again.
 *
 * @param {{ id: string, from: string, kind: 'audio'|'text', mediaId?: string|null,
 *   mimeType?: string|null, text?: string, receivedAt: number }} message
 * @returns {Promise<boolean>} `false` for a duplicate.
 */
const insertInboxMessage = async (message) => {
  try {
    await query(
      `INSERT INTO whatsapp_inbox (wa_message_id, sender, kind, media_id, mime_type, body, received_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        message.id,
        message.from,
        message.kind,
        message.mediaId || null,
        message.mimeType || null,
        message.text || null,
        message.receivedAt,
      ]
    );
    return true;
  } catch (error) {
    if (error && error.code === 'ER_DUP_ENTRY') {
      return false;
    }
    throw error;
  }
};

/**
 * A sender's pending messages received at or after `sinceMs`, oldest first.
 *
 * @param {string} sender
 * @param {number} sinceMs
 * @returns {Promise<object[]>}
 */
const selectPendingInbox = async (sender, sinceMs) => {
  const [rows] = await query(
    `SELECT * FROM whatsapp_inbox
    WHERE sender = ? AND status = 'pending' AND received_at_ms >= ?
    ORDER BY received_at_ms, whatsapp_inbox_id`,
    [sender, sinceMs]
  );
  return rows;
};

/**
 * Claims pending rows for one shiur. Atomic per row; the caller checks the
 * count and releases the claim if it got fewer rows than it asked for.
 *
 * @param {number[]} ids
 * @param {string} claimId
 * @returns {Promise<number>} How many rows were claimed.
 */
const claimInboxRows = async (ids, claimId) => {
  if (!ids.length) {
    return 0;
  }
  const [result] = await query(
    `UPDATE whatsapp_inbox SET status = 'claimed', claim_id = ?
    WHERE whatsapp_inbox_id IN (?) AND status = 'pending'`,
    [claimId, ids]
  );
  return result.affectedRows;
};

/**
 * Puts a claim's rows back to pending (after a partial claim).
 *
 * @param {string} claimId
 * @returns {Promise<number>}
 */
const releaseInboxClaim = async (claimId) => {
  const [result] = await query(
    `UPDATE whatsapp_inbox SET status = 'pending', claim_id = NULL WHERE claim_id = ? AND status = 'claimed'`,
    [claimId]
  );
  return result.affectedRows;
};

/**
 * Records how a claimed shiur ended.
 *
 * @param {string} claimId
 * @param {'done'|'failed'} status
 * @returns {Promise<number>}
 */
const finishInboxClaim = async (claimId, status) => {
  const [result] = await query(`UPDATE whatsapp_inbox SET status = ? WHERE claim_id = ? AND status = 'claimed'`, [
    status,
    claimId,
  ]);
  return result.affectedRows;
};

/**
 * Cancels a sender's pending messages (the CANCEL command).
 *
 * @param {string} sender
 * @returns {Promise<number>} How many were cancelled.
 */
const cancelPendingInbox = async (sender) => {
  const [result] = await query(`UPDATE whatsapp_inbox SET status = 'cancelled' WHERE sender = ? AND status = 'pending'`, [
    sender,
  ]);
  return result.affectedRows;
};

/**
 * Cancels rows that a claimed pair superseded (an older title or audio from the
 * same sender), so they can't pair with the next shiur's audio or title.
 *
 * @param {number[]} ids
 * @returns {Promise<number>} How many were cancelled.
 */
const supersedeInboxRows = async (ids) => {
  if (!ids.length) {
    return 0;
  }
  const [result] = await query(`UPDATE whatsapp_inbox SET status = 'cancelled' WHERE whatsapp_inbox_id IN (?) AND status = 'pending'`, [
    ids,
  ]);
  return result.affectedRows;
};

module.exports = {
  insertInboxMessage,
  selectPendingInbox,
  claimInboxRows,
  releaseInboxClaim,
  finishInboxClaim,
  cancelPendingInbox,
  supersedeInboxRows,
};
