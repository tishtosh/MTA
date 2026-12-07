import vm from "node:vm";

const PAGES = (process.env.LIKESTOP_PAGES || "https://likestop-prototype.pages.dev").replace(/\/+$/, "");
const API = (process.env.LIKESTOP_API || "https://api.likestop.workers.dev/v1").replace(/\/+$/, "");
const CUSTOM = (process.env.LIKESTOP_CUSTOM || "https://likeabus.app").replace(/\/+$/, "");
const ORIGIN = process.env.LIKESTOP_ORIGIN || PAGES;

let pass = 0, fail = 0, skip = 0;

function need(condition, message) {
    if (!condition) throw new Error(message);
}

function skipped(message) {
    const error = new Error(message);
    error.skip = true;
    throw error;
}

async function scenario(id, title, fn) {
    try {
        await fn();
        pass++;
        console.log(`PASS ${id}  ${title}`);
    } catch (error) {
        if (error && error.skip) {
            skip++;
            console.log(`SKIP ${id}  ${title} — ${error.message}`);
        } else {
            fail++;
            console.log(`FAIL ${id}  ${title} — ${error.message}`);
        }
    }
}

function stockholmStamp(ms) {
    const parts = {};
    const format = new Intl.DateTimeFormat("en-US", {
        timeZone: "Europe/Stockholm", hour12: false,
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    for (const part of format.formatToParts(new Date(ms))) {
        if (part.type !== "literal") parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

function pageUrl(path) {
    return path.startsWith("http") ? path : PAGES + (path.startsWith("/") ? path : "/" + path);
}

function workerUrl(path, params) {
    const url = new URL(API + (path.startsWith("/") ? path : "/" + path));
    for (const [key, value] of Object.entries(params || {}))
        url.searchParams.set(key, String(value));
    return url.toString();
}

async function fetchResponse(url, options = {}) {
    return fetch(url, {
        redirect: options.redirect || "follow",
        signal: AbortSignal.timeout(options.timeoutMs || 20000),
        ...options,
        headers: { ...(options.headers || {}) },
    });
}

async function json(url, options = {}) {
    const response = await fetchResponse(url, options);
    const body = await response.json().catch(() => null);
    return { response, body };
}

async function workerJson(path, params, options = {}) {
    return json(workerUrl(path, params), {
        ...options,
        headers: { Origin: ORIGIN, ...(options.headers || {}) },
    });
}

async function retryWorkerJson(path, params, attempts = 4) {
    let result;
    for (let attempt = 0; attempt < attempts; attempt++) {
        result = await workerJson(path, params);
        if (result.response.status !== 429) return result;
        await new Promise(resolve => setTimeout(resolve, 2000));
    }
    return result;
}

async function pageText(path) {
    const response = await fetchResponse(pageUrl(path));
    need(response.ok, `${path} returned HTTP ${response.status}`);
    return response.text();
}

function windowFromScript(code) {
    const context = { console, TextDecoder, Uint8Array, ArrayBuffer };
    context.window = context;
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(code, context);
    return context.window;
}

async function staticWindow(path) {
    return windowFromScript(await pageText(path));
}

function validStop(container, id) {
    return !!(container && container[String(id)]);
}

await scenario("G001", "Pages root serves the Likestop shell", async () => {
    const response = await fetchResponse(PAGES + "/");
    need(response.ok, `HTTP ${response.status}`);
    const html = await response.text();
    need(/<title>Likestop<\/title>/.test(html), "Likestop title missing");
    need(html.includes("js/core/config.js"), "config.js script tag missing");
});

await scenario("G002", "Extensionless /likestop route resolves", async () => {
    const response = await fetchResponse(PAGES + "/likestop");
    need(response.ok, `HTTP ${response.status}`);
    const html = await response.text();
    need(/<title>Likestop<\/title>/.test(html), "Likestop title missing");
});

await scenario("G003", "Worker WMATA proxy responds", async () => {
    const { response, body } = await workerJson("/wmata/Bus.svc/json/jStops", {
        Lat: "38.93468", Lon: "-77.04512", Radius: "300",
    });
    need(response.ok, `HTTP ${response.status}`);
    need(body && Array.isArray(body.Stops) && body.Stops.length > 0, "no Stops returned");
});

await scenario("G004", "Worker preflight allows the Pages origin and identity header", async () => {
    const response = await fetchResponse(workerUrl("/wmata/Bus.svc/json/jStops"), {
        method: "OPTIONS",
        headers: {
            Origin: ORIGIN,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "x-likestop-id",
        },
    });
    need(response.status === 204, `HTTP ${response.status}`);
    need(response.headers.get("access-control-allow-origin") === ORIGIN, "missing allow-origin");
    need(/x-likestop-id/i.test(response.headers.get("access-control-allow-headers") || ""),
        "identity header not allowed");
});

await scenario("G005", "Worker rejects a disallowed origin", async () => {
    const response = await fetchResponse(workerUrl("/wmata/Bus.svc/json/jStops"), {
        headers: { Origin: "https://not-likestop.example" },
    });
    need(response.status === 403, `HTTP ${response.status}`);
});

await scenario("G006", "Worker rejects an unknown path", async () => {
    const { response, body } = await workerJson("/wmata/not-a-real-path");
    need(response.status === 404, `HTTP ${response.status}`);
    need(body && body.error === "unknown_path", "unexpected error body");
});

await scenario("G007", "Worker rejects non-GET methods", async () => {
    const response = await fetchResponse(workerUrl("/wmata/Bus.svc/json/jStops"), {
        method: "POST",
        headers: { Origin: ORIGIN },
    });
    need(response.status === 405, `HTTP ${response.status}`);
});

await scenario("G008", "Static topology is served from cache", async () => {
    const url = workerUrl("/wmata/Bus.svc/json/jStops", {
        Lat: "38.93468", Lon: "-77.04512", Radius: "300",
    });
    const first = await fetchResponse(url, { headers: { Origin: ORIGIN } });
    need(first.ok, `first HTTP ${first.status}`);
    const second = await fetchResponse(url, { headers: { Origin: ORIGIN } });
    need(second.ok, `second HTTP ${second.status}`);
    const cache = second.headers.get("x-cache");
    need(cache && cache !== "MISS", `second X-Cache was ${cache || "missing"}`);
});

await scenario("G009", "Deployed page has no provider keys or password gate", async () => {
    const html = await pageText("/");
    need(!/KEY_BLOB|MBTA_KEY_BLOB|TFL_KEY_BLOB/.test(html), "key blob present");
    need(!/unlockAccess|Enter password|gateForm/.test(html), "password gate present");
});

await scenario("G010", "Custom domain serves the app", async () => {
    let response;
    try {
        response = await fetchResponse(CUSTOM + "/", { timeoutMs: 10000 });
    } catch (error) {
        skipped("custom domain DNS/TLS not ready");
    }
    need(response.ok, `HTTP ${response.status}`);
    const html = await response.text();
    need(/<title>Likestop<\/title>/.test(html), "Likestop title missing");
});

await scenario("A001", "Tracking endpoint accepts anonymous events", async () => {
    const response = await fetchResponse(workerUrl("/track", {
        event: "deployment_test",
        id: "deployment-test-id",
        city: "stockholm",
        mode: "metro",
        distance_ft: "2500",
        distance_bucket: "thousands_ft",
    }), { headers: { Origin: ORIGIN } });
    need(response.status === 204, `HTTP ${response.status}`);
    need(response.headers.get("access-control-allow-origin") === ORIGIN, "missing CORS origin");
});

await scenario("A002", "Page sets an anonymous ID and sends page/nearest-stop events", async () => {
    const html = await pageText("/");
    const config = await pageText("/js/core/config.js");
    need(config.includes("likestop_id"), "anonymous cookie name missing");
    need(html.includes("trackEvent"), "trackEvent missing");
    need(html.includes("nearest_stop"), "nearest_stop event missing");
    need(html.includes("page_view"), "page_view event missing");
});

await scenario("A003", "API requests carry the anonymous ID header", async () => {
    const response = await fetchResponse(workerUrl("/wmata/Bus.svc/json/jStops", {
        Lat: "38.93468", Lon: "-77.04512", Radius: "300",
    }), {
        headers: { Origin: ORIGIN, "X-Likestop-Id": "deployment-test-id" },
    });
    need(response.ok, `HTTP ${response.status}`);
});

await scenario("A004", "Analytics Engine SQL API is queryable", async () => {
    const token = process.env.CF_ANALYTICS_TOKEN;
    const account = process.env.CF_ACCOUNT_ID;
    if (!token || !account) skipped("set CF_ANALYTICS_TOKEN and CF_ACCOUNT_ID to run");
    const response = await fetchResponse(
        `https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: "SELECT 1" });
    need(response.ok, `HTTP ${response.status}`);
});

await scenario("LDC001", "DC nearby stops endpoint returns stops", async () => {
    const { response, body } = await workerJson("/wmata/Bus.svc/json/jStops", {
        Lat: "38.93468", Lon: "-77.04512", Radius: "300",
    });
    need(response.ok, `HTTP ${response.status}`);
    need(body.Stops.length > 0, "empty stop list");
    need(body.Stops[0].StopID && body.Stops[0].Name, "stop shape invalid");
});

await scenario("LDC002", "DC route details expose ordered stops and a start/end", async () => {
    const { response, body } = await workerJson("/wmata/Bus.svc/json/jRouteDetails", { RouteID: "D72" });
    need(response.ok, `HTTP ${response.status}`);
    const direction = [body.Direction0, body.Direction1].find(d => d && d.Stops && d.Stops.length > 1);
    need(direction, "no ordered direction");
    need(direction.Shape && direction.Shape.length > 1, "shape missing");
    need(direction.Stops[0].StopID !== direction.Stops[direction.Stops.length - 1].StopID,
        "route starts and ends at the same stop");
});

await scenario("LDC003", "DC predictions endpoint returns live rows", async () => {
    const { response, body } = await workerJson("/wmata/NextBusService.svc/json/jPredictions", {
        StopID: "1002135",
    });
    need(response.ok, `HTTP ${response.status}`);
    need(Array.isArray(body.Predictions) && body.Predictions.length > 0, "no predictions");
});

await scenario("LBO001", "Boston nearby stops endpoint returns stops", async () => {
    const { response, body } = await workerJson("/mbta/stops", {
        "filter[latitude]": "42.366", "filter[longitude]": "-71.019",
        "filter[radius]": "0.01", "filter[route_type]": "3", "filter[location_type]": "0",
    });
    need(response.ok, `HTTP ${response.status}`);
    need(body.data.length > 0, "empty stop list");
    need(body.data[0].attributes.latitude != null, "stop coordinates missing");
});

await scenario("LBO002", "Boston route directory contains SL1", async () => {
    const { response, body } = await workerJson("/mbta/routes", { "filter[type]": "3", "page[limit]": "100" });
    need(response.ok, `HTTP ${response.status}`);
    need(body.data.some(r => r.attributes.short_name === "SL1"), "SL1 missing");
});

await scenario("LBO003", "Boston predictions endpoint returns live rows", async () => {
    const { response, body } = await workerJson("/mbta/predictions", {
        "filter[stop]": "17091", "filter[route_type]": "3", "include": "route,trip,stop",
    });
    need(response.ok, `HTTP ${response.status}`);
    need(body.data.length > 0, "no predictions");
});

await scenario("LBO004", "Boston route pattern resolves ordered trip stops", async () => {
    const { response, body } = await workerJson("/mbta/route_patterns", { "filter[route]": "741" });
    need(response.ok, `HTTP ${response.status}`);
    const pattern = body.data.find(p => p.relationships && p.relationships.representative_trip);
    need(pattern, "no representative pattern");
    const tripId = pattern.relationships.representative_trip.data.id;
    const trip = await workerJson(`/mbta/trips/${encodeURIComponent(tripId)}`, { include: "stops" });
    need(trip.response.ok, `trip HTTP ${trip.response.status}`);
    const stops = trip.body.included || [];
    need(stops.length > 1, "ordered trip stops missing");
});

await scenario("LLO001", "London stop metadata endpoint responds", async () => {
    const { response, body } = await workerJson("/tfl/StopPoint/940GZZLUOXC");
    need(response.ok, `HTTP ${response.status}`);
    need(body.naptanId === "940GZZLUOXC", "wrong stop");
    need(Array.isArray(body.lines) && body.lines.length > 0, "lines missing");
});

await scenario("LLO002", "London arrivals endpoint returns live rows", async () => {
    const { response, body } = await workerJson("/tfl/StopPoint/940GZZLUOXC/Arrivals");
    need(response.ok, `HTTP ${response.status}`);
    need(Array.isArray(body) && body.length > 0, "no arrivals");
    need(body[0].destinationName, "destination missing");
});

await scenario("LLO003", "London line sequence exposes ordered stops and endpoints", async () => {
    const { response, body } = await workerJson("/tfl/Line/victoria/Route/Sequence/all");
    need(response.ok, `HTTP ${response.status}`);
    const sequence = (body.stopPointSequences || []).find(s => s.stopPoint && s.stopPoint.length > 1);
    need(sequence, "no ordered sequence");
    need(sequence.stopPoint[0].id !== sequence.stopPoint[sequence.stopPoint.length - 1].id,
        "sequence starts and ends at the same stop");
});

await scenario("LLO004", "London nearby StopPoint endpoint responds", async () => {
    const { response, body } = await workerJson("/tfl/StopPoint", {
        lat: "51.515", lon: "-0.141", radius: "500",
        stopTypes: "NaptanPublicBusCoachTram,NaptanMetroStation,NaptanRailStation",
    });
    need(response.ok, `HTTP ${response.status}`);
    const stops = body.stopPoints || body.matches || [];
    need(stops.length > 0, "no nearby stops");
});

await scenario("LNYC001", "NYC GTFS-Realtime feed decodes", async () => {
    const gtfsCode = await pageText("/js/core/gtfsrt.js");
    const context = { console, TextDecoder, Uint8Array, ArrayBuffer };
    context.window = context;
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(gtfsCode, context);
    const response = await fetchResponse(workerUrl("/mta/nyct%2Fgtfs"));
    need(response.ok, `HTTP ${response.status}`);
    const feed = context.window.Likestop.gtfsrt.parse(new Uint8Array(await response.arrayBuffer()));
    need(feed.trips.length > 0, "no trip updates");
    need(feed.trips[0].routeId || feed.trips[0].tripId, "trip identifiers missing");
});

await scenario("LNYC002", "NYC static station and route data loads", async () => {
    const window = await staticWindow("/js/cities/nyc-data.js");
    const data = window.LIKESTOP_NYC_DATA;
    need(data && Object.keys(data.stations).length > 100, "station list too small");
    need(data.routes["1"], "route 1 missing");
    need(data.stations["127"], "Times Sq-42 St missing");
});

await scenario("LNYC003", "NYC patterns expose valid start/end stations", async () => {
    const window = await staticWindow("/js/cities/nyc-data.js");
    const data = window.LIKESTOP_NYC_DATA;
    const patterns = data.patterns["1"] || [];
    need(patterns.length > 0, "route 1 patterns missing");
    const pattern = patterns.find(p => p.length > 2);
    need(pattern, "no ordered pattern");
    need(validStop(data.stations, pattern[0]) && validStop(data.stations, pattern[pattern.length - 1]),
        "pattern endpoint station missing");
});

await scenario("LNYC004", "NYC feed header timestamp is fresh", async () => {
    const gtfsCode = await pageText("/js/core/gtfsrt.js");
    const context = { console, TextDecoder, Uint8Array, ArrayBuffer };
    context.window = context;
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(gtfsCode, context);
    const response = await fetchResponse(workerUrl("/mta/nyct%2Fgtfs"));
    const feed = context.window.Likestop.gtfsrt.parse(new Uint8Array(await response.arrayBuffer()));
    need(feed.timestamp > 0, "header timestamp missing");
    need(Date.now() - feed.timestamp < 20 * 60000, "feed timestamp older than 20 minutes");
});

await scenario("LSTO001", "Stockholm T-Centralen departures respond", async () => {
    const { response, body } = await retryWorkerJson("/sl/sites/9002/departures");
    need(response.ok, `HTTP ${response.status}`);
    need(Array.isArray(body.departures) && body.departures.length > 0, "no departures");
    need(body.departures.some(d => d.line && d.line.transport_mode === "METRO"), "no metro departures");
});

await scenario("LSTO002", "Stockholm Slussen departures respond", async () => {
    const { response, body } = await retryWorkerJson("/sl/sites/9192/departures");
    need(response.ok, `HTTP ${response.status}`);
    need(Array.isArray(body.departures) && body.departures.length > 0, "no departures");
});

await scenario("LSTO003", "Arlanda Express exposes both directions", async () => {
    const { response, body } = await retryWorkerJson("/arlanda/plan-your-journey");
    need(response.ok, `HTTP ${response.status}`);
    need(Array.isArray(body.stockholmToArlanda) && body.stockholmToArlanda.length > 0,
        "Stockholm→Arlanda missing");
    need(Array.isArray(body.arlandaToStockholm) && body.arlandaToStockholm.length > 0,
        "Arlanda→Stockholm missing");
    need(body.stockholmToArlanda[0].departure && body.stockholmToArlanda[0].arrival,
        "departure/arrival missing");
    const now = Date.now();
    const freshAfter = stockholmStamp(now - 60000);
    const freshBefore = stockholmStamp(now + 24 * 60 * 60 * 1000);
    const fresh = row => row.departure >= freshAfter && row.departure <= freshBefore;
    need(body.stockholmToArlanda.some(fresh), "Stockholm→Arlanda timetable is stale");
    need(body.arlandaToStockholm.some(fresh), "Arlanda→Stockholm timetable is stale");
});

await scenario("SIRI001", "Siri endpoint returns nearby bus and train departures", async () => {
    const { response, body } = await retryWorkerJson("/siri/departures", {
        lat: 59.3300, lon: 18.0580, format: "json",
    });
    need(response.ok, `HTTP ${response.status}`);
    need(body && Array.isArray(body.buses) && body.buses.length > 0, "no nearby buses");
    need(body.buses[0].route && body.buses[0].destination, "bus route/destination missing");
    need(Number.isFinite(body.buses[0].minutes), "bus ETA missing");
    need(Number.isFinite(body.buses[0].distanceMeters), "stop distance missing");
    need(body.buses.length <= 2, "more than two departures returned");
    need(body.radius === 160934, "default radius is not 100 miles");
    need(body.buses.every(bus => bus.mode === "bus" || bus.mode === "train"),
        "departure mode missing");
});

await scenario("SIRI002", "Siri endpoint accepts POST location JSON", async () => {
    const { response, body } = await json(workerUrl("/siri/buses"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({ lat: 59.3300, lon: 18.0580, format: "json" }),
    });
    need(response.ok, `HTTP ${response.status}`);
    need(body && Array.isArray(body.buses) && body.buses.length > 0, "no nearby buses");
    need(body.buses.every(bus => bus.mode === "bus" || bus.mode === "train"),
        "departure mode missing");
});

await scenario("SIRI003", "Siri endpoint picks the nearest city", async () => {
    const { response, body } = await retryWorkerJson("/siri/buses", {
        lat: 38.93468, lon: -77.04512, format: "json",
    });
    need(response.ok, `HTTP ${response.status}`);
    need(body && body.city && body.city.id === "washington-dc", "did not select Washington DC");
    need(Array.isArray(body.buses) && body.buses.length > 0, "no Washington DC buses");
});

await scenario("LSTO004", "Stockholm static patterns expose valid start/end stops", async () => {
    const window = await staticWindow("/js/cities/stockholm-data.js");
    const data = window.LIKESTOP_STOCKHOLM_DATA;
    const patterns = data.patterns["9011001001000000"] || [];
    need(patterns.length > 0, "metro 10 patterns missing");
    const pattern = patterns.find(p => p[2].length > 2);
    need(pattern, "no ordered pattern");
    const ids = pattern[2];
    need(validStop(data.stations, ids[0]) && validStop(data.stations, ids[ids.length - 1]),
        "pattern endpoint station missing");
    need(ids[0] !== ids[ids.length - 1], "pattern starts and ends at the same station");
});

await scenario("LSTO005", "Stockholm stop-to-site mapping supports expansion", async () => {
    const data = windowFromScript(await pageText("/js/cities/stockholm-data.js")).LIKESTOP_STOCKHOLM_DATA;
    const sites = windowFromScript(await pageText("/js/cities/stockholm-sites.js")).LIKESTOP_STOCKHOLM_SITES;
    need(Object.keys(data.stops).length > 5000, "bus stops missing");
    need(Object.keys(sites.stopSite).length > 10000, "site mapping too small");
    need(sites.stopSite["9022001010291000"] != null, "T-Centralen bus site missing");
});

await scenario("LSTO006", "Stockholms central commuter route expansion is ready", async () => {
    const data = windowFromScript(await pageText("/js/cities/stockholm-data.js")).LIKESTOP_STOCKHOLM_DATA;
    const { response, body } = await retryWorkerJson("/sl/sites/9001/departures");
    need(response.ok, `HTTP ${response.status}`);
    const train = body.departures.find(d => d.line && d.line.transport_mode === "TRAIN");
    need(train, "no commuter departure at site 9001");
    const route = Object.entries(data.routes).find(([, r]) => r[0] === train.line.designation && r[2] === "commuter");
    need(route, "static commuter route missing");
    const pattern = (data.patterns[route[0]] || []).find(p => p[2].includes("9021001005011000"));
    need(pattern, "no pattern containing Stockholms central");
    const at = pattern[2].indexOf("9021001005011000");
    need(at >= 0 && at < pattern[2].length - 1, "station is the terminal in the selected pattern");
});

await scenario("D001", "All deployed script tags load", async () => {
    const html = await pageText("/");
    const sources = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => m[1])
        .filter(src => !/^https?:/i.test(src));
    need(sources.length > 0, "no local scripts found");
    for (const src of sources) {
        const response = await fetchResponse(pageUrl(src));
        need(response.ok, `${src} returned HTTP ${response.status}`);
    }
});

await scenario("D002", "Stockholm patterns reference existing stops/stations", async () => {
    const data = windowFromScript(await pageText("/js/cities/stockholm-data.js")).LIKESTOP_STOCKHOLM_DATA;
    for (const [route, patterns] of Object.entries(data.patterns)) {
        for (const pattern of patterns) {
            for (const id of pattern[2]) {
                need(validStop(data.stations, id) || validStop(data.stops, id),
                    `${route} references missing stop ${id}`);
            }
        }
    }
});

await scenario("D003", "NYC patterns reference existing stations", async () => {
    const data = windowFromScript(await pageText("/js/cities/nyc-data.js")).LIKESTOP_NYC_DATA;
    for (const [route, patterns] of Object.entries(data.patterns)) {
        for (const pattern of patterns) {
            for (const id of pattern) {
                need(validStop(data.stations, id), `${route} references missing station ${id}`);
            }
        }
    }
});

await scenario("D004", "Stockholm route endpoints have names", async () => {
    const data = windowFromScript(await pageText("/js/cities/stockholm-data.js")).LIKESTOP_STOCKHOLM_DATA;
    for (const route of ["9011001001000000", "9011001004000000", "9011001000100000"]) {
        const patterns = data.patterns[route] || [];
        need(patterns.length > 0, `${route} has no patterns`);
        const pattern = patterns[0];
        const first = data.stations[pattern[2][0]] || data.stops[pattern[2][0]];
        const last = data.stations[pattern[2][pattern[2].length - 1]] ||
            data.stops[pattern[2][pattern[2].length - 1]];
        need(first && first[0], `${route} start name missing`);
        need(last && last[0], `${route} end name missing`);
    }
});

await scenario("D005", "Stockholm site mapping covers the key stops", async () => {
    const sites = windowFromScript(await pageText("/js/cities/stockholm-sites.js")).LIKESTOP_STOCKHOLM_SITES;
    const map = sites.stopSite;
    need(map["9022001010291000"] != null, "T-Centralen bus stop missing");
    need(map["9022001001051000"] != null, "T-Centralen metro stop missing");
    need(map["9022001005001000"] != null, "Arlanda central stop missing");
});

console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`);
process.exit(fail ? 1 : 0);
