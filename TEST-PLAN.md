# Likestop deployment test plan

Status: deployment smoke plan · Last run: 2026-12-07 · Environment: Cloudflare Pages + Workers

## How to run

```bash
node test/deploymenttest.mjs
```

Optional overrides:

```bash
LIKESTOP_PAGES="https://likestop-prototype.pages.dev" \
LIKESTOP_API="https://api.likestop.workers.dev/v1" \
LIKESTOP_CUSTOM="https://likeabus.app" \
LIKESTOP_ORIGIN="https://likestop-prototype.pages.dev" \
node test/deploymenttest.mjs
```

`A004` is skipped unless `CF_ANALYTICS_TOKEN` and `CF_ACCOUNT_ID` are set.

## Global deployment scenarios

### G001 — Pages root serves the app

Loads the Pages root and checks for a successful response, the `Likestop` title, and the
`js/core/config.js` script. This catches a missing index page, a broken deployment, or a
page shell that no longer loads its API configuration.

### G002 — Extensionless `/likestop` route resolves

Requests `/likestop` with redirects enabled and checks the final page is the Likestop
shell. This protects short or previously shared URLs and verifies the Pages routing and
redirect configuration.

### G003 — Worker WMATA proxy responds

Calls the WMATA stop endpoint through the Worker with an allowed origin. This verifies the
Worker is running, the provider allowlist accepts the path, and the WMATA secret is still
configured.

### G004 — Worker preflight allows the Pages origin and identity header

Sends an `OPTIONS` preflight with the Pages origin, `GET`, and `X-Likestop-Id`. This
confirms browsers on the deployed page can call the Worker with the anonymous analytics
header without being blocked by CORS.

### G005 — Worker rejects a disallowed origin

Sends a request with an unrelated `Origin` and expects `403`. This verifies the Worker
does not become an open proxy for arbitrary websites.

### G006 — Worker rejects an unknown path

Requests a non-allowlisted WMATA path and expects a `404` JSON error. This checks the SSRF
allowlist remains narrow and error responses do not fall through to an upstream request.

### G007 — Worker rejects non-GET methods

Sends `POST` to a provider path and expects `405`. This protects the proxy and upstream
credentials from unintended write methods.

### G008 — Static topology is served from cache

Requests the same WMATA stop directory twice and checks the second response has an
`X-Cache` value other than `MISS`. This verifies Cache API/KV topology caching is active
and not silently bypassed after deployment.

### G009 — Deployed page has no provider keys or password gate

Scans the deployed page for key blobs, client key decryption, and the old password gate.
This is a release-safety check: provider credentials must remain only in Worker secrets.

### G010 — Custom domain serves the app

Loads `https://likeabus.app/` and checks for the Likestop title. The test skips rather
than fails when DNS/TLS is not ready. This validates the Pages custom domain, certificate,
and DNS records.

## Analytics scenarios

### A001 — Tracking endpoint accepts anonymous events

Calls `/v1/track` with an event, anonymous ID, city, mode, and distance fields and expects
`204` plus the correct CORS origin. This verifies the Worker analytics endpoint is routed,
accepts the event shape, and never affects the user-facing request path.

### A002 — Page sets an anonymous ID and sends events

Checks the deployed page for `trackEvent`, `page_view`, `nearest_stop`, and that
`js/core/config.js` creates the `likestop_id` first-party cookie. This validates the
no-login client tracking path.

### A003 — API requests carry the anonymous ID header

Calls a provider endpoint with `X-Likestop-Id` and expects success. Combined with G004,
this confirms the Worker accepts and logs anonymous request identity.

### A004 — Analytics Engine SQL API is queryable

Runs a `SELECT 1` against the Analytics Engine SQL API when `CF_ANALYTICS_TOKEN` and
`CF_ACCOUNT_ID` are provided. This is the end-to-end check that metrics can be read back;
it is skipped when credentials are absent.

## Washington DC scenarios

### LDC001 — DC nearby stops endpoint returns stops

Requests `jStops` with the Cleveland Park coordinates and checks the response has stops
with IDs, names, and routes. This verifies the DC stop lookup and Worker WMATA credential.

