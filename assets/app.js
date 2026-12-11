/**
 * Arrival Pickup Time Estimator — frontend logic.
 *
 * Estimation model (window, not a point):
 *   Landing + deplane + gate-walk + customs(band) + baggage(band) + buffer
 *   = curb-time window
 *   Leave-by = curb window − live drive minutes
 *
 * PLACEHOLDER offsets in airport-config.json are seeded loosely from industry
 * figures and MUST be calibrated against a real CBP AWT export before shipping.
 *
 * Flight status must come from the serverless proxy — never call AviationStack
 * or FlightAware from this browser code.
 */

const cfg = window.APP_CONFIG || {};
const SUPPORTED_AIRPORTS = ["JFK", "EWR", "LGA"];

const els = {
  form: document.getElementById("estimate-form"),
  flight: document.getElementById("flight-number"),
  airport: document.getElementById("arrival-airport"),
  address: document.getElementById("pickup-address"),
  suggestions: document.getElementById("address-suggestions"),
  addressHint: document.getElementById("address-hint"),
  carryOn: document.getElementById("carry-on-only"),
  submit: document.getElementById("submit-btn"),
  status: document.getElementById("status"),
  result: document.getElementById("result"),
  leaveBy: document.getElementById("leave-by"),
  landsAt: document.getElementById("lands-at"),
  curbWindow: document.getElementById("curb-window"),
  breakdownList: document.getElementById("breakdown-list"),
  breakdownNote: document.getElementById("breakdown-note"),
};

let airportConfig = null;
/** @type {{ formattedAddress: string, location: google.maps.LatLng | google.maps.LatLngLiteral } | null} */
let selectedPlace = null;
let mapsReady = false;
let RouteClass = null;
let TravelMode = null;
let RoutingPreference = null;
let TrafficModel = null;

const TIME_FMT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

async function loadAirportConfig() {
  const res = await fetch("assets/airport-config.json");
  if (!res.ok) throw new Error("Could not load airport config.");
  airportConfig = await res.json();
}

