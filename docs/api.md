# WAPit REST API

A small, stable API for end-to-end tests: check what your app sent, and
simulate customers writing to it. If `WAPIT_UI_AUTH` is set, these endpoints
need the same basic auth as the web UI.

An **instance reference** can be the full key (`waha:my-app`,
`cloud:109876543210`) or just the ID (`my-app`).

## `GET /wapit/v1/instances`

All instances with their number, webhooks and settings.

## `GET /wapit/v1/messages`

Messages, newest first.

| Query | Description |
|---|---|
| `instance` | Instance reference |
| `provider` | `waha`, `openwa`, `fonnte`, `dripsender` or `cloud` |
| `phone` | Contact number (`0812…`, `+62 812…` and `62812…` all work) |
| `direction` | `out` (sent by your app) or `in` (sent to your app) |
| `search` | Case-insensitive text search in the message body |
| `since` | ISO 8601 timestamp |
| `limit` | Default `50` |

```json
[
  {
    "id": "true_6281234567890@c.us_3EB0…",
    "instance": "waha:my-app",
    "provider": "waha",
    "direction": "out",
    "phone": "6281234567890",
    "type": "text",
    "body": "Your OTP is 482913",
    "media": null,
    "status": "delivered",
    "timestamp": "2026-12-21T08:00:00.000Z"
  }
]
```

For incoming messages, `webhook` holds the delivery results
(`url`, `status`, `ok`, `response`, `ms`).

## `POST /wapit/v1/inbound`

Simulate a contact writing to your app. WAPit stores the message and delivers
it to the instance's webhooks in the provider's format. The response arrives
after the webhook has been delivered.

```json
{
  "instance": "waha:my-app",
  "phone": "6281234567890",
  "name": "Sarah",
  "text": "Hi!",
  "file": { "name": "photo.jpg", "type": "image/jpeg", "data": "<base64 or data: URI>" }
}
```

`phone`, `name` and `file` are optional. Without `phone`, a new fake number
is generated.

## `DELETE /wapit/v1/messages`

Deletes all messages, or only one instance's with `?instance=…`.

## `GET /health`

`{"status":"ok","name":"wapit","version":"0.1.0"}`. Never needs auth.

## Example: Jest / Vitest

```js
const WAPIT = 'http://localhost:3025';

beforeEach(() => fetch(`${WAPIT}/wapit/v1/messages?instance=my-app`, { method: 'DELETE' }));

test('sends the OTP by WhatsApp', async () => {
  await requestOtp('081234567890');

  const res = await fetch(`${WAPIT}/wapit/v1/messages?instance=my-app&phone=081234567890&direction=out`);
  const [message] = await res.json();

  expect(message.body).toMatch(/Your OTP is \d{6}/);
});
```

## Example: PHP / Laravel

```php
$messages = Http::get('http://localhost:3025/wapit/v1/messages', [
    'instance' => 'my-app',
    'phone' => '081234567890',
])->json();

$this->assertStringContainsString('Order confirmed', $messages[0]['body']);
```