### LDC002 — DC route details expose ordered stops and a start/end

Requests `jRouteDetails` for D72, selects a direction with more than one stop, and checks
the shape plus distinct first and last stops. This verifies the data needed by route
expansion and the board’s start/end drawing.

### LDC003 — DC predictions endpoint returns live rows

Requests `jPredictions` for stop `1002135` and checks for at least one prediction. This
verifies the live ETA endpoint, not just static stop data.

## Boston scenarios

### LBO001 — Boston nearby stops endpoint returns stops

Requests MBTA stops near Logan with bus filters and checks coordinates and a non-empty
result. This verifies MBTA stop lookup and the Worker MBTA credential.

### LBO002 — Boston route directory contains SL1

Requests MBTA bus routes and checks SL1 is present. This verifies the route directory used
by search, bookmarks, and route badges.

### LBO003 — Boston predictions endpoint returns live rows

Requests predictions for stop `17091` with route and trip includes and checks for rows.
This verifies the batched live endpoint used by the Boston adapter.

### LBO004 — Boston route pattern resolves ordered trip stops

Fetches SL1 route patterns, follows the representative trip, and checks its included stops.
This verifies the data used for “Next stops…” and route expansion for Boston.

## London scenarios

### LLO001 — London stop metadata endpoint responds

Requests Oxford Circus and checks the NaPTAN ID and line list. This verifies the TfL stop
lookup and Worker TfL headers.

### LLO002 — London arrivals endpoint returns live rows

Requests Oxford Circus arrivals and checks for destinations. This verifies the live TfL
row feed and the Worker’s `app_key` handling.

### LLO003 — London line sequence exposes ordered stops and endpoints

Requests the Victoria line route sequence and checks for an ordered sequence with distinct
start and end stops. This verifies TfL pattern data for route expansion.

### LLO004 — London nearby StopPoint endpoint responds

Requests nearby stop points with the same `stopTypes` filters the app uses. This verifies
the London Nearby provider and catches missing query parameters that cause a 502.

## New York City scenarios

### LNYC001 — NYC GTFS-Realtime feed decodes

Fetches the deployed `gtfsrt.js`, loads the `nyct%2Fgtfs` feed through the Worker, and
checks decoded trips have route or trip identifiers. This verifies the protobuf path end to
end.

### LNYC002 — NYC static station and route data loads

Loads the deployed `nyc-data.js` and checks station/route counts, route `1`, and Times
Sq-42 St. This verifies the generated static bundle is present and parseable.

### LNYC003 — NYC patterns expose valid start/end stations

Checks a route `1` pattern has at least two station IDs and both endpoints exist in the
station table. This verifies the data behind NYC route expansion.

### LNYC004 — NYC feed header timestamp is fresh

Parses the feed header and checks it is less than 20 minutes old. This catches a stale
GTFS-Realtime feed or a Worker cache regression.

## Stockholm scenarios

### LSTO001 — Stockholm T-Centralen departures respond

Requests site `9002` and checks for metro departures. This verifies the keyless SL
Transport API path and Worker proxy.

### LSTO002 — Stockholm Slussen departures respond

Requests site `9192` and checks for a non-empty departure list. This exercises a different
SL site and the multi-mode response shape.

### LSTO003 — Arlanda Express exposes both directions

Requests `/v1/arlanda/plan-your-journey` and checks both direction arrays and their
departure/arrival fields. It also requires at least one departure within the next 24 h in
each direction, preventing a stale server-rendered timetable from passing.

### SIRI001 — Siri endpoint returns nearby buses

Requests `/v1/siri/departures` with Stockholm Central coordinates and `format=json`. Checks
for at least one departure, a route/destination, an ETA, a stop distance, a bus/train mode,
a two-row limit, and the 100-mile default. This verifies the Shortcut-facing endpoint and SL
local-time conversion.

### SIRI003 — Siri endpoint picks the nearest city

Uses Washington DC coordinates and verifies the response identifies `washington-dc` and
contains WMATA bus or train rows. This checks nearest-city selection and the non-Stockholm
provider path.

