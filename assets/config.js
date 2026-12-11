/**
 * Runtime config for the static GitHub Pages frontend.
 * Never put flight-API keys or real Maps keys in this committed file.
 *
 * Local: copy assets/config.local.js.example → assets/config.local.js (gitignored).
 * Pages: GitHub Actions injects GOOGLE_MAPS_API_KEY from repo Secrets at deploy time.
 */
window.APP_CONFIG = {
  // Cloudflare Worker URL (no trailing slash) — public, no secret
  flightProxyBaseUrl: "https://letsflywithme-flight-proxy.teowaits.workers.dev",

  // Left empty in git. Set via config.local.js (local) or Actions secret (Pages).
  googleMapsApiKey: "",

  useFakeFlight: false,

  fakeFlight: {
    flightNumber: "AZ610",
    airport: "JFK",
    scheduledArrival: null,
    estimatedArrival: null,
    status: "active",
    statusLabel: "En route (demo)"
  }
};
