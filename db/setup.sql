DROP DATABASE IF EXISTS time4torah_db;
CREATE DATABASE time4torah_db;
USE time4torah_db;
CREATE TABLE dates_table (
    date_id INT NOT NULL AUTO_INCREMENT,
    gregorian_date VARCHAR(12) NOT NULL,
    hebrew_date VARCHAR(30),
    hebrew_date_he VARCHAR(30),
    day_of_week VARCHAR(12),
    is_yom_tov BOOLEAN,
    special_date VARCHAR(150),
    PRIMARY KEY (date_id)
);

CREATE TABLE sedarim_table (
    seder_id INT NOT NULL AUTO_INCREMENT,
    seder_name VARCHAR(15) NOT NULL UNIQUE,
    alt_names VARCHAR(50),
    PRIMARY KEY (seder_id)
);

CREATE TABLE masechta_table (
    masechta_id INT NOT NULL AUTO_INCREMENT,
    masechta_name VARCHAR(20) NOT NULL UNIQUE,
    alt_names VARCHAR(100),
    number_of_perakim INT NOT NULL,
    number_of_mishnayos INT NOT NULL,
    seder_id INT,
    PRIMARY KEY (masechta_id),
    FOREIGN KEY (seder_id) REFERENCES sedarim_table(seder_id)
);

CREATE TABLE mishnayos_table (
    mishna_id INT NOT NULL AUTO_INCREMENT,
    masechta_id INT,
    perek INT NOT NULL,
    mishna INT NOT NULL,
    mishna_text TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
    needs_diagram BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (mishna_id),
    FOREIGN KEY (masechta_id) REFERENCES masechta_table(masechta_id)
) CHARACTER SET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

CREATE TABLE tanach_table (
    sefer_id INT NOT NULL AUTO_INCREMENT,
    sefer_name VARCHAR(50) NOT NULL,
    sefer_name_he VARCHAR(50) NOT NULL,
    sefer_alt_name VARCHAR(50) NOT NULL,
    sefer_chapter_count INT NOT NULL,
    section ENUM('Torah',"Nevi'im",'Kesuvim') NOT NULL,
    section_he ENUM('תורה','נביאים','כתובים') NOT NULL,
    subsection ENUM(
        "Nevi'im Rishonim",
        "Nevi'im Acharonim",
        "Trei Asar",
        "Nevi'im Acharonim - Trei Asar",
        "Megilos"
    ) NULL,
    subsection_he ENUM(
        'נביאים ראשונים',
        'נביאים אחרונים',
        'תרי עשר',
        'נביאים אחרונים - תריסר',
        'מגילות'
    ) NULL,

    PRIMARY KEY (sefer_id)
) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


CREATE TABLE time4mishna_shiurim (
    time4mishna_shiur_id INT NOT NULL AUTO_INCREMENT,
    shiur_title VARCHAR(40) UNIQUE,
    start_mishna INT,
    end_mishna INT,
    PRIMARY KEY (time4mishna_shiur_id),
    FOREIGN KEY (start_mishna) REFERENCES mishnayos_table(mishna_id),
    FOREIGN KEY (end_mishna) REFERENCES mishnayos_table(mishna_id)
);

CREATE TABLE time4mishna_daily_schedule (
  daily_schedule_id INT NOT NULL AUTO_INCREMENT,
  shiur_type VARCHAR(25),
  time4mishna_shiur_id INT,
  date_id INT NOT NULL,
  additional_notice VARCHAR(255),
  PRIMARY KEY (daily_schedule_id),
  FOREIGN KEY (time4mishna_shiur_id) REFERENCES time4mishna_shiurim(time4mishna_shiur_id),
  FOREIGN KEY (date_id) REFERENCES dates_table(date_id)
); 

CREATE TABLE time4nach_shiurim (
    time4nach_shiur_id INT NOT NULL AUTO_INCREMENT,
    shiur_title VARCHAR(50) UNIQUE,
    sefer_id INT NOT NULL,
    perek INT NOT NULL,
    -- text_he TEXT  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
    -- text_eng TEXT, 
    PRIMARY KEY (time4nach_shiur_id),
    FOREIGN KEY (sefer_id) REFERENCES tanach_table(sefer_id)
)
-- CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
;

