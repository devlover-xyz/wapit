# Provider guide

WAPit picks the instance (the inbox) for every request from the request
itself, so the same server can serve many apps. Instances are created
automatically and can be renamed, given webhooks or put in failure mode from the
⚙️ settings in the web UI.

Every outgoing message gets the statuses `sent` → `delivered` (after about one
second) → `read` (when you open the chat in the inbox).

- [WAHA](#waha)
- [OpenWA](#openwa)
- [Fonnte](#fonnte)
- [Dripsender](#dripsender)
- [WhatsApp Cloud API](#whatsapp-cloud-api)

---

## WAHA

[devlikeapro/waha](https://waha.devlike.pro). Point `WAHA_URL` at
`http://localhost:3025`. The instance is the `session` name. Every session
reports the status `WORKING`, and fetching the QR code "scans" it immediately.

### Endpoints

| Method | Path | Notes |
|---|---|---|
| `GET` | `/api/sessions` | All WAHA instances |
| `POST` | `/api/sessions` | `{name, config}` creates the session |
| `GET` | `/api/sessions/{session}` | `{name, status, me, config.webhooks}` |
| `PUT` | `/api/sessions/{session}` | Stores `config`, including `config.webhooks[]` (`url`, `events`, `hmac.key`) |
| `DELETE` | `/api/sessions/{session}` | Marks the session `STOPPED` |
| `POST` | `/api/sessions/{session}/start` · `stop` · `restart` · `logout` | Changes the status |
| `GET` | `/api/sessions/{session}/me` | |
| `GET` | `/api/{session}/auth/qr` | `{mimetype, data}` (placeholder PNG) |
| `GET` | `/api/{session}/lids/{lid}` | `{lid, pn}` |
| `POST` | `/api/sendText` | `{session, chatId, text}` |
| `POST` | `/api/sendFile` · `sendImage` · `sendVideo` · `sendVoice` | `{session, chatId, caption, file: {url \| data, filename, mimetype}}` |
| `POST` | `/api/startTyping` · `stopTyping` | Shows "typing…" in the inbox |
| `POST` | `/api/sendSeen` | No-op |
| `GET` | `/api/files/...` | Media of incoming messages |

### Webhook: `message`

```http
POST <your webhook>
Content-Type: application/json
X-Webhook-Hmac: <hex HMAC-SHA512 of the body, keyed with hmac.key>
X-Webhook-Hmac-Algorithm: sha512
```

```json
{
  "id": "evt_…",
  "timestamp": 1766300000000,
  "event": "message",
  "session": "my-app",
  "engine": "WEBJS",
  "me": { "id": "6280012345678@c.us", "pushName": "WAPit" },
  "payload": {
    "id": "false_6281234567890@c.us_3EB0…",
    "timestamp": 1766300000,
    "from": "6281234567890@c.us",
    "fromMe": false,
    "to": "6280012345678@c.us",
    "body": "Hi!",
    "hasMedia": false,
    "media": null,
    "_data": { "notifyName": "Sarah" }
  }
}
```

Webhooks subscribed to `message.ack` (or `*`) also receive delivery and read
acknowledgements.

---

## OpenWA

[rmyndharis/OpenWA](https://github.com/rmyndharis/OpenWA). Point the base URL
at `http://localhost:3025`. The instance is the session in the URL.

| Method | Path | Body |
|---|---|---|
| `POST` | `/api/sessions/{session}/messages/send-text` | `{chatId, text}` |
| `POST` | `/api/sessions/{session}/messages/send-document` · `send-image` · `send-video` · `send-audio` | `{chatId, url \| base64, filename, mimetype, caption}` |
| `GET` | `/api/sessions/{session}/messages/{chatId}/{messageId}/media` | Media of an incoming message |
| `GET` | `/api/sessions/{session}/status` | |

### Webhook: `message.received`

```http
X-OpenWA-Event: message.received
X-OpenWA-Signature: sha256=<hex HMAC-SHA256 of the body>
X-OpenWA-Idempotency-Key: <message id>
```

```json
{
  "event": "message.received",
  "sessionId": "my-app",
  "timestamp": "2026-12-21T08:00:00.000Z",
  "data": {
    "id": "…", "from": "6281234567890@c.us", "to": "6280012345678@c.us",
    "body": "Hi!", "type": "text", "fromMe": false, "isGroup": false,
    "kind": "individual", "senderPhone": "6281234567890",
    "contact": { "pushname": "Sarah" }, "media": null
  }
}
```

---

## Fonnte

[fonnte.com](https://fonnte.com). Replace `https://api.fonnte.com` with
`http://localhost:3025`. The instance is the `Authorization` token.

| Method | Path | Notes |
|---|---|---|
| `POST` | `/send` | Form, JSON or multipart. `target` (comma-separated, `number\|name` allowed), `message`, `url`, `filename`, `file` (upload), `countryCode` |
| `POST` | `/device` | Device status |
| `POST` | `/validate` | Reports every number as registered |

A successful send returns
`{"detail":"success! message in queue","id":[…],"process":"pending","status":true,"target":[…]}`.
In failure mode the answer is `{"status":false,"reason":"…"}` with HTTP 200, like Fonnte.

**Incoming webhook (best effort):** a JSON `POST` with `device`, `sender`,
`message`, `text`, `name`, `member`, `location`, `url`, `filename`,
`extension` and `inboxid`. If you set a secret, the body is signed with
`X-WAPit-Signature: sha256=…`.

---

## Dripsender

[dripsender.id](https://dripsender.id). Set the send URL to
`http://localhost:3025/send` (or `/dripsender/send`). The instance is the
`api_key`.

| Method | Path | Body |
|---|---|---|
| `POST` | `/send` or `/dripsender/send` | `{api_key, phone, text, media_url}` |

**Incoming webhook (best effort):** JSON with `event`, `device`, `phone`,
`name`, `text`, `message`, `media_url`, `id` and `timestamp`. If you set a
secret, it's signed with `X-WAPit-Signature`.

---

## WhatsApp Cloud API

The official [Meta WhatsApp Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api).
Replace `https://graph.facebook.com` with `http://localhost:3025`. Any Graph
API version and any bearer token are accepted. The instance is the
`phone_number_id`.

| Method | Path | Notes |
|---|---|---|
| `POST` | `/{version}/{phone_number_id}/messages` | `text`, `template`, `interactive`, `image`, `document`, `video`, `audio`, `sticker`. Media by `link` or uploaded `id`. `{"status":"read"}` is accepted. |
| `POST` | `/{version}/{phone_number_id}/media` | Multipart upload, returns `{id}` |
| `GET` | `/{version}/{media_id}` | `{url, mime_type, file_size, id}`. Then `GET` the `url`. |

Templates are shown in the inbox as their name, language and parameters,
because WAPit doesn't know your approved template bodies. Interactive messages
are shown with their header, body, footer and buttons.

### Webhooks

Set the webhook secret to your **App Secret**. Every request carries
`X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the body>`.

Incoming message:

```json
{
  "object": "whatsapp_business_account",
  "entry": [{
    "id": "WAPIT_WABA",
    "changes": [{
      "field": "messages",
      "value": {
        "messaging_product": "whatsapp",
        "metadata": { "display_phone_number": "6280012345678", "phone_number_id": "109876543210" },
        "contacts": [{ "profile": { "name": "Sarah" }, "wa_id": "6281234567890" }],
        "messages": [{ "from": "6281234567890", "id": "wamid.…", "timestamp": "1766300000", "type": "text", "text": { "body": "Hi!" } }]
      }
    }]
  }]
}
```

Statuses (`delivered`, `read`) are delivered in the same envelope with a
`statuses` array. The WABA ID can be changed in ⚙️ settings.
