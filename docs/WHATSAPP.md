# WhatsApp intake for Time4Tefilla

The rabbi posts each Time4Tefilla shiur (audio + title) in an admin-only
WhatsApp group. The WhatsApp Cloud API can't read groups that a number joined
in the WhatsApp Business app, so an admin **forwards** the audio and the title
from their own WhatsApp to a dedicated **bot number** on the Cloud API (a
separate SIM, not the main Time4Torah number, which stays in the WhatsApp
Business app untouched). The webhook pairs
them and runs the existing Time4Tefilla pipeline (`src/services/tefilla`):
MP3 conversion → Castos episode → Mailchimp campaign, the same as the
`/admin/time4tefilla` upload page.

## Daily use

1. In the group, forward the rabbi's audio to the **bot number** chat.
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

### 2. Meta account, app and bot number

Needs a Facebook account (a bare one is fine; turn on two-factor auth) and a
phone number that is **not** registered on WhatsApp and can receive an SMS or
call (a pay-as-you-go SIM works). The main Time4Torah number is not used.

1. **Business portfolio**: at business.facebook.com, use Time4Torah's existing
   portfolio or create one.
2. **Developer account**: at developers.facebook.com, Get Started, logged in
   to Facebook; verify your phone and email.
3. **App**: create an app with the WhatsApp use case ("Connect with customers
   through WhatsApp"), linked to the portfolio.
4. **Test first**: WhatsApp → API Setup gives a free test number and a 24-hour
   token. Add your own phone as a recipient and send the `hello_world`
   template to check the setup. Note the **WhatsApp Business Account ID**.
5. **Bot number**: API Setup → Add phone number. Display name (e.g.
   "Time4Torah Bot"; Meta reviews it), then verify the SIM by SMS or call.
   Note its **Phone number ID**: `WHATSAPP_PHONE_NUMBER_ID`.
6. **Register it** (API only; choose a 6-digit PIN and keep it):

   ```
   curl -X POST "https://graph.facebook.com/v23.0/<PHONE_NUMBER_ID>/register" \
     -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
     -d '{"messaging_product":"whatsapp","pin":"<6 digits>"}'
   ```

7. **Payment method**: WhatsApp Manager → add one. Replies are service
   messages and the first 1,000 a month per number are free, so expect no
   charges.
8. **Permanent token**: Business Settings → Users → System users → add an
   Admin system user; assign it the app and the WhatsApp account (full
   control); generate a token with `whatsapp_business_messaging` and
   `whatsapp_business_management`, expiry Never: `WHATSAPP_ACCESS_TOKEN`.
9. **App secret**: App settings → Basic → App secret: `WHATSAPP_APP_SECRET`.
10. **Go live**: add a privacy policy URL (a page on time4torah.org) in App
    settings → Basic, then switch the app from Development to Live.
11. Choose any long random `WHATSAPP_VERIFY_TOKEN` (`openssl rand -hex 32`).

Business verification is not needed: its limits apply to messages the business
starts, and the bot only replies to messages sent to it.

### 3. Webhook

1. The server must be reachable over public HTTPS. For local testing, run a
   tunnel (`cloudflared tunnel --url http://localhost:3000` or
   `ngrok http 3000`) and use its URL.
2. WhatsApp → Configuration → Webhook: callback URL
   `https://<host>/webhooks/whatsapp`, verify token = `WHATSAPP_VERIFY_TOKEN`.
   Meta calls `GET /webhooks/whatsapp`, which echoes the challenge.
3. Subscribe to the **messages** field.
4. Subscribe the app to the WhatsApp account, or real numbers may not send
   webhooks:

   ```
   curl -X POST "https://graph.facebook.com/v23.0/<WABA_ID>/subscribed_apps" \
     -H "Authorization: Bearer <TOKEN>"
   ```

5. From your personal WhatsApp, send `HELP` to the bot number: it should reply.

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
