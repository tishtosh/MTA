# Likestop server design: Cloudflare Worker prototype for secrets and topology caching

Status: implemented · Audience: 10 testers across DC, Boston, London, NYC, and Stockholm
Target: `likestop.html`, `js/cities/*`, `js/core/*` · Host: free `workers.dev`

## 1. Prototype constraints

This design is deliberately smaller than a production deployment. The goal is to let ten testers use the page with provider keys out of the browser, while caching the static route and stop data that does not need to be fetched repeatedly.

| Constraint | Decision |
|------------|----------|
| Hosting | Cloudflare Workers free plan |
| URL | Easy-to-type `workers.dev` hostname, no custom domain |
| Users | 10 testers in different cities |
| Page hosting | Existing GitHub Pages site |
| Build step | None; the page stays a static HTML/JS app |
| Paid Cloudflare features | None required |

Example Worker URL:

```text
https://api.likestop.workers.dev/v1/wmata/Bus.svc/json/jStops
https://api.likestop.workers.dev/v1/mbta/stops
https://api.likestop.workers.dev/v1/tfl/StopPoint/940GZZLUOXC/Arrivals
https://api.likestop.workers.dev/v1/mta/nyct%2Fgtfs
```

`api.likestop.workers.dev` is short enough to share in a message and to hard-code in the page. The account-level `workers.dev` subdomain (`likestop`) is chosen once and must be globally unique; the Worker name (`api`) is separate. If the subdomain is taken, try another short name such as `likestop-test` or `likestop10`.

Free-plan facts that shape the design:

| Free allowance | Implication |
|----------------|-------------|
| 100,000 Worker requests/day | Ten testers are well inside this if polling stays near the 30 s default and hidden tabs pause. |
| 10 ms CPU per invocation | Proxy and cache; do not parse or transform large JSON bodies in the Worker. |
| KV: 100,000 reads/day, 1,000 writes/day, 1 GB | Use KV for a handful of daily static snapshots, not per-request writes. |
| Cache API | Available; per-data-center and evictable, not global storage. |
| Cron Triggers | Available; one daily topology refresh is enough. |
| `workers.dev` | Works without a domain, but zone-level Cache Rules, Tiered Cache, and zone Rate Limiting are not available. |
| Cloudflare Access | Normally applied to a Cloudflare-proxied hostname; a plain `workers.dev` host is not a managed zone, so plan on a custom domain before using it. |
| Durable Objects / R2 | Not needed for ten users; leave them out of the prototype. |

Request budget estimate: one active tester polling one stop every 30 s makes 120 requests/hour. Ten testers for 8 hours is 9,600 requests before nearby tiers, static lookups, and preflights. Even with generous headroom, stay under 100,000/day by keeping the page's existing cadence and hidden-tab pause.

Do not add a custom domain to the prototype. It adds DNS and TLS work, and the free `workers.dev` URL is the point.

## 2. Current state

| Concern | Today |
|---------|-------|
| WMATA key | `WMATA_API_KEY` Worker secret; injected by `server/src/index.js` |
| MBTA key | `MBTA_API_KEY` Worker secret |
| TfL key | Optional `TFL_APP_KEY` Worker secret; keyless works at low volume |
| MTA GTFS-RT | Keyless protobuf feeds proxied through the Worker |
| Analytics | Anonymous page/API events written to Workers Analytics Engine |
| Provider bases | `js/core/config.js` points every provider at `/v1/*` |
| Static topology | 12-24 h Worker cache, KV snapshot, plus per-browser `localStorage` |
| Live arrivals | Worker micro-cache, tiered by the page |
| Access gate | Removed; the page starts immediately and contains no keys |

The page never receives a provider credential. `server/src/index.js` strips client-supplied
credential parameters and injects the Worker secret.

## 3. Target architecture

```text
Browser (GitHub Pages)
   |
   |  HTTPS + CORS allowlist
   v
Cloudflare Worker  api.likestop.workers.dev
   |-- Cache API per data center
   |-- Workers KV for canonical static topology
   |-- request validation and secret injection
   |
   +--> api.wmata.com               (WMATA key)
   +--> api-v3.mbta.com             (MBTA key)
   +--> api.tfl.gov.uk              (TfL app_key)
   +--> api-endpoint.mta.info       (keyless GTFS-RT)
```