### LSTO004 — Stockholm static patterns expose valid start/end stops

Loads `stockholm-data.js` and checks a metro 10 pattern has ordered stops with valid,
distinct endpoints. This verifies route-expansion data for Stockholm.

### LSTO005 — Stockholm stop-to-site mapping supports expansion

Loads `stockholm-sites.js` and checks the mapping size plus T-Centralen bus/metro and
Arlanda samples. This verifies the GTFS-stop → SL-site bridge used for live departures.

### LSTO006 — Stockholms central commuter route expansion is ready

Fetches site `9001`, finds a commuter departure, maps its line to the static route, and
checks the route pattern contains Stockholms central before its terminal. This catches the
site-mapping and terminal-filter bugs that produced “no further stops.”

## Data consistency scenarios

### D001 — All deployed script tags load

Extracts local `<script src>` values from the deployed page and requests each one. This
catches a missing city adapter, config file, or generated data bundle.

### D002 — Stockholm patterns reference existing stops/stations

Iterates every Stockholm pattern and checks each stop ID exists in the static station or
bus-stop table. This catches a stale or partially rebuilt `stockholm-data.js`.

### D003 — NYC patterns reference existing stations

Iterates every NYC pattern and checks each station ID exists. This catches a corrupted or
mismatched `nyc-data.js`.

### D004 — Stockholm route endpoints have names

Checks representative metro, commuter, and bus routes have valid named first and last
stops. This verifies route labels and terminal directions for expansion.

### D005 — Stockholm site mapping covers the key stops

Checks the site mapping contains the T-Centralen bus/metro and Arlanda central samples.
This guards against an incomplete `stockholm-sites.js` refresh.

## Additional recommended scenarios

These are recommended next additions, not yet automated in `deploymenttest.mjs`.

### G011 — TLS and apex/www redirect

Check `https://www.likeabus.app/` resolves, is covered by a valid certificate, and either
serves the app or redirects consistently to the chosen canonical host.

### G012 — Maintenance mode

Run `npm --prefix cloudflare run stop` in a staging environment and verify the Pages
maintenance page and Worker `503` response, then `start` again. This tests the operational
kill switch.

### G013 — Rate-limit behavior

Burst requests beyond the provider or Worker limit and verify `429`, the backoff path, and
that the page keeps cached content visible. Free-plan request budgets make this important.

### A005 — Analytics write and read-back

With Analytics Engine enabled and a token available, log a unique deployment event, wait
for ingestion, and query it by anonymous ID. This is the true end-to-end metric test.

### A006 — Nearest-stop distance buckets

Send nearest-stop events at 500 ft, 2,000 ft, and 6,000 ft and verify the `under_1000ft`,
`thousands_ft`, and `miles` buckets in the dashboard query.

### D006 — Cache invalidation

Deploy a changed static route/stop fixture and verify the Worker serves the new copy after
the cache version/prefix changes rather than a stale edge entry.

### LDC004 — DC provider failure isolation

Return an upstream error for the DC provider and verify the DC error row appears while
other cities and cached topology continue to work.

### LBO005 — Boston provider failure isolation

Return an upstream error for MBTA and verify Boston cards degrade to the error state without
blanking the page or blocking other city requests.

### LLO005 — London provider failure isolation

Return an upstream error for TfL and verify the London page keeps cached stops and shows
predictions-unavailable rows rather than a blank board.

### LNYC005 — NYC feed failure isolation

Return an upstream error for the NYC GTFS-Realtime feed and verify stale-trip fallback and
the error state behave without affecting other cities.

### LSTO007 — Stockholm provider failure isolation

Return an upstream error for the SL Transport API and verify cached topology, Arlanda
Express, and the page’s error rows continue to work.

## Last run

```text
39 passed, 0 failed, 1 skipped
```

`A004` was skipped because no `CF_ANALYTICS_TOKEN` / `CF_ACCOUNT_ID` was available. A001
and A003 confirm the tracking transport and identity header are deployed; Analytics Engine
write/read-back remains pending until the account entitlement is enabled.
