const SAFE_RESPONSE_HEADERS = ["content-type", "content-language", "etag", "last-modified"];
const CREDENTIAL_PARAMS = new Set(["api_key", "app_key", "key", "token", "access_token"]);

const PROVIDERS = {
    wmata: {
        base: "https://api.wmata.com/",
        secret: "WMATA_API_KEY",
        keyParam: "api_key",
        paths: [
            /^\/Bus\.svc\/json\/jStops$/,
            /^\/Bus\.svc\/json\/jRouteDetails$/,
            /^\/Bus\.svc\/json\/jBusPositions$/,
            /^\/NextBusService\.svc\/json\/jPredictions$/,
            /^\/Rail\.svc\/json\/jStations$/,
            /^\/StationPrediction\.svc\/json\/GetPrediction\/[^/]+$/,
            /^\/gtfs\/rail-gtfs-static\.zip$/,
        ],
        params: ["Lat", "Lon", "Radius", "StopID", "RouteID"],
    },
    mbta: {
        base: "https://api-v3.mbta.com/",
        secret: "MBTA_API_KEY",
        keyParam: "api_key",
        paths: [
            /^\/stops(\/[^/]+)?$/,
            /^\/routes(\/[^/]+)?$/,
            /^\/route_patterns$/,
            /^\/trips(\/[^/]+)?$/,
            /^\/predictions$/,
        ],
        params: [
            "filter[latitude]", "filter[longitude]", "filter[radius]",
            "filter[route]", "filter[route_type]", "filter[location_type]",
            "filter[stop]", "filter[direction_id]", "filter[type]", "filter[id]",
            "include", "sort", "page[limit]", "page[offset]",
        ],
    },
    tfl: {
        base: "https://api.tfl.gov.uk/",
        secret: "TFL_APP_KEY",
        keyParam: "app_key",
        optionalKey: true,
        headers: { "User-Agent": "likestop/1.0" },
        paths: [
            /^\/StopPoint$/,
            /^\/StopPoint\/[^/]+$/,
            /^\/StopPoint\/[^/]+\/Arrivals$/,
            /^\/StopPoint\/Search\/[^/]+$/,
            /^\/StopPoint\/Mode\/[^/]+$/,
            /^\/Line\/[^/]+\/StopPoints$/,
            /^\/Line\/[^/]+\/Route\/Sequence\/[^/]+$/,
            /^\/Line\/Mode\/[^/]+$/,
        ],
        params: ["lat", "lon", "radius", "modes", "stopTypes"],
    },
    sl: {
        base: "https://transport.integration.sl.se/v1/",
        secret: null,
        keyParam: null,
        paths: [
            /^\/sites$/,
            /^\/sites\/[^/]+\/departures$/,
            /^\/lines$/,
            /^\/stop-points$/,
        ],
        params: ["transport_authority_id", "expand"],
    },
    arlanda: {
        base: "https://www.arlandaexpress.com/",
        secret: null,
        keyParam: null,
        paths: [/^\/plan-your-journey$/],
        params: [],
    },
    mta: {
        base: "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/",
        secret: null,
        keyParam: null,
        paths: [
            /^\/nyct%2Fgtfs[^/]*$/,
            /^\/lirr%2Fgtfs-lirr$/,
            /^\/mnr%2Fgtfs-mnr$/,
        ],
        params: [],
    },
};

function isLive(providerId, path) {
    if (providerId === "wmata") {
        return /\/jPredictions$|\/jBusPositions$|\/GetPrediction\/[^/]+$/.test(path);
    }
    if (providerId === "mbta") return /\/predictions$/.test(path);
    if (providerId === "tfl") return /\/Arrivals$/.test(path);
    if (providerId === "sl") return /\/departures$/.test(path);
    if (providerId === "arlanda") return true;
    if (providerId === "mta") return true;
    return false;
}

function ttlFor(providerId, path, live) {
    if (live) {
        if (providerId === "arlanda") return 20;
        return providerId === "mta" || providerId === "tfl" || providerId === "sl" ? 10 : 5;
    }
    if (path.endsWith(".zip")) return 86400;
    if (providerId === "wmata" && /jRouteDetails/.test(path)) return 43200;
    if (providerId === "mbta" && /^\/trips/.test(path)) return 43200;
    return 86400;
}

function allowedOrigins(env) {
    return String(env.ALLOWED_ORIGINS || "")
        .split(",")
        .map(value => value.trim())
        .filter(Boolean);
}

function corsHeaders(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = allowedOrigins(env);
    const headers = {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Likestop-Id",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin",
    };
    if (origin && allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
    return headers;
}

function originAllowed(request, env) {
    const origin = request.headers.get("Origin") || "";
    return !origin || allowedOrigins(env).includes(origin);
}

function jsonError(status, code, provider, cors) {
    return new Response(JSON.stringify({
        error: code,
        status,
        provider: provider || null,
    }), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            ...cors,
        },
    });
}

function selectedParams(provider, searchParams) {
    const out = [];
    for (const [key, value] of searchParams) {
        if (!provider.params.includes(key)) continue;
        if (CREDENTIAL_PARAMS.has(key.toLowerCase())) continue;
        out.push([key, value]);
    }
    out.sort(([a, av], [b, bv]) => {
        if (a !== b) return a < b ? -1 : 1;
        if (av === bv) return 0;
        return av < bv ? -1 : 1;
    });
    return out;
}

function queryString(params) {
    return new URLSearchParams(params).toString();
}