function normalizeFlightNumber(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function supportedAirport(code) {
  const c = String(code || "").toUpperCase();
  return airportConfig && airportConfig[c] ? c : null;
}

/**
 * Hour-bucket customs band. V1 only has `default` until AWT export is loaded.
 * LGA: always {0,0} — no CBP facility; do not invent a customs heuristic.
 */
function customsBand(airportCode, arrivalDate) {
  const airport = airportConfig[airportCode];
  if (!airport?.hasCustoms) return { low: 0, high: 0 };

  const hour = arrivalDate.getHours();
  const byHour = airport.customsByHour || {};
  const bucket = byHour[String(hour)] || byHour.default || { low: 20, high: 45 };
  return { low: Number(bucket.low) || 0, high: Number(bucket.high) || 0 };
}

function baggageBand(airportCode, carryOnOnly) {
  const bags = airportConfig[airportCode]?.baggage;
  if (!bags) return { low: 0, high: 0 };
  const key = carryOnOnly ? "carryOnOnly" : "checkedBag";
  const band = bags[key] || { low: 0, high: 0 };
  return { low: Number(band.low) || 0, high: Number(band.high) || 0 };
}

/**
 * Core estimate: returns earliest/latest curb Date and a breakdown for the UI.
 * Deplaning is a single flat offset (V1) — aircraft-type split dropped.
 */
function estimateCurbWindow(flight, { carryOnOnly }) {
  const airport = supportedAirport(flight.airport);
  if (!airport) {
    throw new Error(
      `Airport ${flight.airport || "(unknown)"} is not supported. V1 covers JFK, EWR, and LGA.`
    );
  }

  const landing =
    parseArrival(flight.estimatedArrival) ||
    parseArrival(flight.scheduledArrival);
  if (!landing) {
    throw new Error("Flight is missing a usable arrival time.");
  }

  // Flat deplaning — PLACEHOLDER; no aircraft-type split in V1
  const deplane = Number(airportConfig.deplaningMinutes) || 10;
  const gateWalk = airportConfig[airport].gateToHallMinutes ?? 0;
  const customs = customsBand(airport, landing);
  const baggage = baggageBand(airport, carryOnOnly);
  const buffer = airportConfig.buffer ?? 5;

  const fixedMinutes = deplane + gateWalk + buffer;
  const earliest = addMinutes(landing, fixedMinutes + customs.low + baggage.low);
  const latest = addMinutes(landing, fixedMinutes + customs.high + baggage.high);

  return {
    airport,
    landing,
    earliest,
    latest,
    driveDestination: airportConfig.airportCoords?.[airport] || null,
    breakdown: [
      {
        label: "Estimated landing",
        value: formatTime(landing),
        minutes: null,
      },
      {
        label: "Deplaning",
        value: `+${deplane} min`,
        minutes: deplane,
      },
      {
        label: `Gate to arrivals hall (${airport})`,
        value: `+${gateWalk} min`,
        minutes: gateWalk,
      },
      {
        label:
          airport === "LGA"
            ? "Customs (not applicable at LGA)"
            : "Customs / immigration (typical range)",
        value:
          customs.low === 0 && customs.high === 0
            ? "0 min"
            : `+${customs.low}–${customs.high} min`,
        minutes: null,
        placeholder: airport !== "LGA",
      },
      {
        label: carryOnOnly
          ? "Baggage (carry-on only)"
          : "Baggage claim (typical range)",
        value:
          baggage.low === 0 && baggage.high === 0
            ? "0 min"
            : `+${baggage.low}–${baggage.high} min`,
        minutes: null,
        placeholder: !carryOnOnly,
      },
      {
        label: "Curb buffer (aim slightly late)",
        value: `+${buffer} min`,
        minutes: buffer,
      },
    ],
  };
}

function parseArrival(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60_000);
}

function subtractMinutes(date, minutes) {
  return new Date(date.getTime() - minutes * 60_000);
}

function formatTime(date) {
  return TIME_FMT.format(date);
}

function formatWindow(earliest, latest) {
  if (earliest.getTime() === latest.getTime()) return formatTime(earliest);
  const sameDay = earliest.toDateString() === latest.toDateString();
  if (sameDay) {
    const t = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    const day = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(
      earliest
    );
    return `${day} ${t.format(earliest)} – ${t.format(latest)}`;
  }
  return `${formatTime(earliest)} – ${formatTime(latest)}`;
}

function showStatus(message, isError = false) {
  els.status.hidden = false;
  els.status.textContent = message;
  els.status.classList.toggle("status--error", isError);
}

function clearStatus() {
  els.status.hidden = true;
  els.status.textContent = "";
  els.status.classList.remove("status--error");
}

function renderResult(estimate, drive) {
  const leaveEarliest = subtractMinutes(estimate.earliest, drive.minutes);
  const leaveLatest = subtractMinutes(estimate.latest, drive.minutes);

  els.leaveBy.textContent = formatWindow(leaveEarliest, leaveLatest);
  els.landsAt.textContent = formatTime(estimate.landing);
  els.curbWindow.textContent = formatWindow(estimate.earliest, estimate.latest);

  els.breakdownList.innerHTML = "";
  for (const row of estimate.breakdown) {
    const li = document.createElement("li");
    const a = document.createElement("span");
    const b = document.createElement("span");
    a.textContent = row.label;
    b.textContent = row.value;
    li.append(a, b);
    els.breakdownList.appendChild(li);
  }

  const driveLi = document.createElement("li");
  const driveLabel = document.createElement("span");
  const driveValue = document.createElement("span");
  driveLabel.textContent = "Drive time (live traffic)";
  driveValue.textContent = `${drive.minutes} min · ${drive.text}`;
  driveLi.append(driveLabel, driveValue);
  els.breakdownList.appendChild(driveLi);

  const leaveLi = document.createElement("li");
  const leaveLabel = document.createElement("span");
  const leaveValue = document.createElement("span");
  leaveLabel.textContent = "Leave-by window";
  leaveValue.textContent = formatWindow(leaveEarliest, leaveLatest);
  leaveLi.append(leaveLabel, leaveValue);
  els.breakdownList.appendChild(leaveLi);

  const hasPlaceholders = estimate.breakdown.some((r) => r.placeholder);
  els.breakdownNote.textContent = hasPlaceholders
    ? "Customs and baggage minutes are PLACEHOLDER typical ranges pending calibration against CBP AWT export data — not live waits."
    : "Drive time reflects current traffic when Google Maps is available.";

  els.result.hidden = false;
}