The Worker is stateless per request. Credentials come only from Worker secrets.

## 4. Request routing

Use one Worker with a versioned provider prefix. The page-facing URL is stable; the Worker maps it to the provider.

| Prefix | Upstream base | Secret | Credential placement |
|--------|---------------|--------|----------------------|
| `/v1/wmata/` | `https://api.wmata.com/` | `WMATA_API_KEY` | `api_key` query param |
| `/v1/mbta/` | `https://api-v3.mbta.com/` | `MBTA_API_KEY` | `api_key` query param |
| `/v1/tfl/` | `https://api.tfl.gov.uk/` | `TFL_APP_KEY` (optional) | `app_key` query param |
| `/v1/sl/` | `https://transport.integration.sl.se/v1/` | none | none |
| `/v1/arlanda/` | `https://www.arlandaexpress.com/` | none | none |
| `/v1/mta/` | `https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/` | none today | none |

Rules:

- Accept `GET` and `OPTIONS` only. Return `405` for other methods.
- Match a provider prefix and a provider-specific path allowlist. Return `404` for anything else. This is the SSRF boundary.
- Preserve the MTA feed name's encoded slash (`nyct%2Fgtfs`). Do not decode and re-encode the path blindly.
- Set `User-Agent: like-a-bus/1.0` for TfL instead of forwarding the browser's.
- Do not follow redirects blindly; use `redirect: "manual"` and reject unexpected `3xx`.

## 5. Secrets and "login" handling

### 5.1 Provider credentials

Store keys as Worker secrets, not in `[vars]`, not in the repo, and never in a client-readable response.

```bash
wrangler secret put WMATA_API_KEY
wrangler secret put MBTA_API_KEY
wrangler secret put TFL_APP_KEY
```

Strip client-supplied `api_key`, `app_key`, `key`, and `token` parameters before building the upstream URL. The browser cannot choose or override the credential.

Then remove from the page:

- `KEY_BLOB`, `MBTA_KEY_BLOB`, `TFL_KEY_BLOB`;
- `decryptKey` and `unlockAccess`;
- the `API_KEY`/`MBTA_KEY`/`TFL_KEY` globals;
- the password gate, its markup, and its event handlers.

### 5.2 No page password

The prototype has no web page password. The page loads and starts immediately; there is no passphrase, no key decryption, and no gate endpoint. Provider keys are still hidden in Worker secrets, which is the point of the Worker.

Without a gate, anyone with the `workers.dev` URL can use the proxy; the CORS origin is not a secret. That is accepted for a ten-tester feedback round. Cloudflare Access needs a Cloudflare-proxied hostname, which a plain `workers.dev` URL is not; if the prototype ever needs real access control, that is a post-prototype upgrade, not a client-side password.

### 5.3 Staying within the free plan

There is no reliable global request cap on the free plan without a paid or stateful service. Keep usage under the 100,000 requests/day allowance by design:

1. Keep the page refresh at 30 s or slower and keep the existing hidden-tab pause and nearby tiers.
2. Cache static topology and micro-cache live endpoints, so each tester poll does not become a provider call.
3. Use a per-isolate request coalescer for duplicate misses.
4. Restrict CORS to the GitHub Pages origin and localhost; do not reflect arbitrary origins.
5. Watch Workers Analytics during the round. Treat 60,000 requests/day as an early-warning threshold; if it is crossed, raise the refresh interval, reduce nearby polling, or pause the Worker.
6. If the free allowance is exhausted, expect requests to fail until the daily reset. The page then shows its existing failure rows; do not add a paid overage path for this prototype.

If abuse is observed, the cheapest free-plan mitigation is an in-isolate fixed-window counter that returns `429` above a per-IP cap. It is approximate because isolates and cache entries are per data center, but it is enough to blunt a runaway client. Do not add KV counters per request; the free write allowance is too small.

### 5.4 Key secrecy vs abuse

