/**
 * Flight-status proxy for LetsFlyWithMe.
 *
 * Holds the AviationStack key server-side and returns a slim payload for the
 * static GitHub Pages frontend. Swap providers by changing getFlightStatus().
 *
 * Secrets (wrangler secret put):
 *   AVIATIONSTACK_ACCESS_KEY
 *
 * CORS allows GitHub Pages + local static servers by reflecting the matched
 * Origin (never '*') — same tightness as the Maps key referrer list.
 *
 * Free-tier AviationStack is HTTP-only for the Worker's outbound call.
 */

// Free tier: HTTP only (confirmed). Browser→Worker stays HTTPS.
const AVIATIONSTACK_BASE = "http://api.aviationstack.com/v1";
const SUPPORTED_ARRIVALS = ["JFK", "EWR", "LGA"];

/** IATA → IANA TZ. V1 airports are all Eastern. */
const AIRPORT_TIMEZONES = {
  JFK: "America/New_York",
  EWR: "America/New_York",
  LGA: "America/New_York",
};

const ALLOWED_ORIGINS = [
  "https://teowaits.github.io",
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
];

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const cors = corsHeadersFor(origin);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/flight-status") {
      return handleFlightStatus(url, env, cors);
    }

    if (request.method === "GET" && url.pathname === "/") {
      return json(
        {
          ok: true,
          service: "letsflywithme-flight-proxy",
          endpoints: ["/flight-status?flight=AZ610&airport=JFK"],
        },
        200,
        cors
      );
    }

    return json({ error: "Not found." }, 404, cors);
  },
};

function isAllowedOrigin(origin) {
  if (!origin) return false;
  return ALLOWED_ORIGINS.some((o) =>
    o instanceof RegExp ? o.test(origin) : o === origin
  );
}

function corsHeadersFor(origin) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

async function handleFlightStatus(url, env, cors) {
  const flight = normalizeFlight(url.searchParams.get("flight"));
  const airport = normalizeAirport(url.searchParams.get("airport"));

  if (!flight) {
    return json({ error: "Query param `flight` is required." }, 400, cors);
  }
  if (!airport) {
    return json(
      {
        error:
          "Query param `airport` is required and must be one of JFK, EWR, LGA.",
      },
      400,
      cors
    );
  }

  if (!env.AVIATIONSTACK_ACCESS_KEY) {
    return json(
      { error: "Server misconfigured: missing flight API secret." },
      500,
      cors
    );
  }

  try {
    const status = await getFlightStatus(flight, airport, env);
    if (!status) {
      return json(
        {
          error: `No ${flight} arrival found at ${airport}. Check the flight number and airport.`,
        },
        404,
        cors
      );
    }
    return json(status, 200, cors);
  } catch (err) {
    console.error("flight-status error:", err?.message || err);
    return json({ error: "Upstream flight provider failed." }, 502, cors);
  }
}

/**
 * Provider abstraction — swap AviationStack for FlightAware AeroAPI here later.
 * Always scopes to a required arrival airport (multi-sector flight numbers).
 */
async function getFlightStatus(flightNumber, arrivalAirport, env) {
  return getAviationStackFlight(flightNumber, arrivalAirport, env);
}

async function getAviationStackFlight(flightNumber, arrivalAirport, env) {
  const base = env.AVIATIONSTACK_BASE_URL || AVIATIONSTACK_BASE;
  const endpoint = new URL(`${base.replace(/\/$/, "")}/flights`);
  endpoint.searchParams.set("access_key", env.AVIATIONSTACK_ACCESS_KEY);
  endpoint.searchParams.set("flight_iata", flightNumber);
  // Narrow to the user-selected arrival airport (avoids wrong multi-sector leg)
  endpoint.searchParams.set("arr_iata", arrivalAirport);
  endpoint.searchParams.set("limit", "10");

  const res = await fetch(endpoint.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
  });

  if (!res.ok) {
    throw new Error(`AviationStack HTTP ${res.status}`);
  }

  const payload = await res.json();
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const match = pickArrivalRow(rows, flightNumber, arrivalAirport);
  if (!match) return null;

  return normalizeProviderFlight(match, flightNumber, arrivalAirport);
}

