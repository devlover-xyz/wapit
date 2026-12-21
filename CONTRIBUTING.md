# Contributing to WAPit

Thanks for helping! WAPit is intentionally small: one server file, one HTML
file, and no runtime dependencies. Please keep it that way.

## Development

```bash
git clone https://github.com/devlover-xyz/wapit.git
cd wapit
npm run dev     # node --watch server.js → http://localhost:3025
npm test        # end-to-end tests with node:test
```

Node 20 or newer is required.

## Adding or fixing a provider

Most contributions will be about provider fidelity: a missing endpoint, a
response shape that differs from the real gateway, or a webhook payload your
app cannot parse.

1. Find the provider section in `server.js` (look for `// ---- <Provider>`).
2. Add or adjust the route with `route(method, regex, provider, handler)`.
   Use `outbound()` to capture an outgoing message and `instance()` to pick the
   instance from the request.
3. For incoming webhooks, update the provider's case in `inboundPayload()` and,
   if needed, its signature scheme in `sign()`.
4. Add a test in `test/wapit.test.mjs` and document the endpoint in
   `docs/providers.md`.

Please link to the provider's official documentation in your pull request, so
reviewers can check the shapes against it.

## Pull requests

- Keep changes focused, and update `CHANGELOG.md` under an "Unreleased" heading.
- Run `npm test` before you push.
- No new runtime dependencies, please.

## Reporting bugs

Open an issue with the request your app sent (the **API & webhook log** in the
UI shows it), what WAPit answered, and what the real gateway answers instead.
Remove tokens and real phone numbers first.
