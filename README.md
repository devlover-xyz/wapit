<p align="center">
  <a href="https://devlover-xyz.github.io/wapit/"><img src="docs/screenshot.png" alt="WAPit web inbox" width="820"></a>
</p>

<h1 align="center">WAPit</h1>

<p align="center">
  <b>Mailpit for WhatsApp.</b> A fake WhatsApp API gateway with a web inbox, for local development and testing.<br>
  Mock WAHA, the WhatsApp Cloud API, Fonnte, OpenWA and Dripsender. Test OTPs, notifications and webhooks without a phone.
</p>

<p align="center">
  <a href="https://github.com/devlover-xyz/wapit/actions/workflows/ci.yml"><img src="https://github.com/devlover-xyz/wapit/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/devlover-xyz/wapit/pkgs/container/wapit"><img src="https://img.shields.io/badge/docker-ghcr.io%2Fdevlover--xyz%2Fwapit-2496ED?logo=docker&logoColor=white" alt="Docker image"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero dependencies">
</p>

<p align="center">
  <a href="https://devlover-xyz.github.io/wapit/">Website</a> ·
  <a href="#installation">Install</a> ·
  <a href="docs/providers.md">Providers</a> ·
  <a href="docs/api.md">REST API</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

Your app sends WhatsApp messages through WAHA, OpenWA, Fonnte, Dripsender or
the official WhatsApp Cloud API. In development you don't want those messages to
reach real phones, and you still want to see them, reply to them and test your
webhooks.

**WAPit** imitates those gateways' HTTP APIs. Point your app at it, and every
message lands in a WhatsApp-style web inbox instead of a real phone. Fake numbers
can reply, and WAPit delivers each reply to your app's webhook in that
provider's own format, signed with the provider's own HMAC scheme.

## Features