Hiding keys stops key theft. It does not stop someone with the Worker URL from spending provider quota. On the free plan, with no zone-level rate limiting, the practical controls are the free-plan guardrails above plus monitoring via Workers Analytics and `wrangler tail`.

CORS is not authentication; `Origin` can be forged outside a browser. For ten testers, that is acceptable. A custom domain, Cloudflare Access, and zone rate limits are post-prototype upgrades.

## 6. Worker request pipeline

1. Handle `OPTIONS` with CORS headers and `204`.
2. Reject non-`GET` methods with `405`.
3. Match the provider prefix and path allowlist.
4. Keep only allowlisted query parameters. Drop credential parameters.
5. Build the upstream URL and add the secret.
6. Classify the request as `static` or `live`.
7. Serve static responses from Cache API/KV; fetch live responses directly or through the micro-cache.
8. Return a stable error shape; never leak upstream secrets or headers.

Error shape:

```json
{ "error": "upstream_unavailable", "status": 503, "provider": "wmata" }
```

The page already renders a muted "predictions unavailable" row when one stop fails, so failing a request is safer than serving unrelated data.

Free-plan CPU is tight. Keep the Worker to header manipulation, cache lookup, and a single `fetch`. Do not parse JSON bodies or rebuild provider payloads.

## 7. Caching for ten users

### 7.1 What is cached

| Class | Examples | Cache behavior |
|-------|----------|----------------|
| Static topology | WMATA `jStops` full directory, `jRouteDetails`; MBTA `/stops`, `/routes`, `/route_patterns`, `/trips` stop lists; TfL `/StopPoint/{id}`, `/Line/Mode/*`, `/Line/{id}/StopPoints`, `/Line/{id}/Route/Sequence/*`; WMATA rail GTFS zip | KV + Cache API, hours to a day |
| Nearby lookups | WMATA `jStops?Lat/ Lon/Radius`; MBTA nearby `/stops`; TfL nearby `/StopPoint?lat/lon/radius` or `/StopPoint/Search` | Cache API only, short TTL; never KV |
| Live | WMATA `jPredictions`; MBTA `/predictions`; TfL `/Arrivals`; MTA GTFS-RT | Bypass cache or 5-10 s micro-cache |
| Not proxied | MTA/subway static GTFS zips; generated `js/cities/nyc-data.js` | Keep in the repo or fetch from the source at development time |

The existing `scripts/build-nyc-data.mjs` output stays in the repo (about 45 KB). Do not add R2 for the prototype.

### 7.2 TTLs

| Provider / resource | Layer | TTL |
|---------------------|-------|-----|
| WMATA full `jStops` (no Lat/Lon) | KV + Cache | 24 h |
| WMATA `jStops` nearby | Cache only | 10 min |
| WMATA `jRouteDetails` | KV + Cache | 12 h |
| WMATA `jPredictions` | Cache micro | 5 s |
| MBTA `/stops`, `/routes`, `/route_patterns` | KV + Cache | 24 h |
| MBTA `/trips`, `/trips/{id}` stop lists | KV + Cache | 12 h |
| MBTA `/predictions` | Cache micro | 5 s |
| TfL `/StopPoint/{id}`, `/Line/Mode/*`, `/Line/{id}/StopPoints`, `/Route/Sequence/*` | KV + Cache | 24 h |
| TfL nearby `StopPoint` and `Search` | Cache only | 10 min |
| TfL `/Arrivals` | Cache micro | 10 s |
| MTA GTFS-RT | Cache micro | 10 s |
| WMATA rail GTFS zip | Cache only | 24 h |

KV must stay under 1,000 writes/day. Write only the handful of full static snapshots from the daily cron, never nearby queries and never live responses.

### 7.3 Cache keys

- Include provider prefix, normalized path, and only allowlisted query parameters.
- Sort parameters.
- Drop credential parameters.
- Do not include `Origin`, `Referer`, cookies, or client IP.
- Use a synthetic URL such as `https://cache.likestop-internal/v1/...` for Cache API entries.
- For nearby lookups, use the exact query string. Do not try to quantize coordinates in the prototype; ten users do not generate enough overlapping nearby queries to justify the complexity.

### 7.4 Read path

