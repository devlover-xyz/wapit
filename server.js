#!/usr/bin/env node
/**
 * WAPit: "Mailpit for WhatsApp".
 *
 * A local server that imitates the HTTP APIs of WhatsApp gateways (WAHA,
 * OpenWA, Fonnte, Dripsender and the official WhatsApp Cloud API). Messages
 * your app sends never reach real WhatsApp: they are captured and shown in a
 * web inbox. From the inbox, fake numbers can reply, and each reply is
 * delivered to your app's webhook in that provider's own format (signed with
 * the provider's HMAC scheme).
 *
 * Zero dependencies, Node 20+. Configuration is read from the environment
 * (see README.md or `node server.js --help`).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const HELP = `WAPit ${VERSION}: a fake WhatsApp gateway with a web inbox, for local development.

Usage: wapit [--help] [--version]

Environment:
  PORT                 Port for the API and the web UI           (default 3025)
  WAPIT_HOST           Interface to bind                         (default 0.0.0.0)
  WAPIT_DATA_DIR       Where state.json and media/ are stored    (default ./data)
  WAPIT_PUBLIC_URL     Base URL used in media links in webhooks  (default http://localhost:PORT)
  WAPIT_COUNTRY        Country code for numbers starting with 0  (default 62)
  WAPIT_UI_AUTH        "user:password" to protect the web UI and /wapit/v1 API
  WAPIT_MAX_MESSAGES   Messages kept before the oldest are pruned (default 5000)
`;
if (process.argv.includes('--help') || process.argv.includes('-h')) { process.stdout.write(HELP); process.exit(0); }
if (process.argv.includes('--version') || process.argv.includes('-v')) { console.log(VERSION); process.exit(0); }

const PORT = Number(process.env.PORT || 3025);
const HOST = process.env.WAPIT_HOST || '0.0.0.0';
const UI_AUTH = process.env.WAPIT_UI_AUTH || '';
const DATA_DIR = path.resolve(process.env.WAPIT_DATA_DIR || path.join(ROOT, 'data'));
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC_URL = (process.env.WAPIT_PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const COUNTRY = process.env.WAPIT_COUNTRY || '62';
const MAX_MESSAGES = Number(process.env.WAPIT_MAX_MESSAGES || 5000);
const MAX_REQUESTS = 300;
const PROVIDERS = ['waha', 'openwa', 'fonnte', 'dripsender', 'cloud'];

fs.mkdirSync(MEDIA_DIR, { recursive: true });

/* ------------------------------------------------------------------ state */

let state = { instances: {}, contacts: {}, messages: [], requests: [], seq: 0 };
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
} catch {}
const typing = {}; // `${instance}|${phone}` -> timestamp (not persisted)

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const tmp = STATE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, STATE_FILE);
    } catch (e) {
      console.error(`WAPit: could not save state: ${e.message}`);
    }
  }, 200);
}

const sse = new Set();
function broadcast(event) {
  save();
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of sse) res.write(data);
}

const rid = (n = 10) => crypto.randomBytes(n).toString('hex').toUpperCase().slice(0, n * 2);
const now = () => Date.now();
const mediaId = () => String(crypto.randomInt(1e9, 9e9)) + String(crypto.randomInt(1e5, 1e6));