function storedHeaders(source, ttl) {
    const headers = new Headers();
    for (const name of SAFE_RESPONSE_HEADERS) {
        const value = source.headers.get(name);
        if (value) headers.set(name, value);
    }
    headers.set("x-likestop-stored", String(Date.now()));
    headers.set("x-likestop-ttl", String(ttl));
    return headers;
}

function cacheControl(live, ttl, stale) {
    if (live) return "no-store";
    return `public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${stale}`;
}

function cachedResponse(cached, status, cors, live, ttl, stale) {
    const headers = new Headers();
    for (const name of SAFE_RESPONSE_HEADERS) {
        const value = cached.headers.get(name);
        if (value) headers.set(name, value);
    }
    for (const [key, value] of Object.entries(cors)) headers.set(key, value);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Cache", status);
    headers.set("Cache-Control", cacheControl(live, ttl, stale));
    const storedAt = Number(cached.headers.get("x-likestop-stored") || 0);
    if (storedAt) headers.set("Age", String(Math.max(0, Math.floor((Date.now() - storedAt) / 1000))));
    return new Response(cached.body, { status: cached.status, headers });
}

function upstreamUrl(provider, path, params, env) {
    const url = new URL(provider.base.replace(/\/+$/, "") + path);
    for (const [key, value] of params) url.searchParams.append(key, value);
    if (provider.secret && provider.keyParam && env[provider.secret]) {
        url.searchParams.set(provider.keyParam, env[provider.secret]);
    }
    return url;
}

async function fetchUpstream(provider, path, params, env) {
    return fetch(upstreamUrl(provider, path, params, env), {
        method: "GET",
        headers: {
            Accept: "*/*",
            ...(provider.headers || {}),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(12000),
    });
}

async function persist(cache, cacheKey, response, ttl, kvKey, env) {
    await cache.put(cacheKey, new Response(response.clone().body, {
        status: response.status,
        headers: storedHeaders(response, ttl),
    }));
    if (kvKey && env.TOPOLOGY) {
        const text = await response.clone().text();
        await env.TOPOLOGY.put(kvKey, text, { expirationTtl: ttl });
    }
}

async function responseFor(providerId, provider, path, params, request, env, ctx, cors) {
    const cache = caches.default;
    const live = isLive(providerId, path);
    const ttl = ttlFor(providerId, path, live);
    const stale = live ? 0 : 86400;
    const qs = queryString(params);
    const suffix = qs ? `?${qs}` : "";
    const cacheUrl = `https://cache.likestop-internal/v1/${providerId}${path}${suffix}`;
    const cacheKey = new Request(cacheUrl, { method: "GET" });
    const kvKey = !live && !path.endsWith(".zip")
        ? `v1:topology:${providerId}${path}${suffix}`
        : null;

    const cached = await cache.match(cacheKey);
    if (cached) {
        const storedAt = Number(cached.headers.get("x-likestop-stored") || 0);
        const cachedTtl = Number(cached.headers.get("x-likestop-ttl") || 0);
        const age = storedAt ? (Date.now() - storedAt) / 1000 : Infinity;
        if (storedAt && age <= cachedTtl) {
            return cachedResponse(cached, "HIT", cors, live, cachedTtl, stale);
        }
        if (!live && storedAt && age <= cachedTtl + stale) {
            ctx.waitUntil((async () => {
                const refreshed = await fetchUpstream(provider, path, params, env);
                if (!refreshed.ok) return;
                const refreshedTtl = ttlFor(providerId, path, false);
                await persist(cache, cacheKey, refreshed, refreshedTtl, kvKey, env);
            })().catch(() => {}));
            return cachedResponse(cached, "STALE", cors, live, cachedTtl || ttl, stale);
        }
    }

    if (kvKey && env.TOPOLOGY) {
        try {
            const text = await env.TOPOLOGY.get(kvKey);
            if (text) {
                const headers = new Headers(cors);
                headers.set("Content-Type", "application/json; charset=utf-8");
                headers.set("Cache-Control", cacheControl(false, ttl, stale));
                headers.set("X-Cache", "KV");
                headers.set("X-Content-Type-Options", "nosniff");
                headers.set("Referrer-Policy", "no-referrer");
                ctx.waitUntil(cache.put(cacheKey, new Response(text, {
                    headers: {
                        "Content-Type": "application/json; charset=utf-8",
                        "x-likestop-stored": String(Date.now()),
                        "x-likestop-ttl": String(ttl),
                    },
                })).catch(() => {}));
                return new Response(text, { status: 200, headers });
            }
        } catch (error) {
            /* fall through to upstream */
        }
    }

    const response = await fetchUpstream(provider, path, params, env);
    if (response.status >= 300 && response.status < 400) {
        return jsonError(502, "upstream_redirect", providerId, cors);
    }
    if (!response.ok) {
        const status = response.status === 429 ? 429 : 502;
        return jsonError(status, response.status === 429 ? "rate_limited" : "upstream_error", providerId, cors);
    }

    const headers = new Headers();
    for (const name of SAFE_RESPONSE_HEADERS) {
        const value = response.headers.get(name);
        if (value) headers.set(name, value);
    }
    for (const [key, value] of Object.entries(cors)) headers.set(key, value);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("X-Cache", "MISS");
    headers.set("Cache-Control", cacheControl(live, ttl, stale));

    if (!live) {
        const persistResponse = response.clone();
        ctx.waitUntil(persist(cache, cacheKey, persistResponse, ttl, kvKey, env).catch(() => {}));
    }
    return new Response(response.body, { status: response.status, headers });
}

function parseArlanda(html) {
    const out = {
        asOf: new Date().toISOString(),
        stockholmToArlanda: [],
        arlandaToStockholm: [],
    };
    const labels = [
        ["stockholmToArlanda", "Stockholm to Arlanda departures"],
        ["arlandaToStockholm", "Arlanda to Stockholm departures"],
    ];
    for (const [key, label] of labels) {
        const start = html.indexOf(`aria-label="${label}"`);
        if (start < 0) continue;
        const end = html.indexOf("</section>", start);
        const block = html.slice(start, end < 0 ? html.length : end);
        const re = /<time dateTime="([^"]+)">[^<]*<\/time>\s*→\s*<time dateTime="([^"]+)">/g;
        let match;
        while ((match = re.exec(block))) {
            out[key].push({ departure: match[1], arrival: match[2] });
        }
    }
    return out;
}

const ARLANDA_TZ = "Europe/Stockholm";
const ARLANDA_PAST_GRACE_MS = 60000;
const ARLANDA_FUTURE_LIMIT_MS = 24 * 60 * 60 * 1000;
const ARLANDA_TZ_FORMAT = new Intl.DateTimeFormat("en-US", {
    timeZone: ARLANDA_TZ, hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
});

function stockholmOffsetMs(date) {
    const parts = {};
    for (const part of ARLANDA_TZ_FORMAT.formatToParts(date)) {
        if (part.type !== "literal") parts[part.type] = part.value;
    }
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day,
        +parts.hour, +parts.minute, +parts.second);
    return asUtc - date.getTime();
}

