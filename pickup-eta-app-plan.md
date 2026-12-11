# Arrival Pickup Time Estimator — V1 Planning Document

**Goal:** given a flight number, tell a person picking someone up when to leave home and roughly when their passenger will hit the curb — combining live flight status, deplaning time, customs/immigration, baggage claim, and live drive time. NYC-area first (JFK + EWR; LGA has no bearing on customs). Milan / Madrid / Olbia planned for later. **Deployment target: GitHub Pages, mobile-first** (see section 4 for what that changes architecturally).

Benchmark: takeofftimer.com/pickup (does not currently cover Milan flights).

---

## 1. Reality check, up front

Before architecture: this product is **not** "query five live APIs and sum them." Only two of the five time components are genuinely live and queryable. The other three are, at best, well-tuned historical averages. That's not a flaw in the idea — TakeoffTimer's own example screenshot presents flat numbers ("+35 min" for JFK customs, "+10 min" for gate-to-concourse) that read like static heuristics, not a live per-flight query. Building the same way is legitimate — but the app should be honest with users that "customs wait" is a *typical* number, not a live one, or it will occasionally be embarrassingly wrong (e.g., during a CBP staffing event).

| # | Component | Live data available? | Reality |
|---|---|---|---|
| 1 | Flight status / landing ETA | **Yes** | Multiple commercial APIs, real-time |
| 2 | Live drive time | **Yes** | Google Routes API, traffic-aware |
| 3 | Deplaning time | No | Modeled from published industry averages by aircraft type |
| 4 | Customs/immigration wait | Partial | CBP publishes *historical averages*, ~1 week old, not live |
| 5 | Baggage claim wait | No | No public data source exists at all; must be a static heuristic |

---

## 2. Data source feasibility matrix

### 2.1 Flight status & ETA — solid ground