function digits(value) {
  let d = String(value ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');
  if (d.startsWith('0')) d = COUNTRY + d.slice(1);
  return d;
}

function fakeNumber() {
  // <country>800…: a toll-free style prefix that is never a real mobile number.
  let n;
  do n = `${COUNTRY}800${String(crypto.randomInt(0, 1e8)).padStart(8, '0')}`;
  while (Object.values(state.contacts).some((c) => c[n]));
  return n;
}

function instance(provider, id, label) {
  const key = `${provider}:${id}`;
  if (!state.instances[key]) {
    state.instances[key] = {
      key, provider, id: String(id),
      name: label || `${provider.toUpperCase()} · ${String(id).slice(0, 24)}`,
      number: fakeNumber(),
      pushName: 'WAPit',
      webhooks: [], // [{url, secret, events}]
      config: {},
      failMode: false,
      created: now(),
    };
    broadcast({ type: 'instance' });
  }
  return state.instances[key];
}

function contact(inst, phone, name) {
  const book = (state.contacts[inst.key] ||= {});
  if (!book[phone]) book[phone] = { phone, name: name || null, created: now() };
  else if (name && !book[phone].name) book[phone].name = name;
  return book[phone];
}

function addMessage(inst, msg) {
  const full = {
    seq: ++state.seq, id: msg.id || rid(), instance: inst.key, ts: now(),
    type: 'text', body: '', media: null, status: msg.direction === 'out' ? 'sent' : 'received',
    ...msg,
  };
  contact(inst, full.phone);
  delete typing[`${inst.key}|${full.phone}`];
  state.messages.push(full);
  if (state.messages.length > MAX_MESSAGES) state.messages.splice(0, state.messages.length - MAX_MESSAGES);
  broadcast({ type: 'message', instance: inst.key, phone: full.phone });
  return full;
}

/* ------------------------------------------------------------- http utils */

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  const type = String(req.headers['content-type'] || '');
  let body = {};
  let files = [];
  try {
    if (type.includes('application/json')) body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
    else if (type.includes('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
    else if (type.includes('multipart/form-data')) ({ body, files } = multipart(raw, type));
    else if (raw.length) body = JSON.parse(raw.toString('utf8'));
  } catch {
    body = { _raw: raw.toString('utf8').slice(0, 5000) };
  }
  return { raw, body, files };
}

function multipart(raw, type) {
  const boundary = '--' + (type.match(/boundary="?([^";]+)"?/) || [])[1];
  const body = {};
  const files = [];
  let pos = raw.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length + 2;
    const next = raw.indexOf(boundary, start);
    if (next === -1) break;
    const part = raw.subarray(start, next - 2);
    const sep = part.indexOf('\r\n\r\n');
    const head = part.subarray(0, sep).toString('utf8');
    const content = part.subarray(sep + 4);
    const name = (head.match(/name="([^"]*)"/) || [])[1];
    const filename = (head.match(/filename="([^"]*)"/) || [])[1];
    const ctype = (head.match(/content-type:\s*([^\r\n]+)/i) || [])[1];
    if (filename !== undefined) files.push({ field: name, filename, mimetype: ctype || 'application/octet-stream', data: content });
    else if (name) body[name] = content.toString('utf8');
    pos = next;
  }
  return { body, files };
}

function send(res, status, data, headers = {}) {
  const isBuf = Buffer.isBuffer(data);
  res.writeHead(status, {
    'content-type': isBuf ? 'application/octet-stream' : 'application/json',
    'access-control-allow-origin': '*',
    ...headers,
  });
  res.end(isBuf ? data : status === 204 ? undefined : JSON.stringify(data));
}

function storeFile(name, mimetype, data) {
  const file = `${rid(6)}-${String(name || 'file').replace(/[^\w.\-]+/g, '_')}`;
  fs.writeFileSync(path.join(MEDIA_DIR, file), data);
  return { file, url: `${PUBLIC_URL}/media/${file}`, filename: name, mimetype };
}

function mimeOf(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
    mp4: 'video/mp4', ogg: 'audio/ogg', mp3: 'audio/mpeg', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', txt: 'text/plain', csv: 'text/csv' }[ext] || 'application/octet-stream';
}

function mediaFrom({ url, filename, mimetype, data }) {
  if (data) {
    const buf = Buffer.from(String(data).replace(/^data:[^,]+,/, ''), 'base64');
    return storeFile(filename || 'file', mimetype || mimeOf(filename), buf);
  }
  if (!url) return null;
  const name = filename || decodeURIComponent(String(url).split('?')[0].split('/').pop() || 'file');
  return { url, filename: name, mimetype: mimetype || mimeOf(name) };
}

const kindOf = (media, fallback = 'document') => !media ? 'text'
  : media.mimetype?.startsWith('image/') ? 'image'
  : media.mimetype?.startsWith('video/') ? 'video'
  : media.mimetype?.startsWith('audio/') ? 'audio' : fallback;

/* --------------------------------------------------------- outbound (API) */

function failIfAsked(inst) {
  if (inst.failMode) {
    const err = new Error('WAPit: failure mode is on for this instance (simulated gateway error)');
    err.status = 500;
    throw err;
  }
}

function outbound(inst, { to, body, media, type, raw }) {
  failIfAsked(inst);
  const phone = digits(to);
  if (phone.length < 8) {
    const err = new Error(`Invalid number: ${to}`);
    err.status = 400;
    throw err;
  }
  const msg = addMessage(inst, { direction: 'out', phone, body: body ?? '', media, type: type || kindOf(media), raw });
  scheduleAck(inst, msg, 'delivered', 800);
  return msg;
}

/* ----------------------------------------------------- outgoing webhooks */

function sign(provider, secret, payload) {
  if (!secret) return {};
  if (provider === 'waha') return { 'X-Webhook-Hmac': crypto.createHmac('sha512', secret).update(payload).digest('hex'), 'X-Webhook-Hmac-Algorithm': 'sha512' };
  if (provider === 'openwa') return { 'X-OpenWA-Signature': 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex') };
  if (provider === 'cloud') return { 'X-Hub-Signature-256': 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex') };
  return { 'X-WAPit-Signature': 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex') };
}

async function deliver(inst, event, body, extraHeaders = {}) {
  const hooks = inst.webhooks.filter((h) => h.url && (!h.events?.length || h.events.includes('*') || h.events.includes(event)));
  const results = [];
  for (const hook of hooks) {
    const payload = JSON.stringify(body);
    const started = now();
    try {
      const res = await fetch(hook.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'WAPit/1.0', ...sign(inst.provider, hook.secret, payload), ...extraHeaders },
        body: payload,
        signal: AbortSignal.timeout(15000),
      });
      const text = (await res.text()).slice(0, 2000);
      results.push({ url: hook.url, status: res.status, ok: res.ok, response: text, ms: now() - started });
    } catch (e) {
      results.push({ url: hook.url, status: 0, ok: false, response: String(e.cause?.message || e.message), ms: now() - started });
    }
  }
  logRequest({ dir: 'webhook', instance: inst.key, provider: inst.provider, method: 'POST', path: event, body, results });
  return results;
}

function chatId(phone) { return `${phone}@c.us`; }

function inboundPayload(inst, msg, contactName) {
  const ts = Math.floor(msg.ts / 1000);
  const media = msg.media ? { url: msg.media.url, mimetype: msg.media.mimetype, filename: msg.media.filename } : null;
  switch (inst.provider) {
    case 'waha':
      return ['message', {
        id: 'evt_' + rid(8), timestamp: msg.ts, event: 'message', session: inst.id, engine: 'WEBJS',
        me: { id: chatId(inst.number), pushName: inst.pushName },
        payload: {
          id: msg.id, timestamp: ts, from: chatId(msg.phone), fromMe: false, to: chatId(inst.number),
          body: msg.body, hasMedia: !!media, media, ack: 1, ackName: 'SERVER',
          _data: { notifyName: contactName || undefined },
        },
      }, {}];
    case 'openwa':
      return ['message.received', {
        event: 'message.received', sessionId: inst.id, timestamp: new Date(msg.ts).toISOString(),
        data: {
          id: msg.id, from: chatId(msg.phone), to: chatId(inst.number), body: msg.body, type: msg.type,
          fromMe: false, isGroup: false, kind: 'individual', senderPhone: msg.phone, timestamp: ts,
          contact: { pushname: contactName || undefined }, media,
        },
      }, { 'X-OpenWA-Event': 'message.received', 'X-OpenWA-Idempotency-Key': msg.id }];
    case 'fonnte':
      return ['message', {
        device: inst.number, sender: msg.phone, message: msg.body, text: msg.body, member: '', name: contactName || '',
        location: '', url: media?.url || '', filename: media?.filename || '', extension: media ? media.filename.split('.').pop() : '',
        inboxid: msg.id,
      }, {}];
    case 'dripsender':
      return ['message', {
        event: 'message', device: inst.number, phone: msg.phone, name: contactName || '', text: msg.body,
        message: msg.body, media_url: media?.url || null, id: msg.id, timestamp: ts,
      }, {}];
    case 'cloud': {
      const m = { from: msg.phone, id: msg.id, timestamp: String(ts), type: msg.type };
      if (msg.type === 'text') m.text = { body: msg.body };
      else m[msg.type] = { id: msg.mediaId, mime_type: media.mimetype, sha256: msg.sha256, filename: media.filename, caption: msg.body || undefined };
      return ['messages', {
        object: 'whatsapp_business_account',
        entry: [{ id: inst.config.wabaId || 'WAPIT_WABA', changes: [{ field: 'messages', value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: inst.number, phone_number_id: inst.id },
          contacts: [{ profile: { name: contactName || msg.phone }, wa_id: msg.phone }],
          messages: [m],
        } }] }],
      }, {}];
    }
  }
}

