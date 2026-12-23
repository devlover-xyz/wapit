// End-to-end tests: start WAPit on a random port with a temporary data dir,
// call each emulated provider API, and check the webhooks it delivers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 30000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wapit-test-'));
let server;
let hookServer;
let hookPort;
const hooks = [];

const json = async (method, url, body, headers = {}) => {
  const res = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  hookServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => { hooks.push({ url: req.url, headers: req.headers, raw, body: JSON.parse(raw) }); res.end('ok'); });
  });
  await new Promise((r) => hookServer.listen(0, '127.0.0.1', r));
  hookPort = hookServer.address().port;

  server = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, PORT: String(PORT), WAPIT_HOST: '127.0.0.1', WAPIT_DATA_DIR: dataDir, WAPIT_PUBLIC_URL: BASE },
    stdio: 'pipe',
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/health')).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('WAPit did not start');
});

after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await new Promise((resolve) => hookServer?.close(resolve) ?? resolve());
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
});

const waitForHook = async (predicate) => {
  for (let i = 0; i < 50; i++) {
    const hit = hooks.find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('webhook not received');
};

test('health and version', async () => {
  const { body } = await json('GET', '/health');
  assert.equal(body.status, 'ok');
  assert.match(body.version, /^\d+\.\d+\.\d+/);
});

test('WAHA: sendText is captured and webhook replies are HMAC-SHA512 signed', async () => {
  const session = await json('PUT', '/api/sessions/test', {
    name: 'test',
    config: { webhooks: [{ url: `http://127.0.0.1:${hookPort}/waha`, events: ['message'], hmac: { key: 'secret' } }] },
  });
  assert.equal(session.body.status, 'WORKING');
  assert.equal(session.body.config.webhooks[0].hmac.key, 'secret');

  const sent = await json('POST', '/api/sendText', { session: 'test', chatId: '6281200000001@c.us', text: 'Hello *there*' });
  assert.equal(sent.status, 200);
  assert.match(sent.body.id, /^true_6281200000001@c\.us_/);

  const { body: messages } = await json('GET', '/wapit/v1/messages?instance=test&direction=out');
  assert.equal(messages[0].body, 'Hello *there*');
  assert.equal(messages[0].provider, 'waha');

  await json('POST', '/wapit/v1/inbound', { instance: 'waha:test', phone: '6281200000001', text: 'Hi back', name: 'Budi' });
  const hook = await waitForHook((h) => h.url === '/waha');
  assert.equal(hook.body.event, 'message');
  assert.equal(hook.body.payload.from, '6281200000001@c.us');
  assert.equal(hook.body.payload.body, 'Hi back');
  assert.equal(hook.body.payload._data.notifyName, 'Budi');
  assert.equal(hook.headers['x-webhook-hmac'], crypto.createHmac('sha512', 'secret').update(hook.raw).digest('hex'));
});

test('OpenWA: send-document keeps the attachment', async () => {
  const res = await json('POST', '/api/sessions/s1/messages/send-document', {
    chatId: '6281200000002@c.us', url: 'https://example.com/inv.pdf', filename: 'inv.pdf', mimetype: 'application/pdf', caption: 'Invoice',
  });
  assert.equal(res.body.success, true);
  const { body } = await json('GET', '/wapit/v1/messages?instance=openwa:s1');
  assert.equal(body[0].type, 'document');
  assert.equal(body[0].media.filename, 'inv.pdf');
});

test('Fonnte: multiple targets and local numbers', async () => {
  const res = await fetch(BASE + '/send', {
    method: 'POST',
    headers: { authorization: 'TOKEN-1', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ target: '081200000003,081200000004', message: 'Hi', countryCode: '62' }),
  });
  const body = await res.json();
  assert.equal(body.status, true);
  assert.equal(body.id.length, 2);
  const { body: list } = await json('GET', '/wapit/v1/messages?provider=fonnte');
  assert.deepEqual(list.map((m) => m.phone).sort(), ['6281200000003', '6281200000004']);
});

test('Dripsender: /send with api_key', async () => {
  const res = await json('POST', '/send', { api_key: 'KEY', phone: '6281200000005', text: 'drip' });
  assert.equal(res.body.ok, true);
});