function stockholmLocalMs(value) {
    const text = String(value || "");
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    if (!match) return Date.parse(text);
    const guess = Date.UTC(+match[1], +match[2] - 1, +match[3],
        +match[4], +match[5], +(match[6] || 0));
    const first = stockholmOffsetMs(new Date(guess));
    const second = stockholmOffsetMs(new Date(guess - first));
    return guess - second;
}

function freshArlandaRows(rows, now) {
    if (!Array.isArray(rows)) return [];
    return rows.filter(row => {
        if (!row || !row.departure) return false;
        const at = stockholmLocalMs(row.departure);
        return Number.isFinite(at) &&
            at >= now - ARLANDA_PAST_GRACE_MS &&
            at <= now + ARLANDA_FUTURE_LIMIT_MS;
    });
}

function normalizeArlandaLive(rows) {
    if (!Array.isArray(rows)) return [];
    return rows.map(row => {
        if (!row || !row.departureDate || !row.departureTime) return null;
        const departure = `${row.departureDate}T${row.departureTime}`;
        const arrival = row.arrivalDate && row.arrivalTime
            ? `${row.arrivalDate}T${row.arrivalTime}`
            : null;
        return arrival ? { departure, arrival } : { departure };
    }).filter(Boolean);
}

async function fetchArlandaLive(now) {
    const directions = [
        ["stockholmToArlanda", "stockholm"],
        ["arlandaToStockholm", "arlanda"],
    ];
    const out = {};
    await Promise.all(directions.map(async ([key, station]) => {
        const response = await fetch(
            `https://api.atrain.se/v1/ecom/departures/upcomingDepartures/${station}`,
            {
                headers: { Accept: "application/json", "User-Agent": "likestop/1.0" },
                signal: AbortSignal.timeout(8000),
            });
        if (!response.ok) return;
        const body = await response.json().catch(() => null);
        const rows = freshArlandaRows(
            normalizeArlandaLive(Array.isArray(body) ? body : body && body.departures), now);
        if (rows.length) out[key] = rows;
    }));
    if (!out.stockholmToArlanda && !out.arlandaToStockholm) return null;
    return {
        asOf: new Date().toISOString(),
        stockholmToArlanda: out.stockholmToArlanda || [],
        arlandaToStockholm: out.arlandaToStockholm || [],
    };
}

async function arlandaResponse(ctx, cors) {
    const cache = caches.default;
    const cacheKey = new Request("https://cache.likestop-internal/v1/arlanda/plan-your-journey", { method: "GET" });
    const cached = await cache.match(cacheKey);
    if (cached) {
        const storedAt = Number(cached.headers.get("x-likestop-stored") || 0);
        const ttl = Number(cached.headers.get("x-likestop-ttl") || 20);
        if (storedAt && (Date.now() - storedAt) / 1000 <= ttl) {
            return cachedResponse(cached, "HIT", cors, true, ttl, 0);
        }
    }
    const now = Date.now();
    let data = await fetchArlandaLive(now).catch(() => null);
    if (!data || !data.stockholmToArlanda.length || !data.arlandaToStockholm.length) {
        const response = await fetch("https://www.arlandaexpress.com/plan-your-journey", {
            headers: { Accept: "text/html", "User-Agent": "likestop/1.0" },
            redirect: "manual",
            signal: AbortSignal.timeout(12000),
        });
        if (response.ok) {
            const fallback = parseArlanda(await response.text());
            fallback.stockholmToArlanda = freshArlandaRows(fallback.stockholmToArlanda, now);
            fallback.arlandaToStockholm = freshArlandaRows(fallback.arlandaToStockholm, now);
            if (!data) data = fallback;
            else {
                if (!data.stockholmToArlanda.length) data.stockholmToArlanda = fallback.stockholmToArlanda;
                if (!data.arlandaToStockholm.length) data.arlandaToStockholm = fallback.arlandaToStockholm;
            }
        }
    }
    if (!data || !data.stockholmToArlanda.length || !data.arlandaToStockholm.length) {
        return jsonError(503, "stale_timetable", "arlanda", cors);
    }
    const body = JSON.stringify(data);
    const headers = {
        ...cors,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Cache": "MISS",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    };
    ctx.waitUntil(cache.put(cacheKey, new Response(body, {
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "x-likestop-stored": String(Date.now()),
            "x-likestop-ttl": "20",
        },
    })).catch(() => {}));
    return new Response(body, { status: 200, headers });
}