```text
Cache API match
  fresh  -> return cached, X-Cache: HIT
  stale  -> refresh in ctx.waitUntil, return cached, X-Cache: STALE
  miss   -> KV read
             hit -> populate Cache API, return
             miss -> fetch upstream, write Cache API and KV if static, return
```

Add `Age` and `X-Cache` for debugging. Do not serve live predictions as stale.

### 7.5 Cross-city behavior

Ten testers in different cities means request traffic lands in different Cloudflare data centers. Cache API entries are per data center, so a cached WMATA stop directory in one city does not warm another. KV supplies the shared canonical copy; each new data center reads KV once and then uses its local Cache API.

This is acceptable for the prototype. The first tester in a city may pay a KV read and a cold-cache latency; subsequent requests in that data center are fast. A daily cron into KV is sufficient; do not try to warm every POP.

### 7.6 Micro-cache and coalescing

A 5-10 s Cache API micro-cache for live endpoints reduces upstream calls when testers poll the same stop, but different cities have little overlap. Keep it anyway for TfL's low keyless limit and for page reloads.

Add a per-isolate `Map<key, Promise<Response>>` so concurrent misses for the same URL share one upstream fetch. Do not add Durable Objects for ten users; they add state and failure modes for little benefit.

### 7.7 Invalidation and key rotation

- Bump the `/v1` prefix for contract changes.
- Version KV keys (`v1:topology:...`) when the shape changes.
- Static TTLs cap staleness at 24 h; WMATA's 2025 stop renumbering is the reason not to cache longer without a purge path.
- Rotate provider keys after the prototype. The testers have seen the proxy URL, and the whole point of the exercise is to retire the old public keys.

## 8. Security details

### 8.1 Allowlist

Keep a small provider table in the Worker:

```js
const PROVIDERS = {
  wmata: {
    base: "https://api.wmata.com/",
    secret: "WMATA_API_KEY",
    keyParam: "api_key",
    paths: [
      /^Bus\.svc\/json\/jStops$/,
      /^Bus\.svc\/json\/jRouteDetails$/,
      /^NextBusService\.svc\/json\/jPredictions$/,
      /^gtfs\/rail-gtfs-static\.zip$/,
    ],
    params: ["Lat", "Lon", "Radius", "StopID", "RouteID"],
  },
  mbta: {
    base: "https://api-v3.mbta.com/",
    secret: "MBTA_API_KEY",
    keyParam: "api_key",
    paths: [
      /^stops(\/[^/]+)?$/,
      /^routes(\/[^/]+)?$/,
      /^route_patterns$/,
      /^trips(\/[^/]+)?$/,
      /^predictions$/,
    ],
    params: [
      "filter[latitude]", "filter[longitude]", "filter[radius]",
      "filter[route]", "filter[route_type]", "filter[location_type]",
      "filter[stop]", "filter[direction_id]", "include", "sort",
    ],
  },
  tfl: {
    base: "https://api.tfl.gov.uk/",
    secret: "TFL_APP_KEY",
    keyParam: "app_key",
    paths: [
      /^StopPoint$/,
      /^StopPoint\/[^/]+$/,
      /^StopPoint\/[^/]+\/Arrivals$/,
      /^StopPoint\/Search\/[^/]+$/,
      /^StopPoint\/Mode\/[^/]+$/,
      /^Line\/[^/]+\/StopPoints$/,
      /^Line\/[^/]+\/Route\/Sequence\/[^/]+$/,
      /^Line\/Mode\/[^/]+$/,
    ],
    params: ["lat", "lon", "radius", "modes"],
  },
  mta: {
    base: "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/",
    secret: null,
    keyParam: null,
    paths: [/^nyct%2Fgtfs[^/]*$/, /^lirr%2Fgtfs-lirr$/, /^mnr%2Fgtfs-mnr$/],
    params: [],
  },
};
```

Reject `..`, backslashes, unknown paths, unknown parameters, and unexpected methods. Use `AbortSignal.timeout(12000)` for upstream requests. Strip `Cookie`, `Authorization`, and browser `User-Agent` before calling the provider.

### 8.2 CORS headers