const ACK = { sent: 1, delivered: 2, read: 3 };
function scheduleAck(inst, msg, status, delay) {
  setTimeout(() => ack(inst, msg, status), delay);
}
function ack(inst, msg, status) {
  if (ACK[status] <= (ACK[msg.status] ?? 0)) return;
  msg.status = status;
  broadcast({ type: 'ack', instance: inst.key, phone: msg.phone });
  if (inst.provider === 'cloud') {
    deliver(inst, 'statuses', {
      object: 'whatsapp_business_account',
      entry: [{ id: inst.config.wabaId || 'WAPIT_WABA', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp', metadata: { display_phone_number: inst.number, phone_number_id: inst.id },
        statuses: [{ id: msg.id, status, timestamp: String(Math.floor(now() / 1000)), recipient_id: msg.phone }],
      } }] }],
    });
  } else if (inst.provider === 'waha') {
    deliver(inst, 'message.ack', {
      id: 'evt_' + rid(8), timestamp: now(), event: 'message.ack', session: inst.id,
      payload: { id: msg.id, from: chatId(msg.phone), fromMe: true, ack: ACK[status] + 1, ackName: status.toUpperCase() },
    });
  }
}

/* ------------------------------------------------------------ request log */

function logRequest(entry) {
  state.requests.push({ ts: now(), id: rid(4), ...entry });
  if (state.requests.length > MAX_REQUESTS) state.requests.splice(0, state.requests.length - MAX_REQUESTS);
  broadcast({ type: 'request' });
}