/**
 * Prefer non-codeshare rows whose arrival.iata matches the requested airport.
 */
function pickArrivalRow(rows, flightNumber, arrivalAirport) {
  const want = flightNumber.toUpperCase();
  const airport = arrivalAirport.toUpperCase();

  const candidates = rows.filter((r) => {
    const iata = String(r?.flight?.iata || "").toUpperCase();
    const arr = String(r?.arrival?.iata || "").toUpperCase();
    return iata === want && arr === airport;
  });

  if (!candidates.length) return null;

  const primary = candidates.find((r) => r.codeshared == null);
  return primary || candidates[0];
}

function normalizeProviderFlight(row, requestedFlight, requestedAirport) {
  const arrival = row.arrival || {};
  const airline = row.airline || {};
  const flight = row.flight || {};
  const statusRaw = String(row.flight_status || "").toLowerCase();

  // Prefer actual times once landed — estimated is often just schedule+delay.
  const bestArrivalRaw =
    statusRaw === "landed"
      ? arrival.actual ||
        arrival.actual_runway ||
        arrival.estimated ||
        arrival.estimated_runway
      : arrival.estimated ||
        arrival.estimated_runway ||
        arrival.actual ||
        arrival.actual_runway;

  // AviationStack free tier returns airport-local wall times with a bogus
  // +00:00/Z suffix. Reinterpret as the arrival airport's timezone → real UTC.
  const scheduledArrival = airportLocalToUtcIso(
    arrival.scheduled,
    requestedAirport
  );
  const estimatedArrival = airportLocalToUtcIso(
    bestArrivalRaw,
    requestedAirport
  );

  return {
    flightNumber:
      flight.iata ||
      requestedFlight ||
      `${airline.iata || ""}${flight.number || ""}`,
    airport: requestedAirport,
    scheduledArrival,
    estimatedArrival,
    // Aircraft type omitted in V1 — free-tier responses had null iata/icao
    status: statusRaw || "unknown",
    statusLabel: labelForStatus(statusRaw),
    delayMinutes: typeof arrival.delay === "number" ? arrival.delay : null,
  };
}

/**
 * Convert an AviationStack timestamp to a real UTC ISO string.
 * Wall-clock components are treated as local to the arrival airport, ignoring
 * any +00:00/Z offset AviationStack attaches (confirmed against JFK schedules).
 */
function airportLocalToUtcIso(raw, airportIata) {
  if (!raw) return null;
  const m = String(raw).match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/
  );
  if (!m) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] || "0");
  const timeZone = AIRPORT_TIMEZONES[airportIata] || "America/New_York";

  return zonedWallTimeToUtcIso(
    year,
    month,
    day,
    hour,
    minute,
    second,
    timeZone
  );
}

/** Map wall-clock time in `timeZone` to a UTC ISO string (handles DST). */
function zonedWallTimeToUtcIso(
  year,
  month,
  day,
  hour,
  minute,
  second,
  timeZone
) {
  let utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const desired = Date.UTC(year, month - 1, day, hour, minute, second);

  for (let i = 0; i < 3; i++) {
    const parts = getTimeZoneParts(utcMs, timeZone);
    const asIfUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second
    );
    const diff = desired - asIfUtc;
    utcMs += diff;
    if (diff === 0) break;
  }

  return new Date(utcMs).toISOString();
}

function getTimeZoneParts(utcMs, timeZone) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const map = Object.create(null);
  for (const part of dtf.formatToParts(new Date(utcMs))) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function normalizeAirport(raw) {
  if (!raw) return "";
  const c = String(raw).toUpperCase().replace(/[^A-Z]/g, "");
  return SUPPORTED_ARRIVALS.includes(c) ? c : "";
}

function labelForStatus(status) {
  switch (status) {
    case "scheduled":
      return "Scheduled";
    case "active":
      return "En route";
    case "landed":
      return "Landed";
    case "cancelled":
      return "Cancelled";
    case "incident":
      return "Incident";
    case "diverted":
      return "Diverted";
    default:
      return status ? status : "Unknown";
  }
}

function normalizeFlight(raw) {
  if (!raw) return "";
  return String(raw)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...cors,
    },
  });
}
