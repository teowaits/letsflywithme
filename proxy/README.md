# Flight-status proxy (Cloudflare Worker)

This folder is **not** served by GitHub Pages. Deploy it separately so the AviationStack API key stays server-side.

## What it does

`GET /flight-status?flight=AZ610&airport=JFK` calls AviationStack from the Worker (with `arr_iata` set to the required airport), then returns a slim JSON payload:

```json
{
  "flightNumber": "AZ610",
  "airport": "JFK",
  "scheduledArrival": "2026-09-06T22:10:00+00:00",
  "estimatedArrival": "2026-09-06T22:25:00+00:00",
  "status": "active",
  "statusLabel": "En route",
  "delayMinutes": 15
}
```

`airport` is **required** (JFK / EWR / LGA) so multi-sector rotations under one flight number don't return the wrong leg.

CORS reflects the request `Origin` when it matches the allow-list in `worker.js` (never `*`):

- `https://teowaits.github.io`
- `http://localhost` / `http://localhost:<port>`
- `http://127.0.0.1` / `http://127.0.0.1:<port>`

Provider calls go through `getFlightStatus()` so swapping AviationStack for FlightAware AeroAPI later is a localized change.

Outbound AviationStack calls default to **HTTP** (`http://api.aviationstack.com/v1`) because the free tier rejects HTTPS.

## Setup

1. Install Wrangler: `npm i -g wrangler` (or use `npx wrangler`).
2. Log in: `wrangler login`
3. From this `proxy/` directory:

```bash
wrangler secret put AVIATIONSTACK_ACCESS_KEY
```

4. Deploy:

```bash
wrangler deploy
```

5. Copy the Worker URL into `assets/config.js`:

```js
flightProxyBaseUrl: "https://letsflywithme-flight-proxy.YOUR_SUBDOMAIN.workers.dev",
useFakeFlight: false,
```

## Local Worker dev

```bash
# Create proxy/.dev.vars (gitignored) with:
# AVIATIONSTACK_ACCESS_KEY=...

wrangler dev
```

Point `flightProxyBaseUrl` at the local Worker URL while testing. Once the Worker is deployed, local **frontend** testing against the deployed proxy works via the Origin allow-list above.

## Explicit don'ts

- Do not commit API keys or `.dev.vars`.
- Do not call AviationStack (or FlightAware) from browser JS.
- Do not set `Access-Control-Allow-Origin: *` for this endpoint.