function cookieValue(request, name) {
    const raw = request.headers.get("Cookie") || "";
    for (const part of raw.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        if (part.slice(0, index).trim() !== name) continue;
        try { return decodeURIComponent(part.slice(index + 1).trim()); }
        catch (error) { return part.slice(index + 1).trim(); }
    }
    return "";
}

const SL_SITES_CACHE_URL = "https://cache.likestop-internal/v1/sl/sites?expand=true";
const SL_SITES_TTL_MS = 24 * 60 * 60 * 1000;
const SIRI_MAX_SITES = 6;
const SIRI_MAX_ROWS = 2;
const SIRI_DEFAULT_RADIUS_M = 160934;
const SIRI_MAX_RADIUS_M = 160934;

function distanceMeters(lat1, lon1, lat2, lon2) {
    const radians = Math.PI / 180;
    const dLat = (lat2 - lat1) * radians;
    const dLon = (lon2 - lon1) * radians;
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1 * radians) * Math.cos(lat2 * radians) *
        Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

async function slSites(ctx, env) {
    const cache = caches.default;
    const key = new Request(SL_SITES_CACHE_URL, { method: "GET" });
    const cached = await cache.match(key);
    let stale = null;
    if (cached) {
        const storedAt = Number(cached.headers.get("x-likestop-stored") || 0);
        if (!storedAt || Date.now() - storedAt <= SL_SITES_TTL_MS) {
            const data = await cached.json().catch(() => null);
            if (Array.isArray(data)) return data;
        }
        stale = await cached.json().catch(() => null);
    }
    if (env && env.TOPOLOGY) {
        try {
            const text = await env.TOPOLOGY.get("v1:topology:sl/sites?expand=true");
            if (text) {
                const data = JSON.parse(text);
                if (Array.isArray(data)) return data;
            }
        } catch (error) { /* fall through to upstream */ }
    }
    let response = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        response = await fetch("https://transport.integration.sl.se/v1/sites?expand=true", {
            headers: { Accept: "application/json", "User-Agent": "likestop/1.0" },
            signal: AbortSignal.timeout(12000),
        }).catch(() => null);
        if (response && response.ok) break;
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (response && response.ok) {
        const data = await response.json().catch(() => null);
        if (Array.isArray(data)) {
            const body = JSON.stringify(data);
            ctx.waitUntil(cache.put(key, new Response(body, {
                headers: {
                    "Content-Type": "application/json; charset=utf-8",
                    "x-likestop-stored": String(Date.now()),
                    "x-likestop-ttl": "86400",
                },
            })).catch(() => {}));
            if (env && env.TOPOLOGY) {
                ctx.waitUntil(env.TOPOLOGY.put("v1:topology:sl/sites?expand=true", body,
                    { expirationTtl: 86400 }).catch(() => {}));
            }
            return data;
        }
    }
    if (Array.isArray(stale)) return stale;
    throw new Error("SL sites unavailable");
}

async function slDepartures(siteId, ctx) {
    const cache = caches.default;
    const cacheUrl = `https://cache.likestop-internal/v1/sl/sites/${encodeURIComponent(siteId)}/departures`;
    const key = new Request(cacheUrl, { method: "GET" });
    const cached = await cache.match(key);
    let stale = null;
    if (cached) {
        const storedAt = Number(cached.headers.get("x-likestop-stored") || 0);
        const ttl = Number(cached.headers.get("x-likestop-ttl") || 10);
        if (storedAt && (Date.now() - storedAt) / 1000 <= ttl) {
            const data = await cached.json().catch(() => null);
            if (data) return data;
        }
        if (storedAt && (Date.now() - storedAt) / 1000 <= 60) {
            stale = await cached.json().catch(() => null);
        }
    }
    const response = await fetch(
        `https://transport.integration.sl.se/v1/sites/${encodeURIComponent(siteId)}/departures`, {
            headers: { Accept: "application/json", "User-Agent": "likestop/1.0" },
            signal: AbortSignal.timeout(8000),
        }).catch(() => null);
    if (!response || !response.ok) return stale || null;
    const data = await response.json().catch(() => null);
    if (!data) return stale || null;
    ctx.waitUntil(cache.put(key, new Response(JSON.stringify(data), {
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "x-likestop-stored": String(Date.now()),
            "x-likestop-ttl": "10",
        },
    })).catch(() => {}));
    return data;
}

function radiusLabel(meters) {
    if (meters >= 1609.344) return `${Math.round(meters / 1609.344)} miles`;
    return `${Math.round(meters)} meters`;
}

const SIRI_CITIES = [
    { id: "stockholm", name: "Stockholm", lat: 59.3310, lon: 18.0580 },
    { id: "washington-dc", name: "Washington DC", lat: 38.93468, lon: -77.04512 },
    { id: "boston", name: "Boston", lat: 42.3601, lon: -71.0589 },
    { id: "london", name: "London", lat: 51.5074, lon: -0.1278 },
    { id: "new-york", name: "New York City", lat: 40.7580, lon: -73.9855 },
];