/**
 * Fake flight for local/UI testing when proxy is not configured.
 * Arrival defaults to ~3 hours from now so leave-by stays in the future.
 */
function getFakeFlight(flightNumber, airport) {
  const base = { ...(cfg.fakeFlight || {}) };
  const arrival = new Date(Date.now() + 3 * 60 * 60 * 1000);
  arrival.setMinutes(0, 0, 0);
  return {
    flightNumber:
      normalizeFlightNumber(flightNumber) || base.flightNumber || "DEMO1",
    airport: airport || base.airport || "JFK",
    scheduledArrival: base.scheduledArrival || arrival.toISOString(),
    estimatedArrival: base.estimatedArrival || arrival.toISOString(),
    status: base.status || "active",
    statusLabel: base.statusLabel || "Demo flight",
  };
}

async function fetchFlightStatus(flightNumber, airport) {
  const useFake = cfg.useFakeFlight || !cfg.flightProxyBaseUrl;
  if (useFake) {
    return getFakeFlight(flightNumber, airport);
  }

  const base = String(cfg.flightProxyBaseUrl).replace(/\/$/, "");
  const url =
    `${base}/flight-status?flight=${encodeURIComponent(flightNumber)}` +
    `&airport=${encodeURIComponent(airport)}`;
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || `Flight lookup failed (${res.status}).`);
  }
  return body;
}

/**
 * Load Maps JS bootstrap, then import places + routes libraries.
 * Address search uses the Place Autocomplete Data API (not the Widget).
 * Drive time uses Route.computeRoutes from the routes library (not legacy
 * DirectionsService — unavailable on new Cloud projects).
 */
function loadMapsBootstrap(key) {
  return new Promise((resolve, reject) => {
    if (window.google?.maps?.importLibrary) {
      resolve();
      return;
    }

    const callbackName = "__lfwmMapsReady";
    window[callbackName] = () => {
      delete window[callbackName];
      resolve();
    };

    const script = document.createElement("script");
    script.src =
      `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}` +
      `&loading=async&callback=${callbackName}`;
    script.async = true;
    script.onerror = () =>
      reject(
        new Error(
          "Maps script failed to load. Check the API key and referrer restrictions."
        )
      );
    document.head.appendChild(script);
  });
}

function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function clearSuggestions() {
  els.suggestions.innerHTML = "";
  els.suggestions.hidden = true;
  els.address.setAttribute("aria-expanded", "false");
}

function setSuggestionsOpen(open) {
  els.suggestions.hidden = !open;
  els.address.setAttribute("aria-expanded", open ? "true" : "false");
}

/**
 * Custom address UI via Place Autocomplete Data API — plain <input> + <ul>.
 * Avoids PlaceAutocompleteElement (Widget), whose shadow listbox can stay empty
 * even when network responses succeed.
 */
