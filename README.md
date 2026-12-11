# LetsFlyWithMe — Arrival Pickup Time Estimator

**Status:** V1, **local-first**. Public GitHub repo for collaboration/forks.  
**No hosted frontend** — GitHub Pages is intentionally disabled so strangers cannot burn your Google Maps quota.

Given a **flight number**, **arrival airport**, and **pickup address**, the app returns a **leave-by window** and an **estimated curb-time window** (JFK / EWR / domestic LGA).

No accounts. No database. Stateless.

---

## Why not double-click `index.html`?

Opening the app as `file://…/index.html` **does not work** for live Maps:

- Referrer-restricted Maps keys do not accept `file://` / `null` origins.
- `fetch("assets/airport-config.json")` and ES modules are unreliable under `file://`.
- Places / Routes will fail even if you paste a key into the HTML (and that would leak the key into git risk).

**Use a local static server** from the **repository root** (see Quick start).

---

## Architecture

```
Your browser (http://127.0.0.1:5500)
  ├─ Places Autocomplete Data API ──► Google (key in gitignored config.local.js)
  ├─ Route.computeRoutes          ──► Google (same key; traffic-aware drive)
  └─ GET /flight-status?…         ──► Cloudflare Worker (optional) ──► AviationStack
```

| Piece | Where | Notes |
|---|---|---|
| Static app | This repo (`index.html`, `assets/*`) | Serve locally only |
| Flight proxy | `proxy/` → Cloudflare Worker | Optional; holds AviationStack secret |
| Maps key | `assets/config.local.js` (gitignored) | Never commit |
| AviationStack key | `wrangler secret` only | Never commit; never ship to Pages |

---

## Secrets — what belongs where

| Secret | Lives in | In git? | In browser? |
|---|---|---|---|
| Google Maps JS key | `assets/config.local.js` (local) | **No** | Yes (client SDK; lock with HTTP referrers) |
| AviationStack key | Cloudflare Worker secret | **No** | **No** |

Committed [`assets/config.js`](assets/config.js) always has `googleMapsApiKey: ""`.

---

## Quick start (forks & collaborators)

1. Clone the repo.
2. Create a Google Cloud project with **billing active** (Maps Platform requires it).
3. Enable **Maps JavaScript API**, **Places API (New)**, **Routes API**.
4. Create a browser API key restricted by HTTP referrer to:
   - `http://127.0.0.1`
   - `http://127.0.0.1/*`
   - `http://localhost`
   - `http://localhost/*`  
   (Do **not** use `:*` — Google rejects port wildcards. Omitting the port matches any port.)
5. Restrict the key’s APIs to those three.
6. Local config:

```bash
cp assets/config.local.js.example assets/config.local.js
# edit config.local.js — paste ONLY the AIza… key (no NAME= prefix)
```

7. Run from the **repo root** (not `proxy/`):

```bash
./scripts/open-local.sh
# or: python3 -m http.server 5500  →  http://127.0.0.1:5500/
```

8. Flights: either leave the sample `flightProxyBaseUrl` / deploy your own Worker (below), or set `useFakeFlight: true` in `config.js` / override in `config.local.js`.

---

## Estimation model

```
Best-known arrival (proxy) + deplane + gate→hall + customs band + baggage band + buffer
= curb-time window (earliest–latest)

Leave-by window = curb window − live drive minutes
```

- **Arrival airport required** (JFK / EWR / LGA) → Worker uses `arr_iata`.
- LGA customs offset is always **0** (no CBP).
- Numbers in [`assets/airport-config.json`](assets/airport-config.json) are **PLACEHOLDERs** — not verified CBP AWT data.
- Flat deplaning minutes in V1 (no aircraft-type split; free-tier aircraft fields were null in tests).

### Arrival time caveats
AviationStack times are often **runway/touchdown**, not **at-gate**. Taxi can add tens of minutes (e.g. FlightView at-gate later than AviationStack). The Worker reinterprets bogus `+00:00` stamps as `America/New_York` wall-clock before emitting UTC.

---

## Optional flight proxy

See [`proxy/README.md`](proxy/README.md).

```bash
cd proxy
npx wrangler secret put AVIATIONSTACK_ACCESS_KEY
npx wrangler deploy
```

CORS allow-list is **localhost / 127.0.0.1 only**. Free-tier AviationStack outbound uses **HTTP**.

---

## Rolling back / avoiding public Maps spend

If a GitHub Pages site was ever enabled on this repo:

1. **GitHub → Settings → Pages →** Source **None** (disable Actions Pages).
2. Delete Actions secret **`GOOGLE_MAPS_API_KEY`** if present.
3. Cancel any Deploy workflows.
4. In Google Cloud, **remove** `https://teowaits.github.io/*` from the Maps key referrer list (keep localhost only).
5. This repo no longer ships a Pages deploy workflow — do not re-add one unless you accept that anyone can use your Maps key in the published JS (referrer-locked, but still your billing account).

The Cloudflare Worker URL can still be called outside the browser (`curl`). For zero AviationStack spend from the public internet, disable/delete the Worker and use `useFakeFlight: true`.

---

## Frontend notes (do not regress casually)

- Address UI: **Place Autocomplete Data API** + plain `<input>` / `<ul>` — not `PlaceAutocompleteElement` (Widget shadow listbox issues).
- Drive time: Maps JS **`Route.computeRoutes`** (traffic-aware). Legacy `DirectionsService` is unavailable on new Cloud projects.
- Do not call the Routes **REST** API from the browser with an IP-restricted server key.

---

## Repo layout

```
index.html
assets/
  app.js
  config.js                 # public; Maps key empty
  config.local.js.example   # copy → config.local.js (gitignored)
  styles.css
  airport-config.json
scripts/
  open-local.sh
proxy/
  worker.js
  wrangler.toml
  README.md
.env.example
pickup-eta-app-plan.md      # longer research notes
```

---

## Explicit don’ts

- Don’t commit real Maps or AviationStack keys / `.env` / `.dev.vars` / `config.local.js`
- Don’t publish GitHub Pages with your personal Maps key unless you accept public usage + billing
- Don’t call AviationStack / FlightAware from browser JS
- Don’t invent a customs heuristic for LGA
- Don’t present PLACEHOLDER minutes as verified CBP fact
- Don’t serve `proxy/` as the static site root
- Don’t expect `file://` to work with live Maps

---

## Related

- [`proxy/README.md`](proxy/README.md) — Worker deploy
- [`pickup-eta-app-plan.md`](pickup-eta-app-plan.md) — research / risks
- [`.env.example`](.env.example) — secret **names** only