function nearestSiriCity(lat, lon, override) {
    const key = String(override || "").trim().toLowerCase();
    if (key) {
        const chosen = SIRI_CITIES.find(city =>
            city.id === key || city.name.toLowerCase() === key);
        if (chosen) {
            return {
                city: chosen,
                distanceMeters: distanceMeters(lat, lon, chosen.lat, chosen.lon),
            };
        }
    }
    let best = null;
    for (const city of SIRI_CITIES) {
        const distance = distanceMeters(lat, lon, city.lat, city.lon);
        if (!best || distance < best.distanceMeters) {
            best = { city, distanceMeters: distance };
        }
    }
    return best;
}

function nearestSites(sites, lat, lon, radius, limit) {
    return sites
        .map(site => ({
            ...site,
            distanceMeters: distanceMeters(lat, lon, Number(site.lat), Number(site.lon)),
        }))
        .filter(site => Number.isFinite(site.distanceMeters) && site.distanceMeters <= radius)
        .sort((a, b) => a.distanceMeters - b.distanceMeters)
        .slice(0, limit);
}

function siriModeLabel(mode) {
    const value = String(mode || "").toLowerCase();
    if (value === "bus") return "bus";
    if (/(metro|subway|train|rail|tram|light rail|tube|dlr|overground|elizabeth)/.test(value))
        return "train";
    return "";
}

async function siriStockholmBuses(lat, lon, radius, env, ctx) {
    const sites = await slSites(ctx, env);
    const near = nearestSites(sites, lat, lon, radius, SIRI_MAX_SITES);
    if (!near.length) return [];
    const now = Date.now();
    const batches = await Promise.all(near.map(async site => {
        const data = await slDepartures(site.id, ctx).catch(() => null);
        return {
            site,
            failed: data === null,
            rows: Array.isArray(data) ? data : (data && data.departures) || [],
        };
    }));
    const seen = new Set();
    const buses = [];
    for (const { site, rows } of batches) {
        for (const row of rows) {
            const mode = siriModeLabel(row && row.line && row.line.transport_mode);
            if (!mode) continue;
            if (row.state === "CANCELLED") continue;
            const at = stockholmLocalMs(row.expected || row.scheduled || "");
            if (!Number.isFinite(at) || at < now - 60000 || at > now + 2 * 60 * 60 * 1000) continue;
            const key = String(row.journey && row.journey.id || "") +
                "|" + (row.line.designation || "") + "|" + (row.destination || "");
            if (seen.has(key)) continue;
            seen.add(key);
            buses.push({
                minutes: Math.max(0, Math.round((at - now) / 60000)),
                at,
                mode,
                route: String(row.line.designation || ""),
                destination: String(row.destination || row.direction || ""),
                stop: String(row.stop_point && row.stop_point.name ||
                    row.stop_area && row.stop_area.name || site.name || ""),
                distanceMeters: Math.round(site.distanceMeters),
            });
        }
    }
    return buses;
}

const WMATA_LINE_NAMES = {
    RD: "Red", BL: "Blue", YL: "Yellow", GR: "Green", OR: "Orange", SV: "Silver",
};

async function siriWmataBuses(request, env, ctx, cors, lat, lon, radius) {
    if (!env.WMATA_API_KEY) throw new Error("WMATA_API_KEY is not configured");
    const [stopsResponse, stationsResponse] = await Promise.all([
        responseFor("wmata", PROVIDERS.wmata, "/Bus.svc/json/jStops",
            [], request, env, ctx, cors),
        responseFor("wmata", PROVIDERS.wmata, "/Rail.svc/json/jStations",
            [], request, env, ctx, cors),
    ]);
    const stopData = stopsResponse.ok ? await stopsResponse.json().catch(() => null) : null;
    const stationData = stationsResponse.ok ? await stationsResponse.json().catch(() => null) : null;
    const busStops = ((stopData && stopData.Stops) || []).map(stop => ({
        id: String(stop.StopID || stop.StopId || ""),
        name: String(stop.Name || ""),
        lat: Number(stop.Lat),
        lon: Number(stop.Lon),
    })).filter(stop => stop.id && Number.isFinite(stop.lat) && Number.isFinite(stop.lon));
    const railStations = ((stationData && stationData.Stations) || []).map(station => ({
        id: String(station.Code || ""),
        name: String(station.Name || ""),
        lat: Number(station.Lat),
        lon: Number(station.Lon),
    })).filter(station => station.id && Number.isFinite(station.lat) && Number.isFinite(station.lon));
    const nearBuses = nearestSites(busStops, lat, lon, radius, SIRI_MAX_SITES);
    const nearStations = nearestSites(railStations, lat, lon, radius, SIRI_MAX_SITES);
    if (!nearBuses.length && !nearStations.length) return [];
    const now = Date.now();
    const busBatches = await Promise.all(nearBuses.map(async stop => {
        const response = await responseFor("wmata", PROVIDERS.wmata,
            "/NextBusService.svc/json/jPredictions",
            [["StopID", stop.id]], request, env, ctx, cors);
        if (!response.ok) return [];
        const data = await response.json().catch(() => null);
        return ((data && data.Predictions) || []).map(row => {
            const minutes = Number(row.Minutes);
            if (!Number.isFinite(minutes) || minutes < 0 || minutes > 120) return null;
            return {
                minutes,
                at: now + minutes * 60000,
                mode: "bus",
                route: String(row.RouteID || ""),
                destination: String(row.DirectionText || row.TripHeadsign || ""),
                stop: stop.name,
                distanceMeters: Math.round(stop.distanceMeters),
                trip: String(row.TripID || ""),
            };
        }).filter(Boolean);
    }));
    let railRows = [];
    if (nearStations.length) {
        const codes = nearStations.map(station => station.id);
        const distanceByCode = new Map(nearStations.map(station => [station.id, station.distanceMeters]));
        const response = await responseFor("wmata", PROVIDERS.wmata,
            `/StationPrediction.svc/json/GetPrediction/${encodeURIComponent(codes.join(","))}`,
            [], request, env, ctx, cors);
        if (response.ok) {
            const data = await response.json().catch(() => null);
            railRows = ((data && data.Trains) || []).map(row => {
                const raw = String(row.Min == null ? "" : row.Min).trim().toUpperCase();
                const minutes = raw === "ARR" || raw === "BRD" ? 0 : Number(raw);
                if (!Number.isFinite(minutes) || minutes < 0 || minutes > 120) return null;
                const code = String(row.LocationCode || row.LocationCode || "");
                const station = nearStations.find(item => item.id === code);
                return {
                    minutes,
                    at: now + minutes * 60000,
                    mode: "train",
                    route: WMATA_LINE_NAMES[String(row.Line || "").toUpperCase()] ||
                        String(row.Line || ""),
                    destination: String(row.Destination || row.DestinationName || ""),
                    stop: String(row.LocationName || (station && station.name) || ""),
                    distanceMeters: Math.round((station && station.distanceMeters) ||
                        distanceByCode.get(code) || 0),
                    trip: String(row.TrainId || row.TrainID || ""),
                };
            }).filter(Boolean);
        }
    }
    const seen = new Set();
    const buses = [];
    for (const rows of [...busBatches, railRows]) {
        for (const bus of rows) {
            const key = bus.mode + "|" + bus.route + "|" + (bus.trip || bus.destination);
            if (seen.has(key)) continue;
            seen.add(key);
            buses.push(bus);
        }
    }
    return buses;
}