async function initAddressAutocomplete(inputEl, listEl) {
  const { AutocompleteSessionToken, AutocompleteSuggestion } =
    await google.maps.importLibrary("places");

  let sessionToken = new AutocompleteSessionToken();
  let requestSeq = 0;

  const runSearch = debounce(async () => {
    const value = inputEl.value.trim();
    // Typing after a selection invalidates the previous place
    selectedPlace = null;

    if (!value) {
      clearSuggestions();
      return;
    }

    const seq = ++requestSeq;
    try {
      const { suggestions } =
        await AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: value,
          includedRegionCodes: ["us"],
          language: "en-US",
          sessionToken,
        });

      if (seq !== requestSeq) return; // stale response

      listEl.innerHTML = "";
      if (!suggestions?.length) {
        clearSuggestions();
        return;
      }

      for (const suggestion of suggestions) {
        const prediction = suggestion.placePrediction;
        if (!prediction) continue;

        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.textContent = prediction.text?.text || "";
        li.addEventListener("mousedown", (event) => {
          // Prevent input blur before click handler runs
          event.preventDefault();
        });
        li.addEventListener("click", async () => {
          try {
            const place = prediction.toPlace();
            await place.fetchFields({
              fields: ["formattedAddress", "location"],
            });
            selectedPlace = {
              formattedAddress: place.formattedAddress || "",
              location: place.location,
            };
            inputEl.value =
              place.formattedAddress || prediction.text?.text || "";
            clearSuggestions();
            // New session after a completed selection (billing)
            sessionToken = new AutocompleteSessionToken();
          } catch (err) {
            console.error(err);
            showStatus(
              "Could not load that place. Try another suggestion.",
              true
            );
          }
        });
        listEl.appendChild(li);
      }

      setSuggestionsOpen(true);
    } catch (err) {
      console.error("AutocompleteSuggestion error", err);
      clearSuggestions();
      const host = window.location.hostname;
      const isLocal = host === "127.0.0.1" || host === "localhost";
      showStatus(
        isLocal
          ? "Places blocked on this origin. In Cloud Console add referrers http://127.0.0.1 and http://127.0.0.1/* (and localhost equivalents), or pin the port: http://127.0.0.1:5500 and http://127.0.0.1:5500/*. Do not use :* — Google rejects it."
          : "Places autocomplete failed — check the Maps key referrer list and Places API (New).",
        true
      );
    }
  }, 200);

  inputEl.addEventListener("input", runSearch);
  inputEl.addEventListener("keydown", (event) => {
    if (event.key === "Escape") clearSuggestions();
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".address-wrap")) clearSuggestions();
  });
}

async function initGoogleMaps() {
  const key = cfg.googleMapsApiKey || "";
  if (!key) throw new Error("missing-key");

  await loadMapsBootstrap(key);

  // Autocomplete first so address UI works even if Routes isn't enabled yet
  await initAddressAutocomplete(els.address, els.suggestions);

  const routesLib = await google.maps.importLibrary("routes");
  if (!routesLib?.Route) {
    throw new Error(
      "Maps Routes library missing Route class — enable Routes API on the Cloud project."
    );
  }
  RouteClass = routesLib.Route;
  TravelMode = routesLib.TravelMode;
  RoutingPreference = routesLib.RoutingPreference;
  TrafficModel = routesLib.TrafficModel;

  mapsReady = true;
}

function enableAddressFallback() {
  els.addressHint.hidden = false;
}

/**
 * Live drive time via Maps JS Route.computeRoutes (traffic-aware).
 * Replaces legacy DirectionsService, which new Cloud projects cannot enable.
 * This is the JS Routes library (referrer-restricted key) — not the REST
 * Routes API called with an IP-restricted server key.
 */