/* ----------------------------------------------------------- provider API */

const routes = [];
const route = (method, pattern, provider, handler) => routes.push({ method, pattern, provider, handler });

// ---- WAHA (devlikeapro/waha) ------------------------------------------------
const wahaSession = (inst) => ({
  name: inst.id, status: inst.config.status || 'WORKING',
  me: { id: chatId(inst.number), pushName: inst.pushName },
  engine: { engine: 'WEBJS' },
  config: { ...(inst.config.waha || {}), webhooks: inst.webhooks.map((h) => ({ url: h.url, events: h.events || ['message'], hmac: h.secret ? { key: h.secret } : undefined })) },
});
const wahaMsg = (msg) => ({ id: msg.id, _data: { id: { fromMe: true, remote: chatId(msg.phone), id: msg.id.split('_').pop(), _serialized: msg.id } }, timestamp: Math.floor(msg.ts / 1000), from: chatId(msg.phone), fromMe: true, body: msg.body, ack: 1 });
function wahaWithId(inst, b, extra) {
  const phone = digits(b.chatId);
  failIfAsked(inst);
  const id = `true_${phone}@c.us_${rid(10)}`;
  return addAndAck(inst, { id, direction: 'out', phone, raw: b, ...extra });
}
function addAndAck(inst, msg) {
  if (digits(msg.phone).length < 8) { const e = new Error(`Invalid number: ${msg.phone}`); e.status = 400; throw e; }
  const m = addMessage(inst, { ...msg, type: msg.type || kindOf(msg.media) });
  scheduleAck(inst, m, 'delivered', 800);
  return m;
}

route('GET', /^\/api\/sessions\/?$/, 'waha', () => Object.values(state.instances).filter((i) => i.provider === 'waha').map(wahaSession));
route('POST', /^\/api\/sessions\/?$/, 'waha', (_, b) => {
  const inst = instance('waha', b.name || 'default');
  applyWahaConfig(inst, b.config);
  return [201, wahaSession(inst)];
});
route('GET', /^\/api\/sessions\/([^/]+)\/?$/, 'waha', (m) => wahaSession(instance('waha', m[1])));
route('PUT', /^\/api\/sessions\/([^/]+)\/?$/, 'waha', (m, b) => {
  const inst = instance('waha', m[1]);
  applyWahaConfig(inst, b.config);
  broadcast({ type: 'instance' });
  return wahaSession(inst);
});
route('DELETE', /^\/api\/sessions\/([^/]+)\/?$/, 'waha', (m) => { instance('waha', m[1]).config.status = 'STOPPED'; broadcast({ type: 'instance' }); return {}; });
for (const action of ['start', 'restart', 'stop', 'logout']) {
  route('POST', new RegExp(`^/api/sessions/([^/]+)/${action}/?$`), 'waha', (m) => {
    const inst = instance('waha', m[1]);
    inst.config.status = action === 'stop' ? 'STOPPED' : action === 'logout' ? 'SCAN_QR_CODE' : 'WORKING';
    broadcast({ type: 'instance' });
    return wahaSession(inst);
  });
}
route('GET', /^\/api\/sessions\/([^/]+)\/me\/?$/, 'waha', (m) => wahaSession(instance('waha', m[1])).me);
route('GET', /^\/api\/([^/]+)\/auth\/qr\/?$/, 'waha', (m) => {
  const inst = instance('waha', m[1]);
  inst.config.status = 'WORKING'; // the "scan" succeeds immediately
  broadcast({ type: 'instance' });
  return { mimetype: 'image/png', data: QR_PNG };
});
route('GET', /^\/api\/([^/]+)\/lids\/([^/]+)\/?$/, 'waha', (m) => ({ lid: decodeURIComponent(m[2]), pn: `${digits(decodeURIComponent(m[2]))}@c.us` }));
route('POST', /^\/api\/sendText\/?$/, 'waha', (_, b) => wahaMsg(wahaWithId(instance('waha', b.session || 'default'), b, { body: b.text })));
for (const kind of ['sendFile', 'sendImage', 'sendVideo', 'sendVoice']) {
  route('POST', new RegExp(`^/api/${kind}/?$`), 'waha', (_, b) => {
    const media = mediaFrom(b.file || {});
    return wahaMsg(wahaWithId(instance('waha', b.session || 'default'), b, { body: b.caption || '', media, type: kind === 'sendFile' ? 'document' : undefined }));
  });
}
route('POST', /^\/api\/(startTyping|stopTyping)\/?$/, 'waha', (m, b) => {
  const inst = instance('waha', b.session || 'default');
  const k = `${inst.key}|${digits(b.chatId)}`;
  if (m[1] === 'startTyping') typing[k] = now(); else delete typing[k];
  broadcast({ type: 'typing' });
  return { result: true };
});
route('POST', /^\/api\/sendSeen\/?$/, 'waha', () => ({ result: true }));
route('GET', /^\/api\/files\/(.+)$/, 'waha', (m) => serveMedia(m[1].split('/').pop()));