async function siriMbtaBuses(request, env, ctx, cors, lat, lon, radius) {
    const degrees = Math.max(0.001, (Math.min(radius, SIRI_MAX_RADIUS_M) / 1609.344) * 0.02);
    const stopsResponse = await responseFor("mbta", PROVIDERS.mbta, "/stops", [
        ["filter[latitude]", String(lat)],
        ["filter[longitude]", String(lon)],
        ["filter[radius]", String(degrees)],
        ["filter[route_type]", "0,1,2,3"],
        ["filter[location_type]", "0"],
        ["page[limit]", "200"],
        ["sort", "distance"],
    ], request, env, ctx, cors);
    if (!stopsResponse.ok) throw new Error(`MBTA stops HTTP ${stopsResponse.status}`);
    const stopData = await stopsResponse.json().catch(() => null);
    const stops = ((stopData && stopData.data) || []).map(stop => ({
        id: String(stop.id || ""),
        name: String(stop.attributes && stop.attributes.name || ""),
        lat: Number(stop.attributes && stop.attributes.latitude),
        lon: Number(stop.attributes && stop.attributes.longitude),
    })).filter(stop => stop.id && Number.isFinite(stop.lat) && Number.isFinite(stop.lon));
    const near = nearestSites(stops, lat, lon, radius, SIRI_MAX_SITES);
    if (!near.length) return [];
    const ids = near.map(stop => stop.id);
    const distanceById = new Map(near.map(stop => [stop.id, stop.distanceMeters]));
    const predictionsResponse = await responseFor("mbta", PROVIDERS.mbta, "/predictions", [
        ["filter[stop]", ids.join(",")],
        ["filter[route_type]", "0,1,2,3"],
        ["include", "route,trip,stop"],
        ["sort", "departure_time"],
        ["page[limit]", String(Math.min(1000, Math.max(200, ids.length * 80)))],
    ], request, env, ctx, cors);
    if (!predictionsResponse.ok) throw new Error(`MBTA predictions HTTP ${predictionsResponse.status}`);
    const predictionData = await predictionsResponse.json().catch(() => null);
    const included = new Map();
    for (const item of (predictionData && predictionData.included) || []) {
        included.set(`${item.type}:${item.id}`, item);
    }
    const now = Date.now();
    const seen = new Set();
    const buses = [];
    for (const row of (predictionData && predictionData.data) || []) {
        const attrs = row.attributes || {};
        const rel = row.relationships || {};
        const stopId = String(rel.stop && rel.stop.data && rel.stop.data.id || "");
        if (!distanceById.has(stopId)) continue;
        if (String(attrs.schedule_relationship || "").toLowerCase().includes("cancel")) continue;
        const routeRel = rel.route && rel.route.data;
        const tripRel = rel.trip && rel.trip.data;
        const route = included.get(`route:${routeRel && routeRel.id}`) || {};
        const trip = included.get(`trip:${tripRel && tripRel.id}`) || {};
        const routeName = String(route.attributes &&
            (route.attributes.short_name || route.attributes.long_name) || "");
        const routeType = Number(route.attributes && route.attributes.type);
        const mode = routeType === 3 ? "bus" : [0, 1, 2].includes(routeType) ? "train" : "";
        const at = Date.parse(attrs.departure_time || attrs.arrival_time || "");
        if (!mode || !routeName || !Number.isFinite(at) ||
            at < now - 60000 || at > now + 2 * 60 * 60 * 1000) continue;
        const key = mode + "|" + routeName + "|" + (tripRel && tripRel.id || "") + "|" + attrs.direction_id;
        if (seen.has(key)) continue;
        seen.add(key);
        const stopItem = included.get(`stop:${stopId}`) || {};
        buses.push({
            minutes: Math.max(0, Math.round((at - now) / 60000)),
            at,
            mode,
            route: routeName,
            destination: String(trip.attributes && trip.attributes.headsign || ""),
            stop: String(stopItem.attributes && stopItem.attributes.name ||
                (near.find(stop => stop.id === stopId) || {}).name || ""),
            distanceMeters: Math.round(distanceById.get(stopId)),
        });
    }
    return buses;
}

