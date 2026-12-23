# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Web inbox: **Clear all** button to delete every chat of the open instance.
- Homebrew formula, with a background service for `brew services`.
- Website guides: testing WhatsApp OTPs locally, testing webhooks locally, and a Cloud API mock server.

### Fixed
- Web inbox: deleting a single chat had no effect.
- Cloud API: media uploaded with `POST /{version}/{phone_number_id}/media` can now be sent by `id`.

## [0.1.0] - 2026-12-21

### Added
- Emulated APIs for WAHA, OpenWA, Fonnte, Dripsender and the WhatsApp Cloud API.
- Web inbox in the style of WhatsApp Web, with live updates, WhatsApp text formatting, attachments and a typing indicator.
- Fake numbers that reply to your app through signed webhooks in each provider's format.
- Message statuses (sent, delivered, read), delivered to Cloud API and WAHA webhooks.
- Failure mode per instance to test retries and error handling.
- API and webhook log, plus a raw payload view for every message.
- REST API (`/wapit/v1`) for end-to-end tests.
- Optional basic auth for the web UI (`WAPIT_UI_AUTH`).
- Docker image on GitHub Container Registry.

[0.1.0]: https://github.com/devlover-xyz/wapit/releases/tag/v0.1.0
