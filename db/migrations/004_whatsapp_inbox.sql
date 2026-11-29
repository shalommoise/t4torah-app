-- WhatsApp inbox for the Time4Tefilla intake (feature/whatsapp-tefilla-intake).
-- Run once on an existing database (after 003_send_log_time4tefilla.sql):
--
--   mysql -u <user> -p <database> < db/migrations/004_whatsapp_inbox.sql
--
-- A fresh database gets the same from db/setup.sql.
--
-- One row per audio or text message an allowed sender forwards to the
-- Time4Torah business number. wa_message_id is unique, so a webhook Meta
-- delivers twice is stored (and acted on) once. An audio row and a text row
-- from the same sender, received within WHATSAPP_PAIR_WINDOW_MINUTES, become
-- one Time4Tefilla shiur: both are claimed together (same claim_id), then
-- marked done or failed. An audio sent as a document with a caption is a
-- shiur on its own (the caption, in body, is the title).

CREATE TABLE whatsapp_inbox (
  whatsapp_inbox_id INT NOT NULL AUTO_INCREMENT,
  wa_message_id VARCHAR(128) NOT NULL,
  sender VARCHAR(32) NOT NULL,
  kind ENUM('audio', 'text') NOT NULL,
  media_id VARCHAR(128),
  mime_type VARCHAR(100),
  body TEXT,
  received_at_ms BIGINT NOT NULL,
  status ENUM('pending', 'claimed', 'done', 'failed', 'cancelled') NOT NULL DEFAULT 'pending',
  claim_id VARCHAR(36),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (whatsapp_inbox_id),
  UNIQUE KEY whatsapp_inbox_message (wa_message_id),
  KEY whatsapp_inbox_pending (sender, status, received_at_ms),
  KEY whatsapp_inbox_claim (claim_id)
) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