async function siriTflBuses(request, env, ctx, cors, lat, lon, radius) {
    const searchRadius = Math.min(radius, 2000);
    const stopsResponse = await responseFor("tfl", PROVIDERS.tfl, "/StopPoint", [
        ["lat", String(lat)],
        ["lon", String(lon)],
        ["radius", String(searchRadius)],
        ["stopTypes", "NaptanPublicBusCoachTram,NaptanMetroStation,NaptanRailStation"],
    ], request, env, ctx, cors);
    if (!stopsResponse.ok) throw new Error(`TfL stops HTTP ${stopsResponse.status}`);
    const stopData = await stopsResponse.json().catch(() => null);
    const stops = ((stopData && stopData.stopPoints) || []).map(stop => ({
        id: String(stop.naptanId || stop.id || stop.stopPointId || ""),
        name: String(stop.commonName || stop.name || stop.stopName || ""),
        lat: Number(stop.lat),
        lon: Number(stop.lon),
    })).filter(stop => stop.id && Number.isFinite(stop.lat) && Number.isFinite(stop.lon));
    const near = nearestSites(stops, lat, lon, searchRadius, SIRI_MAX_SITES);
    if (!near.length) return [];
    const now = Date.now();
    const batches = await Promise.all(near.map(async stop => {
        const response = await responseFor("tfl", PROVIDERS.tfl,
            `/StopPoint/${encodeURIComponent(stop.id)}/Arrivals`, [], request, env, ctx, cors);
        if (!response.ok) return [];
        const data = await response.json().catch(() => null);
        return (Array.isArray(data) ? data : []).map(row => {
            const mode = siriModeLabel(row.modeName);
            if (!mode) return null;
            const seconds = Number(row.timeToStation);
            const expected = Date.parse(row.expectedArrival || "");
            const at = Number.isFinite(expected) ? expected
                : Number.isFinite(seconds) ? now + seconds * 1000 : NaN;
            if (!Number.isFinite(at) || at < now - 60000 || at > now + 2 * 60 * 60 * 1000) return null;
            return {
                minutes: Math.max(0, Math.round((at - now) / 60000)),
                at,
                mode,
                route: String(row.lineName || row.lineId || ""),
                destination: String(row.destinationName || row.towards || ""),
                stop: stop.name,
                distanceMeters: Math.round(stop.distanceMeters),
                vehicle: String(row.vehicleId || ""),
            };
        }).filter(Boolean);
    }));
    const seen = new Set();
    const buses = [];
    for (const rows of batches) {
        for (const bus of rows) {
            const key = bus.mode + "|" + bus.route + "|" + (bus.vehicle || bus.at);
            if (seen.has(key)) continue;
            seen.add(key);
            buses.push(bus);
        }
    }
    return buses;
}

