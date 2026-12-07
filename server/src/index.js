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
    if (providerId === "wmata") return /\/jPredictions$|\/jBusPositions$/.test(path);
    if (providerId === "mbta") return /\/predictions$/.test(path);
    if (providerId === "tfl") return /\/Arrivals$/.test(path);
    if (providerId === "mta") return true;
    return false;
}

function ttlFor(providerId, path, live) {
    if (live) return providerId === "mta" || providerId === "tfl" ? 10 : 5;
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
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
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

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const cors = corsHeaders(request, env);

        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
        if (request.method !== "GET") return jsonError(405, "method_not_allowed", null, cors);
        if (!url.pathname.startsWith("/v1/")) return jsonError(404, "not_found", null, cors);
        if (env.SERVICE_ENABLED !== "true") return jsonError(503, "service_paused", null, cors);
        if (!originAllowed(request, env)) return jsonError(403, "origin_not_allowed", null, cors);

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

        const params = selectedParams(provider, url.searchParams);
        try {
            return await responseFor(providerId, provider, path, params, request, env, ctx, cors);
        } catch (error) {
            return jsonError(504, "upstream_unavailable", providerId, cors);
        }
    },
};