function applyWahaConfig(inst, config) {
  if (!config) return;
  const { webhooks, ...rest } = config;
  inst.config.waha = rest;
  if (Array.isArray(webhooks)) inst.webhooks = webhooks.map((h) => ({ url: h.url, secret: h.hmac?.key || '', events: h.events || ['message'] }));
}

// ---- OpenWA -----------------------------------------------------------------
route('GET', /^\/api\/sessions\/([^/]+)\/status\/?$/, 'openwa', (m) => { const i = instance('openwa', m[1]); return { success: true, data: { id: i.id, status: 'ready', phone: i.number } }; });
route('POST', /^\/api\/sessions\/([^/]+)\/messages\/send-(text|document|image|video|audio)\/?$/, 'openwa', (m, b) => {
  const inst = instance('openwa', m[1]);
  const media = m[2] === 'text' ? null : mediaFrom({ url: b.url || b.mediaUrl, filename: b.filename, mimetype: b.mimetype, data: b.base64 || b.data });
  const msg = outbound(inst, { to: b.chatId || b.to || b.phone, body: m[2] === 'text' ? b.text : b.caption || '', media, type: m[2] === 'text' ? 'text' : m[2], raw: b });
  return { success: true, data: { id: msg.id, messageId: msg.id, chatId: chatId(msg.phone), timestamp: Math.floor(msg.ts / 1000) } };
});
route('GET', /^\/api\/sessions\/([^/]+)\/messages\/([^/]+)\/([^/]+)\/media\/?$/, 'openwa', (m) => {
  const msg = state.messages.find((x) => x.id === decodeURIComponent(m[3]));
  return msg?.media?.file ? serveMedia(msg.media.file) : [404, { success: false, message: 'media not found' }];
});

// ---- Fonnte -----------------------------------------------------------------
route('POST', /^\/send\/?$/, 'fonnte', (_, b, req, files) => {
  if (b.api_key !== undefined && !req.headers.authorization) return dripsenderSend(b);
  const token = req.headers.authorization || b.token || 'no-token';
  const inst = instance('fonnte', String(token).slice(0, 40));
  const country = b.countryCode ?? COUNTRY;
  const upload = files.find((f) => f.field === 'file');
  const media = upload ? storeFile(b.filename || upload.filename, upload.mimetype, upload.data) : mediaFrom({ url: b.url, filename: b.filename });
  const targets = String(b.target || '').split(',').map((t) => t.split('|')[0].trim()).filter(Boolean);
  if (!targets.length) return [200, { status: false, reason: 'target invalid' }];
  if (inst.failMode) return [200, { status: false, reason: 'WAPit: failure mode is on (simulated)' }];
  const ids = targets.map((t) => {
    const phone = t.startsWith('0') && country !== '0' ? country + t.slice(1).replace(/\D/g, '') : digits(t);
    return outbound(inst, { to: phone, body: b.message || '', media, raw: { ...b, token: undefined } }).id;
  });
  return { detail: 'success! message in queue', id: ids, process: 'pending', requestid: crypto.randomInt(1e8), status: true, target: targets };
});
route('POST', /^\/(device|validate)\/?$/, 'fonnte', (m, b, req) => {
  const inst = instance('fonnte', String(req.headers.authorization || 'no-token').slice(0, 40));
  return m[1] === 'device'
    ? { device: inst.number, device_status: 'connect', name: inst.name, quota: '999', status: true }
    : { status: true, registered: String(b.target || '').split(','), not_registered: [] };
});

// ---- Dripsender -------------------------------------------------------------
function dripsenderSend(b) {
  const inst = instance('dripsender', String(b.api_key || 'no-key').slice(0, 40));
  const media = mediaFrom({ url: b.media_url });
  const msg = outbound(inst, { to: b.phone, body: b.text || '', media, raw: { ...b, api_key: undefined } });
  return { ok: true, message: 'Message sent', data: { id: msg.id, phone: msg.phone } };
}
route('POST', /^\/dripsender\/send\/?$/, 'dripsender', (_, b) => dripsenderSend(b));