async function siriBusesResponse(request, env, ctx, cors) {
    const params = new URL(request.url).searchParams;
    const body = request.method === "POST"
        ? await request.json().catch(() => null)
        : null;
    const param = name => body && body[name] != null ? body[name] : params.get(name);
    const lat = Number(param("lat") != null ? param("lat") : param("latitude"));
    const lon = Number(param("lon") != null ? param("lon") : param("longitude"));
    const limit = Math.min(SIRI_MAX_ROWS, Math.max(1,
        Number(param("limit")) || SIRI_MAX_ROWS));
    const radius = Math.min(SIRI_MAX_RADIUS_M, Math.max(100,
        Number(param("radius")) || SIRI_DEFAULT_RADIUS_M));
    const json = String(param("format") || "").toLowerCase() === "json";
    const requestedCity = param("city");
    const textHeaders = {
        ...cors,
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    };
    const reply = (message, status = 200) => json
        ? new Response(JSON.stringify({ message, buses: [] }), {
            status, headers: { ...textHeaders, "Content-Type": "application/json; charset=utf-8" },
        })
        : new Response(message, { status, headers: textHeaders });
    if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
        lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        return reply("I need a valid location to find nearby buses.", 400);
    }
    const selected = nearestSiriCity(lat, lon, requestedCity);
    if (!selected) return reply("No supported city found for that location.");
    if (!requestedCity && selected.distanceMeters > radius) {
        return reply(`No supported city within ${radiusLabel(radius)} of your location.`);
    }
    const city = selected.city;
    let buses = [];
    try {
        if (city.id === "stockholm") {
            buses = await siriStockholmBuses(lat, lon, radius, env, ctx);
        } else if (city.id === "washington-dc") {
            buses = await siriWmataBuses(request, env, ctx, cors, lat, lon, radius);
        } else if (city.id === "boston") {
            buses = await siriMbtaBuses(request, env, ctx, cors, lat, lon, radius);
        } else if (city.id === "london") {
            buses = await siriTflBuses(request, env, ctx, cors, lat, lon, radius);
        } else {
            return reply(`Bus search is not available in ${city.name} yet.`);
        }
    } catch (error) {
        return reply(`${city.name} bus data is unavailable right now. Please try again.`);
    }
    const seen = new Set();
    buses = buses.filter(bus => {
        const key = bus.mode + "|" + bus.route + "|" + bus.destination + "|" + bus.stop + "|" + bus.minutes;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    buses.sort((a, b) => a.minutes - b.minutes || a.distanceMeters - b.distanceMeters);
    const list = buses.slice(0, limit);
    if (!list.length) {
        return reply(`No bus or train departures found near you in ${city.name} within ${radiusLabel(radius)}.`);
    }
    if (json) {
        return new Response(JSON.stringify({
            location: { lat, lon },
            city: { id: city.id, name: city.name, distanceMeters: Math.round(selected.distanceMeters) },
            radius,
            buses: list,
        }), {
            status: 200,
            headers: { ...textHeaders, "Content-Type": "application/json; charset=utf-8" },
        });
    }
    const lines = list.map((bus, index) => {
        const when = bus.minutes === 0 ? "now" : `${bus.minutes} min`;
        const destination = bus.destination ? ` to ${bus.destination}` : "";
        return `${index + 1}. ${when} — ${bus.mode} ${bus.route}${destination}, ` +
            `${bus.stop} (${bus.distanceMeters} m away)`;
    });
    return new Response(`Next buses and trains near you in ${city.name}:\n${lines.join("\n")}`, {
        status: 200, headers: textHeaders,
    });
}

function requestAnonId(request) {
    return String(request.headers.get("X-Likestop-Id") ||
        cookieValue(request, "likestop_id") || "").slice(0, 96);
}

function distanceBucket(ft) {
    const value = Number(ft);
    if (!Number.isFinite(value) || value < 0) return "";
    if (value >= 5280) return "miles";
    if (value >= 1000) return "thousands_ft";
    return "under_1000ft";
}

function writeAnalytics(env, ctx, fields) {
    if (!env || !env.ANALYTICS || typeof env.ANALYTICS.writeDataPoint !== "function") return;
    const anonId = String(fields.anonId || "anonymous").slice(0, 96);
    const blobs = [
        fields.event, anonId, fields.city, fields.mode, fields.path,
        fields.referrer, fields.stopId, fields.stopName, fields.distanceBucket,
        fields.country, fields.provider, fields.status, fields.cache,
    ].map(value => String(value == null ? "" : value).slice(0, 1024));
    const doubles = [1, Number(fields.distanceFt) || 0, Number(fields.statusCode) || 0];
    try {
        ctx.waitUntil(Promise.resolve().then(() => env.ANALYTICS.writeDataPoint({
            indexes: [anonId],
            blobs,
            doubles,
        })).catch(() => {}));
    } catch (error) { /* analytics must never affect the response */ }
}

function trackResponse(request, env, ctx, cors) {
    const params = new URL(request.url).searchParams;
    const distanceFt = Number(params.get("distance_ft"));
    const anonId = String(params.get("id") || requestAnonId(request) || "anonymous").slice(0, 96);
    writeAnalytics(env, ctx, {
        event: params.get("event") || "event",
        anonId,
        city: params.get("city") || "",
        mode: params.get("mode") || "",
        path: params.get("path") || "",
        referrer: params.get("referrer") || "",
        stopId: params.get("stop_id") || "",
        stopName: params.get("stop_name") || "",
        distanceFt,
        distanceBucket: params.get("distance_bucket") || distanceBucket(distanceFt),
        country: request.cf && request.cf.country || "",
    });
    return new Response(null, { status: 204, headers: cors });
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const cors = corsHeaders(request, env);

        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
        if (!url.pathname.startsWith("/v1/")) return jsonError(404, "not_found", null, cors);
        if (env.SERVICE_ENABLED !== "true") return jsonError(503, "service_paused", null, cors);
        if (!originAllowed(request, env)) return jsonError(403, "origin_not_allowed", null, cors);

        if (url.pathname === "/v1/siri/buses" || url.pathname === "/v1/siri/departures") {
            if (request.method !== "GET" && request.method !== "POST") {
                return jsonError(405, "method_not_allowed", null, cors);
            }
            const response = await siriBusesResponse(request, env, ctx, cors);
            writeAnalytics(env, ctx, {
                event: "siri", anonId: requestAnonId(request), mode: "bus,train",
                path: url.pathname, status: String(response.status),
                statusCode: response.status,
                country: request.cf && request.cf.country || "",
            });
            return response;
        }
        if (request.method !== "GET") return jsonError(405, "method_not_allowed", null, cors);
        if (url.pathname === "/v1/track") return trackResponse(request, env, ctx, cors);

        const rest = url.pathname.slice("/v1/".length);
        const slash = rest.indexOf("/");
        const providerId = slash < 0 ? rest : rest.slice(0, slash);
        const provider = PROVIDERS[providerId];
        if (!provider) return jsonError(404, "unknown_provider", providerId, cors);

        const path = slash < 0 ? "/" : rest.slice(slash);
        if (!provider.paths.some(pattern => pattern.test(path))) {
            return jsonError(404, "unknown_path", providerId, cors);
        }
        if (provider.secret && !provider.optionalKey && !env[provider.secret]) {
            return jsonError(503, "provider_not_configured", providerId, cors);
        }

        const anonId = requestAnonId(request);
        const country = request.cf && request.cf.country || "";

        if (providerId === "arlanda") {
            const response = await arlandaResponse(ctx, cors);
            writeAnalytics(env, ctx, {
                event: "api", anonId, provider: providerId, path,
                status: String(response.status), statusCode: response.status,
                cache: response.headers.get("X-Cache") || "", country,
            });
            return response;
        }

        const params = selectedParams(provider, url.searchParams);
        try {
            const response = await responseFor(providerId, provider, path, params, request, env, ctx, cors);
            writeAnalytics(env, ctx, {
                event: "api", anonId, provider: providerId, path,
                status: String(response.status), statusCode: response.status,
                cache: response.headers.get("X-Cache") || "", country,
            });
            return response;
        } catch (error) {
            return jsonError(504, "upstream_unavailable", providerId, cors);
        }
    },
};
