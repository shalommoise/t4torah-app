# WhatsApp intake for Time4Tefilla

The rabbi posts each Time4Tefilla shiur (audio + title) in an admin-only
WhatsApp group. The WhatsApp Cloud API can't read groups that a number joined
in the WhatsApp Business app, so an admin **forwards** the audio and the title
from their own WhatsApp to the Time4Torah business number. The webhook pairs
them and runs the existing Time4Tefilla pipeline (`src/services/tefilla`):
MP3 conversion → Castos episode → Mailchimp campaign, the same as the
`/admin/time4tefilla` upload page.

## Daily use

1. In the group, forward the rabbi's audio to the **Time4Torah** chat.
2. Forward his title message too, or type the title. Either order works, within
   `WHATSAPP_PAIR_WINDOW_MINUTES` (15 by default).
   - Or send the audio as a *document* with the title as its caption: one message.
3. The number replies:
   - `🎧 Got the audio. Now send its title.` (or the reverse for a title first)
   - `⏳ Got "…". Publishing (live)…`
   - `✅ "…" scheduled for 05:15 Mon 30 Nov.` or `❌ "…" failed at <stage>: <reason>`

Commands (a text on its own): `CANCEL` forgets a pending audio/title; `HELP`.

If several titles (or audios) are pending, the newest wins and the older ones
are dropped when the shiur starts; the `⏳` reply says how many. So a corrected
title is fine, and a stale one can't attach itself to the next shiur's audio.

Reactions (e.g. a 👍 on a reply) and WhatsApp system notices are ignored
without a reply; other unsupported messages (images, stickers…) get the help text.

Only numbers in `WHATSAPP_ALLOWED_SENDERS` are acted on or replied to.
Anything else is logged and ignored.

Sending the same shiur twice is safe: the pipeline's `send_log` refuses a shiur
number that already went out, and the reply says so.

## Flow

```
POST /webhooks/whatsapp
  → check X-Hub-Signature-256 (raw body, WHATSAPP_APP_SECRET) → 200 at once
  → background: allowed sender? → whatsapp_inbox (unique per message ID)
  → newest pending audio + newest title from that sender within the window
  → claim both rows; cancel the sender's other pending rows → download the audio (Graph API) → runTefillaPipeline
  → reply with the outcome → rows marked done / failed
```

Code: `src/routes/whatsappWebhookRouter.js`, `src/controllers/whatsappController.js`,
`src/services/whatsapp/` (signature, payload, client, intake),
`src/models/whatsappInboxModel.js`, `src/config/whatsapp.js`.

## One-off setup

### 1. Database

```
mysql -u <user> -p <database> < db/migrations/004_whatsapp_inbox.sql
```

### 2. Meta app and number (Coexistence)

1. At developers.facebook.com, create an app (type **Business**) and add the
   **WhatsApp** product, linked to Time4Torah's Meta Business portfolio.
2. Connect the existing number with the **Coexistence** option ("connect an
   existing WhatsApp Business app"), so the number keeps working in the
   WhatsApp Business app (groups stay in the app). The app must be opened at
   least every 13 days or the connection lapses.
3. Note the **Phone number ID** (WhatsApp → API Setup): `WHATSAPP_PHONE_NUMBER_ID`.
4. In Business Settings → System users, create a system user, give it the app
   and the WhatsApp account with `whatsapp_business_messaging`, and generate a
   **permanent token**: `WHATSAPP_ACCESS_TOKEN`. (The 24-hour token on the API
   Setup page is for quick tests only.)
5. App settings → Basic → **App secret**: `WHATSAPP_APP_SECRET`.
6. Choose any long random `WHATSAPP_VERIFY_TOKEN` (`openssl rand -hex 32`).

### 3. Webhook

1. The server must be reachable over public HTTPS. For local testing, run a
   tunnel (`cloudflared tunnel --url http://localhost:3000` or
   `ngrok http 3000`) and use its URL.
2. WhatsApp → Configuration → Webhook: callback URL
   `https://<host>/webhooks/whatsapp`, verify token = `WHATSAPP_VERIFY_TOKEN`.
   Meta calls `GET /webhooks/whatsapp`, which echoes the challenge.
3. Subscribe to the **messages** field.

### 4. Environment

See `.env.example` (WhatsApp section). Start with `WHATSAPP_TEFILLA_MODE=dry-run`,
then `test` (Castos TEST show + Mailchimp test audience), then `live`.
`TEFILLA_SEND_MODE` still caps what the server will do, as for the upload page.

## Hosting notes

- The webhook replies 200 immediately and finishes the shiur in the background
  (1–2 minutes: download, ffmpeg, Castos upload and processing, Mailchimp).
  On a platform that throttles CPU after the response (Cloud Run's default
  "CPU only during requests"), choose **CPU always allocated** and
  min instances = 1, or the background work may stall.
- ffmpeg must be installed on the server (as for the upload page).
- If the process restarts mid-shiur, its inbox rows stay `claimed` and the
  number never replied with an outcome: forward the audio and title again (the
  pipeline reuses an existing Castos episode with the same title and refuses
  a shiur already sent).

## Costs

Messages users send to the number are free. The replies are service messages
inside the 24-hour window that the forward opens; Meta charges for those only
past the monthly free allowance, so a few replies a day costs nothing.
