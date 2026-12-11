/**
 * Runtime config for the local static frontend.
 * Never put flight-API keys or real Maps keys in this committed file.
 *
 * Local: copy assets/config.local.js.example → assets/config.local.js (gitignored)
 * and set googleMapsApiKey there.
 */
window.APP_CONFIG = {
  // Optional Cloudflare Worker URL (no trailing slash). Public endpoint — protect
  // AviationStack spend by keeping CORS localhost-only and/or taking the Worker down.
  flightProxyBaseUrl: "https://letsflywithme-flight-proxy.teowaits.workers.dev",

  // Left empty in git. Set via gitignored assets/config.local.js.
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
