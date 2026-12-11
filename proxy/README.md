# Flight-status proxy (Cloudflare Worker)

This folder is **not** a public website. Deploy it only if you want live AviationStack
data for **local** frontend use. The static app can run with `useFakeFlight: true`
instead.

## What it does

`GET /flight-status?flight=AZ610&airport=JFK` calls AviationStack from the Worker
(with `arr_iata`), then returns a slim JSON payload. `airport` is required
(JFK / EWR / LGA).

CORS reflects the request `Origin` when it matches **localhost / 127.0.0.1 only**
(never `*`). There is no GitHub Pages origin on the allow-list.

**Limit:** CORS only affects browsers. Anyone who knows the Worker URL can still
`curl` it and consume AviationStack quota. For zero public spend, delete or disable
the Worker and use fake flight data locally.

Outbound AviationStack calls default to **HTTP** (`http://api.aviationstack.com/v1`)
because the free tier rejects HTTPS. Browser → Worker stays HTTPS.

AviationStack timestamps for these airports are treated as `America/New_York`
wall-clock (provider often tags them `+00:00` incorrectly).

## Setup

```bash
cd proxy
npx wrangler login
npx wrangler secret put AVIATIONSTACK_ACCESS_KEY
npx wrangler deploy
```

Point `flightProxyBaseUrl` in the app config at the Worker URL, with
`useFakeFlight: false`.

## Local Worker dev

```bash
# proxy/.dev.vars (gitignored):
# AVIATIONSTACK_ACCESS_KEY=...

npx wrangler dev
```

## Explicit don'ts

- Do not commit API keys or `.dev.vars`.
- Do not call AviationStack from browser JS.
- Do not set `Access-Control-Allow-Origin: *`.
- Do not re-add a public Pages origin unless you accept shared quota risk.