// ---- WhatsApp Cloud API (official, Meta) -------------------------------------
route('POST', /^\/(v\d+\.\d+)\/([^/]+)\/messages\/?$/, 'cloud', (m, b) => {
  const inst = instance('cloud', m[2]);
  if (b.status === 'read' && b.message_id) return { success: true };
  let body = '';
  let media = null;
  const t = b.type || 'text';
  if (t === 'text') body = b.text?.body || '';
  else if (t === 'template') body = renderTemplate(b.template);
  else if (t === 'interactive') body = [b.interactive?.header?.text && `*${b.interactive.header.text}*`, b.interactive?.body?.text, b.interactive?.footer?.text && `_${b.interactive.footer.text}_`,
    ...(b.interactive?.action?.buttons || []).map((x) => `[ ${x.reply?.title || x.title} ]`)].filter(Boolean).join('\n');
  else if (b[t]) {
    const o = b[t];
    const stored = o.id && (state.uploads?.[o.id] || state.messages.find((x) => x.mediaId === o.id)?.media);
    media = stored || mediaFrom({ url: o.link, filename: o.filename });
    body = o.caption || '';
  }
  const msg = outbound(inst, { to: b.to, body, media, type: t === 'template' || t === 'interactive' ? 'text' : kindOf(media), raw: b });
  msg.id = 'wamid.' + Buffer.from(rid(16)).toString('base64');
  save();
  return { messaging_product: 'whatsapp', contacts: [{ input: b.to, wa_id: msg.phone }], messages: [{ id: msg.id }] };
});
route('POST', /^\/(v\d+\.\d+)\/([^/]+)\/media\/?$/, 'cloud', (m, b, req, files) => {
  const f = files.find((x) => x.field === 'file');
  if (!f) return [400, { error: { message: 'file is required' } }];
  const media = storeFile(f.filename, b.type || f.mimetype, f.data);
  const id = mediaId();
  state.uploads = { ...(state.uploads || {}), [id]: media };
  save();
  return { id };
});
route('GET', /^\/(v\d+\.\d+)\/(\d+)\/?$/, 'cloud', (m) => {
  const media = state.uploads?.[m[2]] || state.messages.find((x) => x.mediaId === m[2])?.media;
  return media ? { messaging_product: 'whatsapp', url: media.url, mime_type: media.mimetype, id: m[2], file_size: fs.statSync(path.join(MEDIA_DIR, media.file)).size }
    : [404, { error: { message: 'Unsupported get request', code: 100 } }];
});

function renderTemplate(tpl = {}) {
  const params = (tpl.components || []).flatMap((c) => (c.parameters || []).map((p) => p.text ?? p.currency?.fallback_value ?? p.date_time?.fallback_value ?? p.type));
  return `📋 *Template:* ${tpl.name} (${tpl.language?.code || '-'})` + (params.length ? '\n' + params.map((p, i) => `{{${i + 1}}} = ${p}`).join('\n') : '');
}

/* ------------------------------------------------ web UI & WAPit REST API */

const ui = [];
const uiRoute = (method, pattern, handler) => ui.push({ method, pattern, handler });