`workers.dev` and GitHub Pages are different origins, so CORS is required.

```text
Access-Control-Allow-Origin: https://tishtosh.github.io
Access-Control-Allow-Methods: GET, OPTIONS
Access-Control-Allow-Headers: Content-Type
Access-Control-Max-Age: 86400
Vary: Origin
```

Allow `http://localhost:8000` explicitly for local development. Do not reflect arbitrary origins. Do not use wildcard CORS with credentials; the design uses no cookies.

### 8.3 Response headers

- `Content-Type: application/json` or `application/x-protobuf` as appropriate.
- `X-Content-Type-Options: nosniff`.
- `Cache-Control` matching the TTL table.
- `Referrer-Policy: no-referrer`.
- Never forward `Set-Cookie`.
- Never expose stack traces, upstream URLs with credentials, or provider request IDs.

## 9. Client changes

Add a small base-URL layer. No auth layer is needed.

`js/core/config.js` (loaded before the city adapters):

```js
(function () {
    "use strict";
    window.Likestop = window.Likestop || {};
    const HOST = "https://api.likestop.workers.dev/v1";
    Likestop.API_BASE = {
        wmata: HOST + "/wmata",
        mbta: HOST + "/mbta",
        tfl: HOST + "/tfl",
        mta: HOST + "/mta",
    };
    Likestop.apiBase = id => Likestop.API_BASE[id];
})();
```

`js/core/http.js` keeps its existing timeout, retry, and memo behavior. No token header is added.

Provider changes:

- `js/cities/dc.js`: `const API = Likestop.apiBase("wmata");` and remove `key`/`keyParam`.
- `js/cities/boston.js`: `const API = Likestop.apiBase("mbta");` and remove `key`/`keyParam`.
- `js/cities/london.js`: `const API = Likestop.apiBase("tfl");` and remove `key`/`keyParam`; the Worker sets the User-Agent.
- `js/cities/nyc.js`: point `BASE` at `Likestop.apiBase("mta") + "/"` and keep `responseType: "arraybuffer"`.
- `likestop.html`: replace `WMATA_API` for the rail GTFS zip with the Worker base; delete the key blobs, decrypt function, key globals, gate markup, and gate handlers. Call `startApp()` directly on load.

The existing `Likestop.http` always appends `?` when the query is empty. Clean that to omit the `?` when there are no parameters.

Update the Node harnesses: provide `Likestop.apiBase` in the vm sandbox, or stub it before loading the adapters. Tests asserting exact URLs need the new Worker prefix.

## 10. Deployment

Repository layout:

```text
server/
  wrangler.toml
  src/index.js
  src/providers.js
  src/cache.js
  src/security.js
```

`server/wrangler.toml`:

```toml
name = "api"
main = "src/index.js"
compatibility_date = "2026-11-01"
workers_dev = true

[vars]
ALLOWED_ORIGINS = "https://tishtosh.github.io,http://localhost:8000"
CACHE_VERSION = "1"

[triggers]
crons = ["17 3 * * *"]
```

Do not add `routes` or a zone. `workers_dev = true` publishes at `api.<account-subdomain>.workers.dev`.

Deploy:

```bash
cd server
wrangler deploy
wrangler secret put WMATA_API_KEY
wrangler secret put MBTA_API_KEY
wrangler secret put TFL_APP_KEY
```

Set the account subdomain once in the Cloudflare dashboard before deploying, or accept the generated one. Changing it later changes every Worker URL in the account, so choose the short name first.

Verify from the command line:

```bash
curl -i "https://api.likestop.workers.dev/v1/wmata/Bus.svc/json/jStops?Lat=38.93468&Lon=-77.04512&Radius=300" \
  -H "Origin: https://tishtosh.github.io"

curl -i "https://api.likestop.workers.dev/v1/not-a-provider/x"
```

Check for `200` on the first, `404` on the second, a working preflight, no key in any response, and `X-Cache: MISS` then `HIT` on a static repeat.

The daily cron writes the static snapshots to KV. With the free write limit, keep it to a few keys per run. If the cron is not wanted, skip KV and rely on Cache API; the prototype still works, with more cold misses per data center.