- **Five gateways, one server**: [WAHA](https://waha.devlike.pro), [OpenWA](https://github.com/rmyndharis/OpenWA), [Fonnte](https://fonnte.com), [Dripsender](https://dripsender.id) and the [WhatsApp Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api). See the [provider guide](docs/providers.md).
- **Web inbox** in the style of WhatsApp Web, with live updates. It renders `*bold*`, `_italic_`, `~strike~` and code, shows attachments and the typing indicator, and counts unread chats.
- **Fake numbers that talk back**: reply with text or files. Your app receives a real-looking, signed webhook.
- **Many projects at once**: instances are created automatically from the session, token, API key or phone number ID, so each app gets its own inbox.
- **Message statuses**: sent → delivered → read, delivered to Cloud API and WAHA webhooks.
- **Failure mode** per instance, to test retries and error handling.
- **API & webhook log**: every request your app made, every webhook WAPit sent, and your app's response. Double-click a message to see its raw payload.
- **REST API for tests**: assert on sent messages and simulate incoming ones from your end-to-end tests ([docs](docs/api.md)).
- **Zero dependencies**: one Node.js file. Runs with `node`, `npx` or Docker.

## Installation

### Docker (recommended)

```bash
docker run -d --name wapit -p 3025:3025 -v wapit-data:/data ghcr.io/devlover-xyz/wapit
```

Then open **http://localhost:3025**.

With Docker Compose:

```yaml
services:
  wapit:
    image: ghcr.io/devlover-xyz/wapit:latest
    ports: ["3025:3025"]
    volumes: ["wapit-data:/data"]
    extra_hosts: ["host.docker.internal:host-gateway"]
volumes:
  wapit-data:
```

Images are published for `linux/amd64` and `linux/arm64`. Tags: `latest`
(latest release), `edge` (main branch), and `X.Y.Z` / `X.Y` for each release.

### Homebrew (macOS and Linux)

```bash
brew tap devlover-xyz/wapit https://github.com/devlover-xyz/wapit
brew install devlover-xyz/wapit/wapit
brew services start devlover-xyz/wapit/wapit
```

WAPit then runs in the background and starts at login. The service listens on
`127.0.0.1` only and keeps its data in `$(brew --prefix)/var/wapit`.

### Node.js

Requires Node 20 or newer.

```bash
npx github:devlover-xyz/wapit
```

Or clone it:

```bash
git clone https://github.com/devlover-xyz/wapit.git
cd wapit
npm start
```

## Quick start

1. Start WAPit and open http://localhost:3025.
2. Point your app's WhatsApp gateway URL at WAPit. For example, with WAHA:

   ```dotenv
   WAHA_URL=http://localhost:3025
   WAHA_SESSION=my-app
   WAHA_API_KEY=anything
   ```

3. Trigger a message in your app. It shows up in the inbox under the `my-app` instance.
4. Open the instance's ⚙️ settings and set your webhook URL and secret. WAHA clients can also register it themselves with `PUT /api/sessions/my-app`.
5. Reply from the inbox, or click **＋ Fake** to start a chat from a new fake number. Your app receives the webhook.

## Supported providers

| Provider | Base URL to configure | Instance is identified by | Incoming webhook signature |
|---|---|---|---|
| WAHA | `http://localhost:3025` | `session` | `X-Webhook-Hmac` (HMAC-SHA512) |
| OpenWA | `http://localhost:3025` | session in the URL | `X-OpenWA-Signature` (HMAC-SHA256) |
| Fonnte | `http://localhost:3025` (instead of `https://api.fonnte.com`) | `Authorization` token | none, or `X-WAPit-Signature` |
| Dripsender | `http://localhost:3025/send` | `api_key` | none, or `X-WAPit-Signature` |
| WhatsApp Cloud API | `http://localhost:3025` (instead of `https://graph.facebook.com`) | `phone_number_id` | `X-Hub-Signature-256` (HMAC-SHA256 with your App Secret) |

The full list of emulated endpoints and payloads is in **[docs/providers.md](docs/providers.md)**.
An endpoint that isn't emulated returns `404` and shows up in the API log, so it's easy to see what is missing.
[Open an issue](https://github.com/devlover-xyz/wapit/issues) or send a pull request.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3025` | Port for the API and the web UI |
| `WAPIT_HOST` | `0.0.0.0` | Interface to bind |
| `WAPIT_DATA_DIR` | `./data` (`/data` in Docker) | Where `state.json` and `media/` are stored |
| `WAPIT_PUBLIC_URL` | `http://localhost:PORT` | Base URL for media links inside webhooks |
| `WAPIT_COUNTRY` | `62` | Country code used for local numbers that start with `0` |
| `WAPIT_UI_AUTH` | (none) | `user:password` to protect the web UI and `/wapit/v1` with basic auth |
| `WAPIT_MAX_MESSAGES` | `5000` | Messages kept before the oldest are pruned |

`node server.js --help` prints the same list.

### Fake numbers

Every instance gets its own number, and **＋ Fake** creates contacts with
numbers like `+62 800-xxxx-xxxx`. The `800` prefix is a toll-free style range,
so these are never real mobile numbers. You can also choose a number yourself
(`Name | 0812…`).

### Webhooks from Docker

If your app runs on the host and WAPit runs in Docker, use
`http://host.docker.internal:<port>/…` as the webhook URL. If WAPit runs on the
host and your app runs in Docker, set your app's gateway URL to
`http://host.docker.internal:3025`.

## Using WAPit in tests

```bash
# What did my app send to this number?
curl "http://localhost:3025/wapit/v1/messages?instance=my-app&phone=6281234567890"

# Simulate a customer writing to my app (delivered to its webhook)
curl -X POST http://localhost:3025/wapit/v1/inbound \
  -H 'content-type: application/json' \
  -d '{"instance":"waha:my-app","phone":"6281234567890","name":"Sarah","text":"Hi!"}'

# Start each test clean
curl -X DELETE "http://localhost:3025/wapit/v1/messages?instance=my-app"
```

See **[docs/api.md](docs/api.md)** for every endpoint.

## Website

The website in `site/` is deployed to GitHub Pages by `.github/workflows/pages.yml`.
The official site uses Google Analytics 4. Forks deploy without analytics,
unless they set their own `GA_MEASUREMENT_ID` repository variable
(Settings → Secrets and variables → Actions → Variables). The WAPit server and inbox never send analytics.

## Security

WAPit is a development tool. It accepts any token, stores everything in plain
JSON and has no rate limits. Don't expose it to the internet. If it runs on a
shared server, set `WAPIT_UI_AUTH` and keep it behind your VPN or firewall.

## Contributing

Bug reports, provider fixes and new providers are welcome. Read
[CONTRIBUTING.md](CONTRIBUTING.md) to get started.

## License

[MIT](LICENSE). WAPit is not affiliated with WhatsApp, Meta, Mailpit or any of
the gateway providers it emulates.