uiRoute('GET', /^\/ui\/state$/, () => ({
  publicUrl: PUBLIC_URL,
  instances: Object.values(state.instances),
  contacts: state.contacts,
  messages: state.messages,
  typing: Object.entries(typing).filter(([, t]) => now() - t < 15000).map(([k]) => k),
}));
uiRoute('GET', /^\/ui\/requests$/, () => state.requests.slice().reverse());
uiRoute('POST', /^\/ui\/instances$/, (_, b) => {
  if (!PROVIDERS.includes(b.provider) || !b.id) return [422, { message: 'provider and id are required' }];
  const inst = instance(b.provider, b.id, b.name);
  return inst;
});
uiRoute('PATCH', /^\/ui\/instances\/([^/]+)$/, (m, b) => {
  const inst = state.instances[decodeURIComponent(m[1])];
  if (!inst) return [404, {}];
  for (const k of ['name', 'pushName', 'failMode']) if (b[k] !== undefined) inst[k] = b[k];
  if (b.number) inst.number = digits(b.number);
  if (Array.isArray(b.webhooks)) inst.webhooks = b.webhooks.filter((h) => h.url).map((h) => ({ url: h.url, secret: h.secret || '', events: h.events?.length ? h.events : undefined }));
  if (b.wabaId !== undefined) inst.config.wabaId = b.wabaId;
  broadcast({ type: 'instance' });
  return inst;
});
// [^/]+ and not .+, which would also swallow DELETE …/chats and …/chats/{phone}.
uiRoute('DELETE', /^\/ui\/instances\/([^/]+)$/, (m) => {
  const key = decodeURIComponent(m[1]);
  delete state.instances[key];
  delete state.contacts[key];
  state.messages = state.messages.filter((x) => x.instance !== key);
  broadcast({ type: 'instance' });
  return {};
});
uiRoute('POST', /^\/ui\/instances\/(.+)\/contacts$/, (m, b) => {
  const inst = state.instances[decodeURIComponent(m[1])];
  if (!inst) return [404, {}];
  const phone = b.phone ? digits(b.phone) : fakeNumber();
  const c = contact(inst, phone, b.name);
  if (b.name) c.name = b.name;
  broadcast({ type: 'contact' });
  return c;
});
uiRoute('DELETE', /^\/ui\/instances\/([^/]+)\/chats$/, (m) => {
  const key = decodeURIComponent(m[1]);
  state.messages = state.messages.filter((x) => x.instance !== key);
  delete state.contacts[key];
  broadcast({ type: 'message' });
  return {};
});
uiRoute('DELETE', /^\/ui\/instances\/([^/]+)\/chats\/(\d+)$/, (m) => {
  const key = decodeURIComponent(m[1]);
  state.messages = state.messages.filter((x) => !(x.instance === key && x.phone === m[2]));
  delete state.contacts[key]?.[m[2]];
  broadcast({ type: 'message' });
  return {};
});
uiRoute('POST', /^\/ui\/instances\/(.+)\/chats\/(\d+)\/read$/, (m) => {
  const inst = state.instances[decodeURIComponent(m[1])];
  for (const msg of state.messages) if (inst && msg.instance === inst.key && msg.phone === m[2] && msg.direction === 'out' && msg.status !== 'read') ack(inst, msg, 'read');
  return {};
});
async function inbound(inst, phone, { text = '', file = null, name = null } = {}) {
  const c = contact(inst, phone, name);
  const media = file ? mediaFrom({ data: file.data, filename: file.name, mimetype: file.type }) : null;
  const id = inst.provider === 'cloud' ? 'wamid.' + Buffer.from(rid(16)).toString('base64')
    : inst.provider === 'waha' ? `false_${phone}@c.us_${rid(10)}` : rid(12);
  const msg = addMessage(inst, { id, direction: 'in', phone, body: text, media, type: kindOf(media) });
  if (media && inst.provider === 'cloud') {
    msg.mediaId = mediaId();
    msg.sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(MEDIA_DIR, media.file))).digest('base64');
  }
  const [event, payload, headers] = inboundPayload(inst, msg, c.name);
  msg.webhook = inst.webhooks.length ? { pending: true } : { results: [] };
  broadcast({ type: 'message' });
  msg.webhook = { results: await deliver(inst, event, payload, headers) };
  broadcast({ type: 'message' });
  return msg;
}

uiRoute('POST', /^\/ui\/instances\/(.+)\/chats\/(\d+)\/reply$/, async (m, b) => {
  const inst = state.instances[decodeURIComponent(m[1])];
  if (!inst) return [404, {}];
  return inbound(inst, m[2], { text: b.text || '', file: b.file });
});
uiRoute('DELETE', /^\/ui\/messages$/, () => {
  state.messages = [];
  state.requests = [];
  for (const k of Object.keys(state.contacts)) state.contacts[k] = Object.fromEntries(Object.entries(state.contacts[k]).filter(([, c]) => c.name));
  broadcast({ type: 'message' });
  return {};
});

// ---- WAPit REST API (stable; for end-to-end tests) ---------------------------
function findInstance(ref) {
  if (!ref) return null;
  return state.instances[ref] || Object.values(state.instances).find((i) => i.id === ref) || null;
}
const publicMessage = (m) => ({
  id: m.id, instance: m.instance, provider: state.instances[m.instance]?.provider, direction: m.direction,
  phone: m.phone, type: m.type, body: m.body, media: m.media ? { url: m.media.url, filename: m.media.filename, mimetype: m.media.mimetype } : null,
  status: m.status, timestamp: new Date(m.ts).toISOString(), webhook: m.webhook?.results,
});
uiRoute('GET', /^\/wapit\/v1\/instances$/, () => Object.values(state.instances));
uiRoute('GET', /^\/wapit\/v1\/messages$/, (m, b, req) => {
  const q = new URL(req.url, PUBLIC_URL).searchParams;
  const inst = q.get('instance') ? findInstance(q.get('instance')) : null;
  if (q.get('instance') && !inst) return [];
  const phone = q.get('phone') ? digits(q.get('phone')) : null;
  const search = (q.get('search') || '').toLowerCase();
  const since = q.get('since') ? Date.parse(q.get('since')) : 0;
  const list = state.messages.filter((x) => (!inst || x.instance === inst.key)
    && (!q.get('provider') || x.instance.startsWith(q.get('provider') + ':'))
    && (!phone || x.phone === phone) && (!q.get('direction') || x.direction === q.get('direction'))
    && (!search || (x.body || '').toLowerCase().includes(search)) && x.ts >= since);
  return list.slice(-Number(q.get('limit') || 50)).reverse().map(publicMessage);
});
uiRoute('DELETE', /^\/wapit\/v1\/messages$/, (m, b, req) => {
  const inst = findInstance(new URL(req.url, PUBLIC_URL).searchParams.get('instance'));
  state.messages = inst ? state.messages.filter((x) => x.instance !== inst.key) : [];
  broadcast({ type: 'message' });
  return { deleted: true };
});
uiRoute('POST', /^\/wapit\/v1\/inbound$/, async (m, b) => {
  const inst = findInstance(b.instance);
  if (!inst) return [404, { message: `Unknown instance: ${b.instance}` }];
  const phone = b.phone ? digits(b.phone) : fakeNumber();
  return publicMessage(await inbound(inst, phone, { text: b.text || '', name: b.name, file: b.file }));
});