test('Cloud API: messages, signed inbound webhook and media download', async () => {
  const sent = await json('POST', '/v21.0/1111/messages', { messaging_product: 'whatsapp', to: '6281200000006', type: 'text', text: { body: 'hi' } }, { authorization: 'Bearer x' });
  assert.match(sent.body.messages[0].id, /^wamid\./);

  await json('PATCH', '/ui/instances/cloud%3A1111', { webhooks: [{ url: `http://127.0.0.1:${hookPort}/cloud`, secret: 'app-secret' }] });
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  await json('POST', '/wapit/v1/inbound', { instance: 'cloud:1111', phone: '6281200000006', text: 'proof', file: { name: 'a.png', type: 'image/png', data: png } });

  const hook = await waitForHook((h) => h.url === '/cloud' && h.body.entry[0].changes[0].value.messages);
  assert.equal(hook.headers['x-hub-signature-256'], 'sha256=' + crypto.createHmac('sha256', 'app-secret').update(hook.raw).digest('hex'));
  const message = hook.body.entry[0].changes[0].value.messages[0];
  assert.equal(message.type, 'image');

  const meta = await json('GET', `/v21.0/${message.image.id}`);
  const file = await fetch(meta.body.url);
  assert.equal(file.headers.get('content-type'), 'image/png');
});

test('Cloud API: uploaded media can be sent by id', async () => {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('file', new Blob([Buffer.from('%PDF-1.4 test')], { type: 'application/pdf' }), 'report.pdf');
  const upload = await (await fetch(BASE + '/v21.0/2222/media', { method: 'POST', body: form })).json();
  assert.ok(upload.id);

  await json('POST', '/v21.0/2222/messages', { to: '6281200000007', type: 'document', document: { id: upload.id, caption: 'Report' } });
  const { body } = await json('GET', '/wapit/v1/messages?instance=cloud:2222');
  assert.equal(body[0].media.filename, 'report.pdf');
  assert.equal(body[0].body, 'Report');
});

test('failure mode rejects sends', async () => {
  await json('PATCH', '/ui/instances/waha%3Atest', { failMode: true });
  const res = await json('POST', '/api/sendText', { session: 'test', chatId: '6281200000001@c.us', text: 'x' });
  assert.equal(res.status, 500);
  await json('PATCH', '/ui/instances/waha%3Atest', { failMode: false });
});

test('web UI: delete one chat, then clear every chat of one instance', async () => {
  const send = (session, n) => json('POST', '/api/sendText', { session, chatId: `62812000001${n}@c.us`, text: 'x' });
  for (const n of ['01', '02', '03']) await send('del', n);
  await send('keep', '01');
  await json('POST', '/ui/instances/waha%3Adel/contacts', { phone: '6281200000103', name: 'Named' });
  const phones = async (key) => {
    const { body } = await json('GET', '/ui/state');
    assert.ok(body.instances.some((i) => i.key === key), `${key} still exists`);
    const inMessages = body.messages.filter((x) => x.instance === key).map((x) => x.phone).sort();
    assert.deepEqual(Object.keys(body.contacts[key] || {}).sort(), inMessages);
    return inMessages;
  };

  assert.equal((await json('DELETE', '/ui/instances/waha%3Adel/chats/6281200000101')).status, 200);
  assert.deepEqual(await phones('waha:del'), ['6281200000102', '6281200000103']);

  assert.equal((await json('DELETE', '/ui/instances/waha%3Adel/chats')).status, 200);
  assert.deepEqual(await phones('waha:del'), []);
  assert.deepEqual(await phones('waha:keep'), ['6281200000101']);

  await json('DELETE', '/ui/instances/waha%3Adel');
  const { body } = await json('GET', '/ui/state');
  assert.ok(!body.instances.some((i) => i.key === 'waha:del'));
});

test('unknown endpoints return 404 and are logged', async () => {
  const res = await json('POST', '/api/somethingNew', {});
  assert.equal(res.status, 404);
  const { body } = await json('GET', '/ui/requests');
  assert.ok(body.some((r) => r.path === '/api/somethingNew'));
});
