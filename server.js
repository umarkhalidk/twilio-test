import { createServer as createHttpServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function loadDotEnv(filePath = join(__dirname, '.env')) {
  if (!existsSync(filePath)) {
    return;
  }

  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const separatorIndex = trimmed.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

if (process.env.LOAD_DOTENV !== 'false') {
  loadDotEnv();
}

const DATA_DIR = process.env.VOICEMAIL_DATA_DIR || join(__dirname, 'data');
const VOICEMAILS_FILE = join(DATA_DIR, 'voicemails.json');

function parsePort(value, fallback = 3000) {
  const port = Number(value);
  if (Number.isInteger(port) && port > 0 && port < 65536) {
    return port;
  }

  return fallback;
}

function normalizeBaseUrl(value = '') {
  const trimmed = value.trim().replace(/\/$/, '');
  if (!trimmed) {
    return '';
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return `https://${trimmed}`;
}

const DEFAULT_CONFIG = {
  port: parsePort(process.env.PORT || 3000),
  host: '0.0.0.0',
  publicBaseUrl: normalizeBaseUrl(process.env.PUBLIC_BASE_URL || process.env.RAILWAY_PUBLIC_DOMAIN || ''),
  forwardToNumber: process.env.FORWARD_TO_NUMBER || '',
  callerId: process.env.TWILIO_CALLER_ID || '',
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID || '',
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN || '',
  sayVoice: process.env.TWILIO_SAY_VOICE || 'alice',
  sayLanguage: process.env.TWILIO_SAY_LANGUAGE || 'en-US'
};

function xmlEscape(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function htmlEscape(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function twiml(parts) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${parts.join('')}</Response>`;
}

function say(text, config = DEFAULT_CONFIG) {
  return `<Say voice="${xmlEscape(config.sayVoice)}" language="${xmlEscape(config.sayLanguage)}">${xmlEscape(text)}</Say>`;
}

function absoluteUrl(req, path, config = DEFAULT_CONFIG) {
  if (config.publicBaseUrl) {
    return `${config.publicBaseUrl}${path}`;
  }

  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}${path}`;
}

function publicRecordingUrl(recordingSid, req, config = DEFAULT_CONFIG) {
  return absoluteUrl(req, `/recordings/${encodeURIComponent(recordingSid)}.mp3`, config);
}

export function buildIncomingCallTwiML(actionUrl, config = DEFAULT_CONFIG) {
  return twiml([
    `<Gather input="dtmf" numDigits="1" action="${xmlEscape(actionUrl)}" method="POST" timeout="8">`,
    say('Press 1 to be connected or press 2 to leave a voicemail.', config),
    '</Gather>',
    say('We did not receive a selection. Goodbye.', config),
    '<Hangup/>'
  ]);
}

export function buildForwardTwiML(config = DEFAULT_CONFIG) {
  if (!config.forwardToNumber) {
    return twiml([
      say('The forwarding number is not configured. Goodbye.', config),
      '<Hangup/>'
    ]);
  }

  const callerId = config.callerId ? ` callerId="${xmlEscape(config.callerId)}"` : '';

  return twiml([
    say('Please hold while we connect you.', config),
    `<Dial answerOnBridge="true" timeout="30"${callerId}>`,
    `<Number>${xmlEscape(config.forwardToNumber)}</Number>`,
    '</Dial>',
    say('The call could not be completed. Goodbye.', config),
    '<Hangup/>'
  ]);
}

export function buildRecordTwiML(actionUrl, statusCallbackUrl, config = DEFAULT_CONFIG) {
  return twiml([
    say('Please leave your voicemail after the beep. Press pound when you are finished.', config),
    `<Record action="${xmlEscape(actionUrl)}" method="POST" maxLength="120" finishOnKey="#" playBeep="true" trim="trim-silence" recordingStatusCallback="${xmlEscape(statusCallbackUrl)}" recordingStatusCallbackMethod="POST" recordingStatusCallbackEvent="completed absent"/>`,
    say('We did not receive a recording. Goodbye.', config),
    '<Hangup/>'
  ]);
}

export function buildInvalidChoiceTwiML(redirectUrl, config = DEFAULT_CONFIG) {
  return twiml([
    say('That was not a valid choice. Please try again.', config),
    `<Redirect method="POST">${xmlEscape(redirectUrl)}</Redirect>`
  ]);
}

export function buildVoicemailCompleteTwiML(recordingSid, req, config = DEFAULT_CONFIG) {
  const url = recordingSid ? publicRecordingUrl(recordingSid, req, config) : '';
  const message = url
    ? `Thanks. Your voicemail has been saved. Goodbye.`
    : 'Thanks. Your voicemail has been saved. Goodbye.';

  return twiml([
    say(message, config),
    '<Hangup/>'
  ]);
}

async function parseBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1024 * 1024) {
      throw Object.assign(new Error('Request body too large'), { statusCode: 413 });
    }
  }
  return Object.fromEntries(new URLSearchParams(body));
}

async function readVoicemails() {
  if (!existsSync(VOICEMAILS_FILE)) {
    return [];
  }

  const raw = await readFile(VOICEMAILS_FILE, 'utf8');
  if (!raw.trim()) {
    return [];
  }

  return JSON.parse(raw);
}

async function saveVoicemail(entry) {
  await mkdir(DATA_DIR, { recursive: true });
  const voicemails = await readVoicemails();
  const existingIndex = voicemails.findIndex((item) => item.recordingSid === entry.recordingSid);

  if (existingIndex >= 0) {
    voicemails[existingIndex] = { ...voicemails[existingIndex], ...entry };
  } else {
    voicemails.unshift(entry);
  }

  await writeFile(VOICEMAILS_FILE, JSON.stringify(voicemails, null, 2));
}

async function findVoicemail(recordingSid) {
  const voicemails = await readVoicemails();
  return voicemails.find((item) => item.recordingSid === recordingSid);
}

function jsonResponse(res, statusCode, payload) {
  res.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload, null, 2));
}