| Provider | Free tier | Real-time? | Notes |
|---|---|---|---|
| **AviationStack** | 100 requests/month free (some third-party docs cite 500 — the vendor's own current pricing page says 100; verify at signup) | Yes, ~30–60s delay | Simplest signup, good for prototyping |
| **FlightAware AeroAPI** | "Personal" tier: up to $5/month query credit, no minimum, 10 result-sets/min rate limit | Yes | 60+ endpoints; also offers **Foresight**, a predictive-ETA product used to power over half of US airline predictive ETAs — contact-sales pricing, could be a real differentiator over schedule-only ETAs, worth a direct pricing inquiry |
| **OpenSky Network** | Free | ADS-B position only | No gate, no scheduled/estimated arrival concept — not useful here on its own |

**Decision needed:** which one funds V1. AviationStack is cheaper to start; FlightAware's aircraft-type field and potential Foresight access matter more for accuracy later.

**Cost trap to design around:** both are priced per query. Polling a flight every few minutes for hours will burn free-tier limits fast. V1 should poll infrequently pre-flight (e.g., every 15–30 min), then increase frequency only once the flight is airborne/near landing.

### 2.2 Live drive time — solid ground

Google's **Routes API** (Compute Routes, traffic-aware) is a Pro-tier SKU with 5,000 free events/month, then metered per request after that. This comfortably covers a personal-use or early-stage app; cost only matters at real production scale. Mapbox/OSRM are viable cheaper/self-hosted alternatives if Google's tier becomes a concern later.

### 2.3 Customs / immigration wait — the shakiest "public data" piece

- **awt.cbp.gov** is the only official source, and it is explicitly *not* live: travel-advisory coverage notes the published figures typically run about a week behind actual conditions, and it functions as a report/export tool rather than a documented API — there's no JSON/REST endpoint to poll.
- The data is also scoped narrowly: it covers **passport control only**, explicitly excluding baggage claim and any re-screening for connecting passengers.
- A secondary, lesser-known public source: **trade.gov's "International Arrivals Processing Times"** page publishes monthly average CBP processing times (time for the *last* passenger on a flight to clear customs) for a short list of major airports **including JFK and EWR**. It's on a `legacy.trade.gov` subdomain, which is a signal it may not be maintained long-term — treat as a nice-to-have secondary calibration source, not a dependency.
- **Practical approach for V1:** pull AWT's historical export periodically (e.g., quarterly) for JFK and EWR, bucket by hour-of-day and day-of-week, and bake that into your static config — the same way TakeoffTimer's flat "+35 min" almost certainly works. Don't try to hit AWT live per request; there's nothing live to hit.
- **Refinement worth adopting:** AWT's report format includes both average *and* maximum wait time per hour bucket (see the header definitions at awt.cbp.gov/Specs), so instead of collapsing this to one flat number, store the **low–high band** (e.g., average vs. max, or a percentile spread if you compute your own from the raw export) per airport/hour bucket. This is a better fit for what you actually asked for — a *time window*, not a point-in-time guess — and it's honest about the fact that a week-old historical average can't promise a single minute. The same banding logic should carry through to baggage claim (section 2.5), since that's an even wider-variance heuristic.

### 2.4 Deplaning time — no data source, but well-documented heuristics exist

Published industry figures give a workable model:
- Narrowbody jets: roughly 20 passengers/minute/door once doors open (Airbus-cited industry average), i.e., ~8 minutes to empty a 160-seat aircraft.
- An independent passenger-timed study found a comparable rate of ~24–26 seconds per row from door-open to exit.
- Widebody = two aisles/more rows → roughly double the single-aisle time, matching TakeoffTimer's own "+5 min for widebody" adjustment.

**V1 approach:** take aircraft type from the flight-status API response, map to a simple lookup (narrowbody / widebody / regional jet), apply a flat minutes offset. No live source needed — this is a config table you build once.

### 2.5 Baggage claim — no public data source exists, period

- SITA's BagJourney API tracks real bag events end-to-end but is sold **only to airlines and airports** with an existing SITA relationship — not accessible to a third-party consumer app.
- Independent write-ups converge on a rough range: ~10–15 minutes at fast/regional airports, 20–40+ minutes at large hubs handling widebody international arrivals, with JFK/EWR specifically called out as slower than average due to taxi distances and volume.
- The DOT has a 20-minute standard for bags reaching the carousel after gate arrival, but multiple sources note this is frequently exceeded in practice — treat it as a floor, not a typical value.
- Consumer apps like FlightQueue solve this with **crowdsourced, community-reported wait times** rather than any authoritative feed — worth considering as a v2+ data-improvement mechanism (users self-report actual pickup times, you recalibrate your static table over time), but it's not a V1 dependency.

**V1 approach:** static per-airport baggage baseline, with a simple user-facing toggle ("carry-on only?") since checked-bag status generally isn't available from public flight data.

### 2.6 Gate-to-curb walk / airport size factor — manual research, not an API

No API publishes terminal-to-curb walking distances. This is a small table you build once by hand for JFK (by terminal) and EWR (by terminal), using terminal maps and AirTrain transfer times where relevant (EWR AirTrain and JFK AirTrain both add walk/wait time that a naive "gate to curb" number would miss).

### 2.7 Airport-wide status (nice-to-have context)

FAA's NAS Status (nasstatus.faa.gov) is free and reasonably current, and can flag systemic ground stops/delays as an extra signal layered on top of the flight-specific ETA — not core to V1, but cheap to add.

### 2.8 MyTSA API — dead end, and the wrong checkpoint anyway

Worth ruling out explicitly since it looks promising at first glance. The `dhs.gov/archive/...` URL is itself the tell: it's DHS's own archive of a **retired** API page. The underlying web service (`apps.tsa.dhs.gov/mytsa/wait_times_home.aspx`) has been 302-redirecting to a generic TSA mobile page since at least November 2023, and there is no current public endpoint that returns TSA checkpoint wait data — the crowdsourced/historical wait times TSA still shows live only inside the MyTSA mobile app UI, not through any documented public API.

Even if it were alive, it wouldn't help this use case directly: **TSA screens outbound/departing passengers at security checkpoints; CBP handles passport control for arriving international passengers.** They're different agencies at different checkpoints. TSA wait time matters for someone about to fly, or for a connecting passenger who needs re-screening after an international arrival — not for the typical point-to-point arriving passenger you're modeling for pickup. Reasonable to leave out of the design entirely rather than chase a dead API for a checkpoint that isn't on the arrivals path.

---

## 3. Constructive-skeptic risks worth naming now

1. **The number users most want ("how long will customs take") is the least "live" number in the whole system.** If the UI implies live CBP data the way it implies live flight data, that's misleading. Showing it as a low–high window (section 2.3) rather than a single figure is both more honest and closer to what you originally asked for.
2. **Baggage and deplaning are irreducibly heuristic.** No amount of API integration fixes this — the actual differentiator for accuracy will be how well you tune these two lookup tables, ideally against real observed outcomes, not how many APIs you wire up.
3. **API costs are usage-shaped, not flat.** Both flight-status providers and Google Routes are cheap to prototype and can get expensive if you poll continuously rather than on meaningful triggers (user opens app, flight nears landing, etc.). Design the polling strategy before writing code.
4. **LGA doesn't actually need a customs model** — it has no CBP facility; any "international" arrival there has already cleared US customs in Canada. Including it is easy (deplane + bag + drive only), but it's not part of the customs-time problem you're solving, so don't spend effort building a customs heuristic for it.
5. **International expansion breaks the customs-model assumption entirely**, not just the data source. Within Schengen (e.g., Milan ↔ Madrid), there is **no passport control at all** — only non-Schengen arrivals get checked. There is no CBP-style public wait-time dataset for Italy or Spain that turned up in this research; that piece will need its own investigation when you get there (likely airport-authority press releases or crowdsourced data, not a government feed). Olbia is a small seasonal/regional airport — even less likely to have any published data. Flag this whole area as "research spike required," not "same approach, different airport code."
6. **"Deploy to GitHub Pages" quietly turned this from a zero-infrastructure project into a two-deployment project.** GitHub Pages alone can't safely hold flight-API keys (see section 4), so V1 now needs a small serverless proxy hosted somewhere else, even though it's free and low-effort to set up. Worth knowing going in rather than discovering it mid-build when the first live AviationStack call fails from the browser.

---

## 4. Recommended V1 architecture — updated for GitHub Pages

GitHub Pages changes this section materially, so it's worth walking through *why* rather than just handing you a revised diagram.

**The hard constraint:** GitHub Pages serves static files only — no server-side code (Node/Python/PHP/etc.), no database, and no way to set custom HTTP headers or hide a secret. Anything shipped to it is plainly visible to anyone who opens dev tools. That's fine for the frontend, but it collides with the two live-data APIs:

- **FlightAware AeroAPI explicitly does not support CORS**, and its own troubleshooting docs say directly: browser-based JavaScript use is not recommended because it exposes your API credentials — a backend server should make the request instead. This isn't a soft best-practice, it's a hard technical block (no CORS headers = the browser request fails outright).
- **AviationStack** takes its key as a plain URL query parameter (`?access_key=...`), and the vendor's own guidance is explicit: never expose it in client-side code. Even where CORS might technically work, anyone viewing the page source or network tab could lift the key and burn through your quota (or run up a bill on a paid tier).
- **Google's Routes API** (the REST `routes.googleapis.com` endpoint referenced earlier) falls into Google's "web service" category, which Google's own security guidance says to restrict by server IP, not by website — i.e., it's meant to be called from a backend, not a browser. (Google Places API is even stricter about this and will outright reject a browser-restricted key.)

**So a pure GitHub-Pages-only build can't safely call flight data live.** The practical fix is small, not a rewrite: add one lightweight serverless proxy, hosted elsewhere for free, that GitHub Pages calls over HTTPS. Cloudflare Workers, Vercel Functions, and Netlify Functions all have generous permanent free tiers and deploy straight from a git push, so the workflow stays close to what you're already picturing — GitHub Pages hosts the frontend, one small function (in a separate free deployment) holds your two API keys and forwards flight-status requests. This is the one place the plan gained a moving part it didn't have before; flagging it rather than glossing over it.

**One genuine shortcut for drive time, though:** instead of the REST Routes API, use Google's **Maps JavaScript API** `DirectionsService` (with `drivingOptions`/live traffic) — this is a browser-side SDK, explicitly meant to run client-side with a key restricted by HTTP referrer (e.g., locked to your `github.io` domain). That's Google's own supported pattern for exactly this situation, so **drive time can be called directly from the static GitHub Pages frontend with no proxy needed** — only flight status needs the backend hop.

Revised component list:

| Piece | Where it runs | Needs a backend? |
|---|---|---|
| Frontend (flight #, address input, results UI) | GitHub Pages (static) | No |
| Static config (customs/baggage/deplaning/gate-walk tables) | Bundled JSON shipped with the static site | No — it's just a file, no live call at all |
| Live drive time | Maps JavaScript API `DirectionsService`, called directly from the browser | No — referrer-restricted key is safe client-side |
| Live flight status | AviationStack or FlightAware, called from a small serverless function | **Yes** — Cloudflare Workers / Vercel / Netlify Functions (free tier) |

- **Frontend:** single-page, mobile-first web app — flight number + pickup address in, three-line result out (leave-by / lands-at / curb-time), expandable breakdown section mirroring the TakeoffTimer UX. Plain HTML/CSS/vanilla JS is genuinely sufficient here (one screen, no routing, no state to persist) and keeps the GitHub Pages deploy trivial — just commit `index.html`. If you'd rather work in React/Vite for the dev experience, that's fine too; add a GitHub Actions workflow that builds and publishes the output to the `gh-pages` branch (a well-trodden path), it just adds a build step you don't strictly need for something this small.
- **Flight data:** start on AviationStack's free tier for build/testing, called through your proxy function; evaluate FlightAware AeroAPI (and ask about Foresight pricing) once you want production-grade accuracy or care about predictive vs. schedule-only ETAs.
- **Static reference config (the actual V1 IP):** a small JSON file per airport/terminal containing: baseline customs-wait band (seeded from AWT export), baggage baseline band, gate-to-curb walk time, aircraft-type deplaning offsets. Refreshed manually on a slow cadence (e.g., quarterly), shipped as part of the static site — never queried live.
- **No user accounts needed for V1** — stateless input/output, matching the apparent TakeoffTimer flow. Keeps the build small.

### Mobile-responsive, since it'll mainly run on your phone

This one's a design decision more than a data question, but worth being concrete about given the primary use case is "glance at it while walking to the car":
- Single-column layout by default (no responsive breakpoint needed for a phone-first design — treat wider screens as the exception, not the default, since that's the reverse of how most CSS gets written)
- `<meta name="viewport" content="width=device-width, initial-scale=1">` — easy to forget on a hand-rolled static page and the single most common reason a "responsive" page isn't
- Large tap targets for the flight-number and address inputs (address autocomplete especially — Google's Places Autocomplete widget is finger-friendly by default, worth using rather than a bare text field)
- Keep the initial payload light — flight-search and address-autocomplete JS libraries can be surprisingly heavy; on mobile data this matters more than it would on desktop
- Test against an actual small viewport (not just a resized desktop browser window) before calling it done — emulators sometimes hide overflow/scroll issues real phones show

---

## 5. Estimation model (component sum)

```
Landing time                          ← live, from flight-status API
+ Deplaning offset                     ← static, by aircraft type (narrowbody/widebody)
+ Gate-to-arrivals-hall offset          ← static, by airport/terminal
+ Customs/immigration offset (low–high) ← static band, by airport + hour bucket (0 if domestic/LGA)
+ Baggage claim offset (low–high)       ← static band, by airport + checked-bag toggle
+ Small "aim slightly late" buffer      ← static, ~5 min (curb no-waiting rules)
= Estimated curb time window (earliest–latest)

Leave-by time = Estimated curb time window − live drive time (Google Routes, from pickup address)
```

The two components with genuine public variance data (customs, baggage) drive a **window**, not a point — closer to what you originally asked for ("time window when to expect a passenger") than TakeoffTimer's single-number UI. Deplaning and gate-walk are low-variance enough that a flat offset is fine.

---

## 6. Phased roadmap

**Phase 0 — Data validation spike (1–2 weeks)**
Pull a real AWT export for JFK/EWR by hour bucket. Sign up for AviationStack and FlightAware Personal; run real flight numbers (e.g., an actual transatlantic JFK arrival) through both and compare fields/latency. Make one real Google Routes call. Confirm every piece returns something usable before writing app code.

**Phase 1 — V1 build**
Stand up the GitHub Pages repo (frontend) and a separate free serverless function (Cloudflare Workers/Vercel/Netlify — proxying AviationStack or FlightAware, keeping the key server-side). Flight-number input → live status/ETA via the proxy. Static heuristic tables for JFK + EWR (LGA supported for domestic-only, no customs step). Address input → Maps JavaScript API `DirectionsService` leave-by time, called directly client-side. Single results screen with the three-line summary, mobile-first layout throughout.

**Phase 2 — Calibration**
Add the expandable "how we estimated this" breakdown. Add EWR AirTrain/parking-specific nuances. Soft-launch to a handful of real pickups, log actual vs. estimated curb time, retune the static tables against reality (this is where FlightQueue-style crowdsourcing could plug in later).

**Phase 3 — International (Milan / Madrid / Olbia)**
Separate research spike: confirm Schengen vs. non-Schengen distinctions per route (intra-Schengen = no passport control at all), find whatever local equivalent (if any) exists for a customs/immigration-wait baseline, and rebuild the airport config table from scratch for each city — don't assume the CBP-shaped approach ports over.

---

## 7. Open decisions for you

- Budget ceiling for API spend — determines whether FlightAware's paid Standard tier (real minimum, $100/month) is on the table, or whether V1 stays on free tiers only.
- Public/shareable tool vs. personal-use only — some free API tiers restrict commercial redistribution in their ToS, worth checking before you publicize it.
- Whether to eventually pursue an airline/airport data relationship (SITA-style) for real baggage data — expensive and gated, probably not worth it unless this becomes a real product.
- Interest in crowdsourced actual-time reporting to improve the heuristic tables over time, since no authoritative live source exists for bags or customs.
- Which free serverless host for the flight-status proxy — Cloudflare Workers, Vercel Functions, and Netlify Functions all fit; pick based on whichever you're already comfortable deploying to, since the function itself is a handful of lines.

---

## 8. Verified gotchas before wiring live data

These are confirmed either by research or by an actual test call against AviationStack — not hypothetical risks.

- **AviationStack's free tier is HTTP-only.** Calling `https://api.aviationstack.com/...` can fail outright on the free plan; use `http://`. This only affects the Worker's outbound leg to AviationStack itself — the browser-to-Worker leg stays HTTPS, so this doesn't reopen the key-exposure problem. Confirmed working via a real test call.
- **Google Maps requires a billing account + credit card even to stay within the free tier.** A no-billing "Demo Key" exists but is watermarked "for development purposes only" and rate-capped — fine for local testing, not the deployed site. Set a Cloud budget alert when creating the real key; Google's free threshold isn't a hard cap, and usage above it bills automatically.
- **`aircraft.iata` / `aircraft.icao` came back `null` in a real test call** (`EK205`), with only `icao24` (a transponder hex address, not a type code) populated. Whether that's a free-tier restriction on this specific sub-field or just missing for that tail isn't confirmed by AviationStack's documentation either way — but it means the aircraft-type field the deplaning heuristic was designed around can't be relied on. **V1 fix:** drop the narrowbody/widebody split, use one flat deplaning offset. Optional V2 idea: OpenSky Network publishes a free public `icao24 → aircraft type` lookup that could restore the split later without paying for a richer flight-data plan.
- **A flight number alone doesn't uniquely identify one arrival record.** The same test call returned the requested flight (`codeshared: null`, `flight.iata` matching) twice for the same day — once as a `DXB → MXP` leg, once as an `MXP → JFK` leg — consistent with a multi-sector rotation flying under one flight number. Filtering on flight number + date isn't sufficient; `getFlightStatus()` needs to also filter on arrival airport being in scope (`JFK`/`EWR`/`LGA`), e.g.:
  ```js
  const match = data.find(r =>
    r.flight.iata.toUpperCase() === flightNumber.toUpperCase() &&
    r.codeshared === null &&
    ['JFK', 'EWR', 'LGA'].includes(r.arrival.iata)
  );
  ```
- **Small bonus, not a gotcha:** AviationStack's response includes a pre-computed `delay` field in minutes on both `departure` and `arrival` — no need to manually diff scheduled vs. estimated timestamps for the "on time / delayed" display.

---

## Sources consulted

- CBP Airport Wait Times — https://awt.cbp.gov/ and https://www.cbp.gov/travel/advisories-wait-times
- Frommers, on AWT data lag — https://www.frommers.com/tips/airfare/before-you-fly-during-the-u-s-shutdown-check-these-websites/
- GovOneStop, on AWT scope (passport control only) — https://govonestop.com/go/see-us-airport-wait-times
- trade.gov International Arrivals Processing Times — https://legacy.trade.gov/travelindicators/international-arrivals-processing-times.asp
- FlightAware AeroAPI pricing — https://flightaware.com/api and https://www.flightaware.com/commercial/aeroapi/
- AviationStack pricing/docs — https://aviationstack.com/pricing, https://aviationstack.com/, https://github.com/apilayer/aviationstack
- SkyLink API, aviation API pricing comparison 2026 — https://skylinkapi.com/blog/aviation-data-apis-2026-pricing-coverage-latency/
- Google Routes API billing — https://developers.google.com/maps/documentation/routes/usage-and-billing
- SimpleFlying, narrowbody turnaround/deplaning rates — https://simpleflying.com/narrowbody-jets-ramp-activity-turnaround-time-guide/ and https://simpleflying.com/narrowbody-turnaround-times-time-differences-guide/
- Eldorado, per-row deplaning timing study — https://www.eldo.co/how-long-does-it-take-to-exit-an-airplane.html
- SITA Bag Journey API (B2B only) — https://www.developer.aero/sita-products/sita-bag-journey
- Navan / SkyText, baggage claim wait ranges — https://navan.com/resources/glossary/what-is-baggage-claim, https://www.skytext.co/blog/baggage-claim-times-by-airport
- FlightQueue, crowdsourced baggage/immigration wait times — https://flightqueue.com/
- Wikipedia, LaGuardia Airport (no int'l customs facility) — https://en.wikipedia.org/wiki/LaGuardia_Airport
- CBP, LaGuardia fact sheet — https://www.cbp.gov/document/general-aviation/laguardia-airport-klga-fact-sheet-details
- MyTSA API status (retired, redirect confirmed via Wayback Machine) — https://browse.sh/skills/tsa.gov/check-wait-time-90hawj
- MyTSA mobile app, current wait-time feature description (in-app only) — https://apps.apple.com/us/app/mytsa/id380200364
- DHS, MyTSA Mobile Application PIA — https://www.dhs.gov/publication/dhstsapia-028-mytsa-mobile-application
- CBP AWT header/spec definitions (avg + max fields) — https://awt.cbp.gov/Specs
- GitHub Community, GitHub Pages static-only / no server-side / no custom headers — https://github.com/orgs/community/discussions/167372 and https://github.com/orgs/community/discussions/157852
- FlightAware, AeroAPI does not support CORS, browser use not recommended — https://support.flightaware.com/hc/en-us/articles/32809242173591-Troubleshooting-Common-AeroAPI-Errors
- Aviationstack (APILayer), key exposure warning + query-param auth — https://blog.apilayer.com/aviationstack-new-features-updates/ and https://docs.apilayer.com/aviationstack/docs/aviationstack-api-v-1-0-0
- Google Maps Platform security guidance (client-side SDKs vs. server-side web services) — https://developers.google.com/maps/api-key-best-practices
