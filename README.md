# LetsFlyWithMe — Arrival Pickup Time Estimator

**Status:** V1 live (NYC-area). Mobile-first static app + Cloudflare Worker flight proxy.

Given a **flight number**, **arrival airport**, and **pickup address**, the app returns:

- a **leave-by window** (earliest–latest)
- an **estimated curb-time window** (when the passenger is likely at the arrivals curb)

No accounts. No database. Stateless: inputs in → estimate out.

| Surface | URL |
|---|---|
| Frontend | GitHub Pages: `https://teowaits.github.io/letsflywithme/` (Actions deploy) |
| Flight-status proxy | `https://letsflywithme-flight-proxy.teowaits.workers.dev` |
| Local frontend | Serve **repo root**: `python3 -m http.server 5500` → [http://127.0.0.1:5500/](http://127.0.0.1:5500/) |

### Secrets — what is (and isn’t) in git

| Secret | Where it lives | In git? | In browser? |
|---|---|---|---|
| AviationStack | Cloudflare Worker secret only | **No** | **No** |
| Google Maps JS key | GitHub Actions secret `GOOGLE_MAPS_API_KEY` → injected into Pages artifact only; locally via gitignored `assets/config.local.js` | **No** | **Yes** (unavoidable for client-side Maps; protect with HTTP referrer + API restrictions) |

Committed `assets/config.js` keeps `googleMapsApiKey: ""`. Never paste real keys into tracked files.

---

## Architecture

GitHub Pages is static-only (no secrets, no server code). That forces a two-piece deploy:

| Piece | Location | Role |
|---|---|---|
| Static app | Repo root: `index.html`, `assets/*` | UI, estimation math, Maps Places + Routes |
| Flight proxy | `proxy/` → Cloudflare Worker | Holds AviationStack key; returns slim flight JSON |

```
Browser
  ├─ Places Autocomplete Data API  ──► Google (referrer-restricted key)
  ├─ Route.computeRoutes           ──► Google (same key; traffic-aware drive time)
  └─ GET /flight-status?flight=&airport= ──► Cloudflare Worker ──► AviationStack (HTTP, free tier)
```

**Never** call AviationStack or FlightAware from browser JS. **Never** put the flight API key in any file that ships to GitHub Pages.

---

## Estimation model (current)

```
Best-known arrival time              ← proxy (see “Arrival time semantics” below)
+ Deplaning                          ← flat PLACEHOLDER minutes (airport-config.json)
+ Gate → arrivals hall               ← flat per airport
+ Customs / immigration (low–high)   ← PLACEHOLDER band; always 0 at LGA (no CBP)
+ Baggage claim (low–high)           ← PLACEHOLDER band; 0–0 if “carry-on only”
+ Curb buffer (~5 min)               ← aim slightly late; curbs don’t allow waiting
= Curb-time window (earliest–latest)

Leave-by window = curb window − live drive minutes (Route.computeRoutes, traffic-aware)
```

Customs and baggage are the **range drivers**. Deplaning and gate-walk are flat. Results are always a **window**, not a single point.

**Required arrival airport** (JFK / EWR / LGA): AviationStack can return multiple legs under one flight number; the UI select + Worker `arr_iata` keep the NYC arrival leg.

Config tables live in [`assets/airport-config.json`](assets/airport-config.json). Numeric values are **PLACEHOLDERs** seeded from industry averages — not verified CBP AWT facts. Calibrate against [awt.cbp.gov](https://awt.cbp.gov) before treating them as production-ready.

---

## Arrival time semantics (important for future versions)

| Source | What it usually means |
|---|---|
| AviationStack `actual` / `estimated` (after our TZ fix) | Often **touchdown / runway**, not gate-in |
| FlightView / airline “at gate” | When the aircraft is at the gate → deplaning can start |

Example (EK205, 2026-09-07, JFK): AviationStack ~**7:21 PM** Eastern vs FlightView **at-gate ~7:53 PM**. Taxi after landing explains much of that gap.

**V1 implication:** the curb stack starts from the AviationStack stamp we get. Taxi-to-gate is **not** a separate modeled step yet; some of that uncertainty is only loosely absorbed by deplane/buffer placeholders. A future version should add an explicit taxi/gate-in band or a provider that publishes gate-in.

### AviationStack timezone quirk (fixed in proxy)

Free-tier timestamps for these airports arrive as local wall-clock times incorrectly tagged `+00:00` / `Z`. The Worker reinterprets them as `America/New_York` and emits real UTC ISO before the browser formats local time. Do not remove that normalization without re-validating against a known schedule (e.g. FlightView).

Outbound AviationStack calls use **HTTP** (`http://api.aviationstack.com/v1`) — HTTPS can fail on the free tier. Browser → Worker remains HTTPS.

---

## Frontend (current)

- Mobile-first single column; vanilla JS (no framework / build step)
- Inputs: flight number, **required** arrival airport, pickup address, carry-on toggle
- Address: **Place Autocomplete Data API** (`AutocompleteSuggestion.fetchAutocompleteSuggestions`) + plain `<input>` / `<ul>`
  - **Do not** switch back to `PlaceAutocompleteElement` / `<gmp-place-autocomplete>` without re-checking — the Widget’s shadow listbox stayed empty in testing despite successful network responses (known rough edge)
- Drive time: Maps JS **`Route.computeRoutes`** with `TRAFFIC_AWARE_OPTIMAL` + `BEST_GUESS`
  - Legacy **`DirectionsService` cannot be enabled on new Cloud projects** (`LegacyApiNotActivatedMapError`). Do not regress to it.
  - This is the JS Routes library with a **referrer-restricted** browser key — not the Routes REST API with an IP-restricted server key
- Runtime knobs: [`assets/config.js`](assets/config.js) (`flightProxyBaseUrl`, `googleMapsApiKey`, `useFakeFlight`)

### Google Cloud APIs required

Enable on the same project, and list them on the browser key’s API restrictions:

1. Maps JavaScript API  
2. Places API (New)  
3. Routes API  

Key HTTP referrers (production + local). Google **rejects** port wildcards like `:*`.

- `https://teowaits.github.io/*`
- `http://127.0.0.1` and `http://127.0.0.1/*` (omit port = any port)
- `http://localhost` and `http://localhost/*`
- Or pin the port: `http://127.0.0.1:5500` and `http://127.0.0.1:5500/*`

---

## Flight-status proxy (current)

Details: [`proxy/README.md`](proxy/README.md).

- Endpoint: `GET /flight-status?flight=EK205&airport=JFK`
- Secret: `AVIATIONSTACK_ACCESS_KEY` via `wrangler secret put` (never commit)
- CORS: reflect matched `Origin` only (never `*`). Allow-list in `proxy/worker.js`:
  - `https://teowaits.github.io`
  - `http://localhost` / `http://localhost:<port>`
  - `http://127.0.0.1` / `http://127.0.0.1:<port>`
- Filters to non-codeshare (prefer) rows with matching `arrival.iata`
- For `landed`, prefers `actual` / `actual_runway` over estimated fields
- Aircraft-type omitted in V1 (free tier returned null `aircraft.iata` / `icao` in real tests); deplaning is a **flat** offset

Deploy:

```bash
cd proxy
npx wrangler secret put AVIATIONSTACK_ACCESS_KEY   # once
npx wrangler deploy
```

---

## Local development

```bash
cp assets/config.local.js.example assets/config.local.js
# edit config.local.js — paste referrer-restricted Maps key
```

Serve the **repository root**, not `proxy/` (otherwise you’ll get a directory listing of Worker files):

```bash
cd /path/to/LetsFlyWithMe
python3 -m http.server 5500
# open http://127.0.0.1:5500/
```

## GitHub Pages deploy

1. Repo secret **Settings → Secrets and variables → Actions → `GOOGLE_MAPS_API_KEY`**
2. **Settings → Pages → Source: GitHub Actions**
3. Push to `main` (workflow [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml) builds `_site/`, injects the Maps key, deploys)
4. Confirm Maps key referrers include `https://teowaits.github.io/*`

Smoke-test the proxy:

```bash
curl -sS "https://letsflywithme-flight-proxy.teowaits.workers.dev/flight-status?flight=EK205&airport=JFK"
```

If you see `missing flight API secret`, the Worker secret is unset — run `wrangler secret put AVIATIONSTACK_ACCESS_KEY` again.

Demo mode (no proxy): set `useFakeFlight: true` in `assets/config.js`.

---

## Repo layout

```
index.html                 # App shell
assets/
  app.js                   # Estimation + Maps + proxy client
  config.js                # Public runtime config (Maps key, proxy URL, fake-flight flag)
  styles.css
  airport-config.json      # PLACEHOLDER offsets / bands + airport coords
proxy/
  worker.js                # Cloudflare Worker (AviationStack + CORS + TZ fix)
  wrangler.toml
  README.md
.env.example               # Documents secrets; no real values
.gitignore
pickup-eta-app-plan.md     # Longer research / planning notes (pre-build)
```

---

## V1 scope

**In**

- Airports: JFK, EWR (customs band), LGA (customs = 0)
- One flight → one estimate; expandable “how we estimated this” breakdown
- Live drive time + live flight status (via proxy)

**Out**

- Accounts, history, multi-flight tracking
- Live CBP waits (historical/static bands only)
- Aircraft-type deplaning split
- Explicit taxi-to-gate / at-gate modeling
- International cities (Milan / Madrid / Olbia — research spike; Schengen changes customs assumptions)

---

## Known limitations & follow-ups (context for V2+)

1. **PLACEHOLDER customs/baggage** — replace with CBP AWT export bucketed by hour / day-of-week for JFK & EWR.
2. **Runway vs at-gate** — add taxi/gate-in offset or a provider that publishes gate-in; today’s curb window can run early vs real passenger readiness.
3. **Aircraft type** — restore narrowbody/widebody/regional via OpenSky `icao24 → type` (or paid flight API) if desired.
4. **AviationStack free tier** — 100 req/month class limits; HTTP-only; sparse aircraft fields; poll sparingly.
5. **Provider swap** — keep changes inside `getFlightStatus()` in `proxy/worker.js` (FlightAware AeroAPI / Foresight is the planned richer path).
6. **Crowdsourced calibration** — log actual vs estimated curb times after soft launch; retune static tables.
7. **International** — do not reuse the CBP-shaped model for Schengen/intra-EU without a separate research pass (`pickup-eta-app-plan.md`).

---

## Explicit don'ts

- Don’t call AviationStack / FlightAware from the browser
- Don’t commit real `.env` / `.dev.vars` / Wrangler secrets
- Don’t invent a customs heuristic for LGA
- Don’t present PLACEHOLDER minutes as verified CBP data
- Don’t use `Access-Control-Allow-Origin: *` on the proxy
- Don’t regress to classic Places `Autocomplete`, Places Widget, or legacy `DirectionsService` without re-validating against current Google Cloud project constraints
- Don’t serve `proxy/` as the static site root

---

## Related docs

- [`proxy/README.md`](proxy/README.md) — Worker deploy & secrets
- [`pickup-eta-app-plan.md`](pickup-eta-app-plan.md) — research, data-source matrix, risks
- [`.env.example`](.env.example) — required secret names