CREATE TABLE time4nach_daily_schedule (
  daily_schedule_id INT NOT NULL AUTO_INCREMENT,
  shiur_type VARCHAR(25),
  time4nach_shiur_id INT,
  date_id INT NOT NULL,
  additional_notice VARCHAR(255),
  PRIMARY KEY (daily_schedule_id),
  FOREIGN KEY (time4nach_shiur_id) REFERENCES time4nach_shiurim(time4nach_shiur_id),
  FOREIGN KEY (date_id) REFERENCES dates_table(date_id)
); 

-- Daily send automation (feature/send-automation).
-- One row per date/program/channel/mode/audience. audience is the Mailchimp
-- audience ID for an email send and '' when there is none (WhatsApp, or a
-- dry-run without Mailchimp config), so a test-audience send never blocks the
-- real audience's send for that date. See db/migrations/002_send_log_audience.sql.
-- A job sends only after claiming the
-- row: INSERT a 'claimed' row (duplicate key = already claimed), or flip a
-- 'failed' row back to 'claimed'; then it sets 'sent' or 'failed'. A row left
-- 'claimed' (crash mid-send) is never resent automatically.
-- shiur_key identifies a Time4Tefilla shiur ('' for the daily programs);
-- send_log_shiur_once stops the same shiur going out twice on any date. See
-- db/migrations/003_send_log_time4tefilla.sql.
CREATE TABLE send_log (
  send_log_id INT NOT NULL AUTO_INCREMENT,
  send_date VARCHAR(12) NOT NULL,
  program ENUM('time4mishna', 'time4nach', 'combined', 'time4tefilla') NOT NULL,
  channel ENUM('email', 'whatsapp') NOT NULL,
  mode ENUM('dry-run', 'live') NOT NULL,
  audience VARCHAR(64) NOT NULL DEFAULT '',
  shiur_key VARCHAR(191) NOT NULL DEFAULT '',
  -- NULL for the daily programs, so only Time4Tefilla rows meet in send_log_shiur_once.
  shiur_key_unique VARCHAR(191) AS (NULLIF(shiur_key, '')) STORED,
  status ENUM('claimed', 'sent', 'failed') NOT NULL,
  attempts INT NOT NULL DEFAULT 1,
  provider_message_id VARCHAR(255),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (send_log_id),
  UNIQUE KEY send_log_once (send_date, program, channel, mode, audience, shiur_key),
  UNIQUE KEY send_log_shiur_once (program, channel, mode, audience, shiur_key_unique)
);

-- Summary sheets (feature/summary-sheets); see db/migrations/001_summary_sheets.sql.
-- One row per summary/diagram PDF in the bucket, covering the mishnayos
-- start_mishna..end_mishna (mishna_id is in learning order, so a range can
-- cross perakim). Several files on the same range are ordered by `part`.
-- bucket_key is derived from masechta, kind, range and part, so re-importing
-- the same inventory row updates it instead of adding a duplicate.
CREATE TABLE summary_sheets (
  summary_sheet_id INT NOT NULL AUTO_INCREMENT,
  kind ENUM('summary', 'diagram', 'chart', 'overview', 'key_terms', 'cover', 'mikra', 'test', 'back_matter') NOT NULL,
  start_mishna INT NOT NULL,
  end_mishna INT NOT NULL,
  part INT NOT NULL DEFAULT 1,
  bucket_key VARCHAR(255) NOT NULL,
  source_ref VARCHAR(500),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (summary_sheet_id),
  UNIQUE KEY summary_sheets_bucket_key (bucket_key),
  KEY summary_sheets_range (start_mishna, end_mishna),
  FOREIGN KEY (start_mishna) REFERENCES mishnayos_table(mishna_id),
  FOREIGN KEY (end_mishna) REFERENCES mishnayos_table(mishna_id)
) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- WhatsApp inbox for the Time4Tefilla intake; see db/migrations/004_whatsapp_inbox.sql.
-- Forwarded audio and text messages wait here until an audio and a title from
-- the same sender are paired into one shiur.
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