## 11. Local development and testing

- `wrangler dev` with `server/.dev.vars` for local secrets. `.dev.vars` is git-ignored.
- Point the page at `http://localhost:8787/v1` through a temporary edit or a local override.
- Test the TfL User-Agent and the MTA `%2F` feed name in `wrangler dev`; both are easy to break in a proxy.
- Run the existing vm suites after the client base changes. The browser is still not required for those tests.
- Do not keep a direct-provider fallback in the prototype build. It would reintroduce the key into the page.

## 12. Observability

- Use the Workers Analytics dashboard for request counts, errors, and CPU.
- Use `wrangler tail` during the feedback round for live logs.
- Log provider, path, status, cache result, and latency. Never log inbound URLs or headers.
- Watch for provider `429`s and the daily request count. Ten testers should stay far below the free limit; a spike means a runaway tab or a scraped URL. At 60,000 requests/day, start reducing load before the 100,000 ceiling.
- After the prototype, rotate `WMATA_API_KEY`, `MBTA_API_KEY`, and `TFL_APP_KEY`, and delete or disable the Worker.

## 13. Migration plan

1. Create the `workers.dev` account subdomain and deploy the Worker with secrets.
2. Verify every provider path with `curl`, including an unknown path, a disallowed method, and a preflight.
3. Add `js/core/config.js`, switch the four adapters, remove the key blobs and decrypt gate, and start the app directly in the same change.
4. Update `README.md`: replace the "keys are public" guidance with "keys are server-side in the Worker" and document the prototype URL.
5. Update the Node harnesses and run the full vm suite.
6. Deploy to GitHub Pages. Test cold load, a warm reload, a `?busstop=` deep link, Nearby, and a city switch from at least two cities.
7. Run the feedback round. Watch analytics and logs; tune TTLs and request cadence only if the free-plan threshold is approached.

Rollback: revert the page to the previous deploy and disable the Worker. Do not keep a direct-key fallback in the new page. If the Worker is down, the page should show its existing failure rows rather than silently expose a key.

## 14. Acceptance checks

1. The shipped HTML and JS contain no provider keys, no key blobs, and no client-side key decryption.
2. A public request returns provider JSON; the provider key never appears in responses or logs. There is no password prompt and no `/v1/session` endpoint.
3. `/v1/not-a-provider/x`, `/v1/wmata/../../etc/passwd`, and `POST` are rejected.
4. A client-supplied `api_key=attacker` is ignored; the Worker uses its secret.
5. A static topology request returns `X-Cache: MISS` then `HIT` in the same data center; a stale entry can return `STALE` while it refreshes.
6. Live predictions are not served stale beyond the micro-cache TTL.
7. A preflight from `https://tishtosh.github.io` succeeds; another origin is not reflected.
8. MTA protobuf feeds survive byte-for-byte and `nyct%2Fgtfs` is not mangled.
9. The page loads, switches cities, opens Nearby, follows a `?busstop=` deep link, and refreshes on the 30 s default with only Worker URLs in the network tab.
10. Request counts stay under the free daily limit for the test round.

## 15. Post-prototype upgrade path

Keep the Worker API shape; upgrade the platform around it.

- Custom domain on Cloudflare: enables zone Cache Rules, Tiered Cache, and zone Rate Limiting.
- Cloudflare Access: real login for a known tester list if the app ever needs to be private.
- Paid Workers: remove the 10 ms CPU and daily request ceiling if usage grows.
- Durable Objects: global request coalescing and a shared upstream token bucket.
- R2: host large GTFS bundles if the page starts consuming them.
- Cache Rules: cache Worker responses at the zone edge for hot static paths.

None of these are required for ten testers.

## 16. Open questions

- Which short `workers.dev` subdomain is available and acceptable to share in feedback messages?
- What request-count threshold should trigger pausing the Worker or raising the page refresh interval?
- Keep the 5-10 s live micro-cache, or bypass live endpoints entirely to keep arrivals as fresh as possible?
- Is a TfL app key in use for the prototype, or is keyless volume sufficient?
- When will the prototype be retired, and who rotates the provider keys and deletes the Worker?