/* ------------------------------------------------------------- dispatcher */

function serveMedia(file) {
  const p = path.join(MEDIA_DIR, path.basename(decodeURIComponent(file)));
  if (!fs.existsSync(p)) return [404, { message: 'not found' }];
  return { __file: p, mimetype: mimeOf(p) };
}

const QR_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, PUBLIC_URL);
  const p = url.pathname;

  if (req.method === 'OPTIONS') return send(res, 204, null, { 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' });

  if (p === '/health') return send(res, 200, { status: 'ok', name: 'wapit', version: VERSION });

  const isUi = p === '/' || p === '/index.html' || p.startsWith('/ui/') || p.startsWith('/wapit/');
  if (isUi && UI_AUTH && !authorized(req)) {
    return send(res, 401, { message: 'Authentication required' }, { 'www-authenticate': 'Basic realm="WAPit"' });
  }

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(ROOT, 'public', 'index.html')));
  }
  if (req.method === 'GET' && p === '/ui/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    sse.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    return req.on('close', () => { sse.delete(res); clearInterval(ping); });
  }
  if (req.method === 'GET' && p.startsWith('/media/')) return reply(res, serveMedia(p.slice(7)));
  const table = isUi ? ui : routes;
  const match = table.map((r) => [r, req.method === r.method && p.match(r.pattern)]).find(([, m]) => m);
  let parsed = { body: {}, files: [] };
  if (!['GET', 'HEAD'].includes(req.method)) parsed = await readBody(req);

  if (!match) {
    if (!isUi) logRequest({ dir: 'api', method: req.method, path: p + url.search, body: parsed.body, status: 404, response: { message: 'WAPit: endpoint not emulated' } });
    return send(res, 404, { message: `WAPit: endpoint ${req.method} ${p} is not emulated (yet)` });
  }

  const [r, m] = match;
  let status = 200;
  let result;
  try {
    result = await r.handler(m, parsed.body, req, parsed.files);
    if (Array.isArray(result) && typeof result[0] === 'number') [status, result] = result;
  } catch (e) {
    status = e.status || 500;
    result = { message: e.message, error: { message: e.message } };
    if (status === 500 && !e.status) console.error(e);
  }
  if (!isUi) {
    const inst = r.provider;
    logRequest({
      dir: 'api', provider: inst, method: req.method, path: p + url.search, status,
      headers: pick(req.headers, ['authorization', 'x-api-key', 'content-type']),
      body: redactFiles(parsed.body, parsed.files), response: result?.__file ? '[file]' : result,
    });
  }
  reply(res, result, status);
});

function authorized(req) {
  const [scheme, token] = String(req.headers.authorization || '').split(' ');
  if (scheme !== 'Basic' || !token) return false;
  const given = Buffer.from(Buffer.from(token, 'base64').toString('utf8'));
  const expected = Buffer.from(UI_AUTH);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function reply(res, result, status = 200) {
  if (Array.isArray(result) && typeof result[0] === 'number') [status, result] = result;
  if (result?.__file) {
    res.writeHead(200, { 'content-type': result.mimetype, 'access-control-allow-origin': '*' });
    return fs.createReadStream(result.__file).pipe(res);
  }
  send(res, status, result ?? {});
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k]).map((k) => [k, k === 'authorization' || k === 'x-api-key' ? String(o[k]).slice(0, 6) + '…' : o[k]]));
const redactFiles = (body, files) => files.length ? { ...body, _files: files.map((f) => `${f.filename} (${f.mimetype}, ${f.data.length} B)`) } : body;

server.listen(PORT, HOST, () => {
  console.log(`WAPit ${VERSION} is running → ${PUBLIC_URL}`);
  console.log(`  WAHA        WAHA_URL=${PUBLIC_URL}`);
  console.log(`  OpenWA      OPENWA_URL=${PUBLIC_URL}`);
  console.log(`  Fonnte      ${PUBLIC_URL}/send`);
  console.log(`  Dripsender  ${PUBLIC_URL}/dripsender/send`);
  console.log(`  Cloud API   ${PUBLIC_URL}/v21.0/{phone_number_id}/messages`);
  if (UI_AUTH) console.log('  Web UI is protected with basic auth (WAPIT_UI_AUTH)');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearTimeout(saveTimer);
    try { fs.writeFileSync(STATE_FILE, JSON.stringify(state)); } catch {}
    process.exit(0);
  });
}