function twimlResponse(res, body) {
  res.writeHead(200, { 'content-type': 'text/xml; charset=utf-8' });
  res.end(body);
}

function htmlResponse(res, body) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(body);
}

function textResponse(res, statusCode, body) {
  res.writeHead(statusCode, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(body);
}

async function handleVoicemailsPage(req, res, config) {
  const voicemails = await readVoicemails();
  const rows = voicemails.map((item) => {
    const recordingSid = htmlEscape(item.recordingSid);
    const callSid = htmlEscape(item.callSid || '');
    const from = htmlEscape(item.from || '');
    const duration = htmlEscape(item.duration || '');
    const createdAt = htmlEscape(item.createdAt || '');
    const href = htmlEscape(publicRecordingUrl(item.recordingSid, req, config));

    return `<tr><td><a href="${href}">${recordingSid}.mp3</a></td><td>${duration}</td><td>${from}</td><td>${callSid}</td><td>${createdAt}</td></tr>`;
  }).join('');

  htmlResponse(res, `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Twilio Voicemails</title>
  <style>
    body { font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 2rem; line-height: 1.45; color: #202124; }
    table { border-collapse: collapse; width: 100%; margin-top: 1rem; }
    th, td { border-bottom: 1px solid #dadce0; padding: 0.65rem; text-align: left; vertical-align: top; }
    th { font-size: 0.85rem; text-transform: uppercase; color: #5f6368; }
    a { color: #0b57d0; }
    .empty { color: #5f6368; margin-top: 1rem; }
  </style>
</head>
<body>
  <h1>Twilio Voicemails</h1>
  <p>Latest public recording links generated by this webhook.</p>
  ${voicemails.length ? `<table><thead><tr><th>Recording URL</th><th>Duration</th><th>From</th><th>Call SID</th><th>Saved</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="empty">No voicemails yet. Call your Twilio number, press 2, leave a message, then refresh.</p>'}
</body>
</html>`);
}

async function proxyRecording(req, res, recordingSid, config) {
  if (!config.twilioAccountSid || !config.twilioAuthToken) {
    textResponse(res, 500, 'TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are required to serve public recording URLs.');
    return;
  }

  const voicemail = await findVoicemail(recordingSid);
  const twilioRecordingUrl = voicemail?.twilioRecordingUrl
    || `https://api.twilio.com/2010-04-01/Accounts/${config.twilioAccountSid}/Recordings/${recordingSid}`;
  const mediaUrl = `${twilioRecordingUrl}.mp3`;
  const auth = Buffer.from(`${config.twilioAccountSid}:${config.twilioAuthToken}`).toString('base64');
  const upstream = await fetch(mediaUrl, {
    headers: {
      authorization: `Basic ${auth}`
    }
  });

  if (!upstream.ok) {
    textResponse(res, upstream.status, `Twilio recording fetch failed: ${upstream.status} ${upstream.statusText}`);
    return;
  }

  res.writeHead(200, {
    'content-type': upstream.headers.get('content-type') || 'audio/mpeg',
    'cache-control': 'public, max-age=300',
    'content-disposition': `inline; filename="${recordingSid}.mp3"`
  });

  const body = Buffer.from(await upstream.arrayBuffer());
  res.end(body);
}

async function route(req, res, config = DEFAULT_CONFIG) {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/') {
    jsonResponse(res, 200, {
      ok: true,
      endpoints: {
        incomingCallWebhook: absoluteUrl(req, '/voice', config),
        voicemailList: absoluteUrl(req, '/voicemails', config)
      }
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    jsonResponse(res, 200, { ok: true });
    return;
  }

  if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/voice') {
    twimlResponse(res, buildIncomingCallTwiML(absoluteUrl(req, '/voice/menu', config), config));
    return;
  }

  if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/voice/menu') {
    const params = req.method === 'POST' ? await parseBody(req) : Object.fromEntries(url.searchParams);

    if (params.Digits === '1') {
      twimlResponse(res, buildForwardTwiML(config));
      return;
    }

    if (params.Digits === '2') {
      twimlResponse(res, buildRecordTwiML(
        absoluteUrl(req, '/voice/voicemail-complete', config),
        absoluteUrl(req, '/voice/recording-status', config),
        config
      ));
      return;
    }

    twimlResponse(res, buildInvalidChoiceTwiML(absoluteUrl(req, '/voice', config), config));
    return;
  }

  if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/voice/voicemail-complete') {
    const params = req.method === 'POST' ? await parseBody(req) : Object.fromEntries(url.searchParams);

    if (params.RecordingSid) {
      await saveVoicemail({
        recordingSid: params.RecordingSid,
        callSid: params.CallSid || '',
        from: params.From || '',
        to: params.To || '',
        duration: params.RecordingDuration || '',
        status: 'action-callback',
        twilioRecordingUrl: params.RecordingUrl || '',
        publicUrl: publicRecordingUrl(params.RecordingSid, req, config),
        createdAt: new Date().toISOString()
      });
    }

    twimlResponse(res, buildVoicemailCompleteTwiML(params.RecordingSid, req, config));
    return;
  }

  if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/voice/recording-status') {
    const params = req.method === 'POST' ? await parseBody(req) : Object.fromEntries(url.searchParams);

    if (params.RecordingSid) {
      await saveVoicemail({
        recordingSid: params.RecordingSid,
        callSid: params.CallSid || '',
        from: params.From || '',
        to: params.To || '',
        duration: params.RecordingDuration || '',
        status: params.RecordingStatus || 'completed',
        twilioRecordingUrl: params.RecordingUrl || '',
        publicUrl: publicRecordingUrl(params.RecordingSid, req, config),
        createdAt: new Date().toISOString()
      });
    }

    jsonResponse(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/voicemails') {
    await handleVoicemailsPage(req, res, config);
    return;
  }

  const recordingMatch = url.pathname.match(/^\/recordings\/(RE[a-fA-F0-9]{32})\.mp3$/);
  if (req.method === 'GET' && recordingMatch) {
    await proxyRecording(req, res, recordingMatch[1], config);
    return;
  }

  textResponse(res, 404, 'Not found');
}

export function createServer(config = DEFAULT_CONFIG) {
  return createHttpServer(async (req, res) => {
    try {
      await route(req, res, config);
    } catch (error) {
      console.error(error);
      textResponse(res, error.statusCode || 500, error.message || 'Internal server error');
    }
  });
}

if (process.argv[1] === __filename) {
  const server = createServer(DEFAULT_CONFIG);
  server.listen(DEFAULT_CONFIG.port, DEFAULT_CONFIG.host, () => {
    console.log(`Twilio Voice webhook listening on http://${DEFAULT_CONFIG.host}:${DEFAULT_CONFIG.port}`);
    console.log(`Set your Twilio number's incoming call webhook to ${DEFAULT_CONFIG.publicBaseUrl || `https://<your-public-domain>`}/voice`);
  });
}
