# Twilio Programmable Voice IVR

This project implements a Twilio Programmable Voice test flow:

- Accept an incoming call.
- Say: "Press 1 to be connected or press 2 to leave a voicemail."
- Pressing `1` forwards the call to a configured phone number.
- Pressing `2` records a voicemail.
- Voicemails are exposed as plain clickable public MP3 URLs.

## Endpoints

```text
GET /health
```

Railway healthcheck endpoint.

```text
GET/POST /voice
```

Returns the TwiML menu and gathers one DTMF digit.

```text
GET/POST /voice/menu
```

Routes the caller:

- `Digits=1`: forwards the call with `<Dial><Number>`.
- `Digits=2`: records a voicemail with `<Record>`.

```text
GET/POST /voice/recording-status
```

Receives Twilio recording status callbacks and stores voicemail metadata.

```text
GET /voicemails
```

Shows the latest voicemail recording links.

```text
GET /recordings/<RecordingSid>.mp3
```

Serves a Twilio recording as a plain public MP3 URL.

## Railway Deployment

The repo includes [railway.json](./railway.json), so Railway can deploy it as a Node service with:

```text
Builder: Railpack
Start command: npm start
Healthcheck path: /health
```

Railway provides `PORT`; the app listens on `0.0.0.0:$PORT`, which is required for public networking.

## Required Railway Variables

Set these in the Railway service **Variables** tab:

```bash
FORWARD_TO_NUMBER=+15551234567
TWILIO_CALLER_ID=+15557654321
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_SAY_VOICE=alice
TWILIO_SAY_LANGUAGE=en-US
```

Do not set `PORT` manually unless you intentionally configure a custom Railway port.
Do not set `HOST`; the app always binds to `0.0.0.0` for Railway compatibility.

`PUBLIC_BASE_URL` is optional on Railway. If it is not set, the app uses Railway's `RAILWAY_PUBLIC_DOMAIN` and automatically adds `https://`.

You may set it manually if you prefer:

```bash
PUBLIC_BASE_URL=https://your-service.up.railway.app
```

## Optional Railway Volume

Voicemail audio stays in Twilio. This app stores only voicemail metadata in `voicemails.json` so the `/voicemails` page can list recording links.

Railway's regular filesystem is ephemeral across deploys. To persist the voicemail list, mount a Railway volume and set:

```bash
VOICEMAIL_DATA_DIR=/data
```

Mount the Railway volume at:

```text
/data
```

The direct `/recordings/<RecordingSid>.mp3` route can still fetch from Twilio by recording SID even if local voicemail metadata is lost after a redeploy.

## Twilio Configuration

After Railway deploys and a public domain is generated, configure the Twilio phone number:

1. Open **Phone Numbers > Manage > Active numbers** in Twilio Console.
2. Select the Twilio number.
3. Under **Voice Configuration**, set **A call comes in** to **Webhook**.
4. Set the URL to:

```text
https://your-service.up.railway.app/voice
```

5. Set the method to `HTTP POST`.
6. Save.

## Testing

Call the Twilio number.

Option `1`:

1. Press `1`.
2. Confirm the call forwards to `FORWARD_TO_NUMBER`.

Option `2`:

1. Call the Twilio number again.
2. Press `2`.
3. Leave a voicemail.
4. Press `#` when finished.
5. Open:

```text
https://your-service.up.railway.app/voicemails
```

6. Copy the newest `/recordings/<RecordingSid>.mp3` link.

## Deliverables

Submit:

```text
Working Twilio phone number: +1XXXXXXXXXX
Forwarding number for option 1: +1XXXXXXXXXX
Voicemail recording URL for option 2: https://your-service.up.railway.app/recordings/RExxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.mp3
```

## Local Development

Copy the example env file:

```bash
cp .env.example .env
```

Fill in the required values, then run:

```bash
npm start
```

Run tests:

```bash
npm test
```

## Notes

Twilio recording media URLs can require Basic Auth. This app uses server-side Twilio credentials to proxy recording audio as a normal clickable MP3 link.

For a production voicemail system, add request signature validation, access control, retention rules, and recording consent handling. For this skills test, the app stays focused on the requested behavior.