async function getDriveTimeMinutes(origin, destinationLatLng) {
  if (!RouteClass || !TravelMode) {
    throw new Error("Google Maps Routes library is not loaded.");
  }

  const request = {
    origin,
    destination: destinationLatLng,
    travelMode: TravelMode.DRIVING,
    routingPreference: RoutingPreference.TRAFFIC_AWARE_OPTIMAL,
    trafficModel: TrafficModel.BEST_GUESS,
    fields: ["durationMillis", "localizedValues"],
  };

  const { routes } = await RouteClass.computeRoutes(request);
  const route = routes?.[0];
  if (!route || route.durationMillis == null) {
    throw new Error("No drive duration returned.");
  }

  const minutes = Math.max(1, Math.round(Number(route.durationMillis) / 60_000));
  const text =
    route.localizedValues?.duration ||
    `${minutes} min`;

  return { minutes, text };
}

function getFallbackDriveMinutes() {
  return { minutes: 45, text: "45 min (demo; add Maps key for live traffic)" };
}

function resolveOrigin() {
  if (selectedPlace?.location) {
    return selectedPlace.location;
  }
  const text = els.address.value.trim();
  if (text) return text;
  throw new Error("Enter or select a pickup address.");
}

async function onSubmit(event) {
  event.preventDefault();
  clearStatus();
  els.result.hidden = true;

  const flightNumber = normalizeFlightNumber(els.flight.value);
  if (!flightNumber) {
    showStatus("Enter a flight number.", true);
    return;
  }

  const airport = String(els.airport.value || "").toUpperCase();
  if (!SUPPORTED_AIRPORTS.includes(airport)) {
    showStatus("Choose an arrival airport (JFK, EWR, or LGA).", true);
    return;
  }

  try {
    resolveOrigin();
  } catch (err) {
    showStatus(err.message, true);
    return;
  }

  els.submit.disabled = true;
  showStatus("Looking up flight and drive time…");

  try {
    const flight = await fetchFlightStatus(flightNumber, airport);

    // Trust the user-selected airport (required); proxy also filters by arr_iata
    flight.airport = airport;

    if (String(flight.status || "").toLowerCase() === "cancelled") {
      throw new Error("That flight is cancelled — no curb estimate available.");
    }

    const estimate = estimateCurbWindow(flight, {
      carryOnOnly: els.carryOn.checked,
    });

    if (!estimate.driveDestination) {
      throw new Error(`Missing coordinates for ${estimate.airport}.`);
    }

    let drive;
    if (mapsReady) {
      try {
        drive = await getDriveTimeMinutes(
          resolveOrigin(),
          estimate.driveDestination
        );
      } catch (driveErr) {
        const msg = String(driveErr?.message || driveErr);
        if (/PERMISSION_DENIED|has not been used|routes\.googleapis/i.test(msg)) {
          throw new Error(
            "Routes API is not enabled on this Google Cloud project. Enable it at console.cloud.google.com → APIs → Routes API, add it to the key’s API restrictions, then retry."
          );
        }
        throw driveErr;
      }
    } else {
      drive = getFallbackDriveMinutes();
    }

    const demoNote =
      cfg.useFakeFlight || !cfg.flightProxyBaseUrl
        ? `Using demo flight data (${flight.statusLabel || flight.flightNumber}). `
        : "";
    const mapsNote = mapsReady
      ? ""
      : "Maps key not set or failed to load — drive time is a demo fallback. ";

    clearStatus();
    if (demoNote || mapsNote) {
      showStatus(`${demoNote}${mapsNote}`.trim());
    }

    renderResult(estimate, drive);
  } catch (err) {
    console.error(err);
    showStatus(err.message || "Something went wrong.", true);
  } finally {
    els.submit.disabled = false;
  }
}

async function boot() {
  els.form.addEventListener("submit", onSubmit);

  try {
    await loadAirportConfig();
  } catch (err) {
    showStatus(err.message, true);
    return;
  }

  try {
    await initGoogleMaps();
  } catch (err) {
    console.warn(err);
    enableAddressFallback();
    if (err.message !== "missing-key") {
      showStatus(
        "Maps could not load (check key referrers / enabled APIs). Address field is plain text; drive time will use a demo fallback until Maps works.",
        true
      );
    }
  }
}

boot();
