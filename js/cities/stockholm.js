// ── Stockholm adapter (SL Transport API) ─────────────────────────────
// Static stops, stations, routes and line membership come from the generated
// stockholm-data.js. The keyless SL Transport API provides live departures;
// stockholm-sites.js maps GTFS stop ids to SL site ids.
(function () {
    "use strict";
    window.Likestop = window.Likestop || {};

    const D = window.LIKESTOP_STOCKHOLM_DATA ||
        { routes: {}, stations: {}, stops: {}, platform: {} };
    const S = window.LIKESTOP_STOCKHOLM_SITES || { stopSite: {} };
    const BASE = Likestop.apiBase("sl") + "/";
    const ARLANDA_BASE = Likestop.apiBase("arlanda") + "/";
    const DEP_TTL_MS = 20000;

    const ARLANDA_ROUTE = "arlanda-express";
    const ARLANDA_STOCKHOLM = "arlanda-express-stockholm";
    const ARLANDA_SOUTH = "arlanda-express-south";
    const ARLANDA_NORTH = "arlanda-express-north";
    const ARLANDA_STATIONS = new Set([ARLANDA_STOCKHOLM, ARLANDA_SOUTH, ARLANDA_NORTH]);

    D.routes[ARLANDA_ROUTE] = ["Arlanda Express", "#FEF380", "commuter"];
    D.stations[ARLANDA_STOCKHOLM] = [
        "Stockholm Central Station", 59.3300, 18.0580, [ARLANDA_ROUTE],
    ];
    D.stations[ARLANDA_NORTH] = [
        "Arlanda North (T5)", 59.6515, 17.9298, [ARLANDA_ROUTE],
    ];
    D.stations[ARLANDA_SOUTH] = [
        "Arlanda South (T2/T3/T4)", 59.6490, 17.9180, [ARLANDA_ROUTE],
    ];
    D.patterns = D.patterns || {};
    D.patterns[ARLANDA_ROUTE] = [
        ["0", "Arlanda", [ARLANDA_STOCKHOLM, ARLANDA_SOUTH, ARLANDA_NORTH]],
        ["1", "Stockholm", [ARLANDA_NORTH, ARLANDA_SOUTH, ARLANDA_STOCKHOLM]],
    ];

    const depCache = new Map();
    const depInflight = new Map();
    const arlandaCache = { at: 0, data: null };
    let arlandaInflight = null;

    const ROUTE_BY_NAME = new Map();
    const ROUTE_BY_KIND_NAME = new Map();
    for (const [id, r] of Object.entries(D.routes || {})) {
        if (!ROUTE_BY_NAME.has(r[0])) ROUTE_BY_NAME.set(r[0], id);
        ROUTE_BY_KIND_NAME.set(r[2] + "|" + r[0], id);
    }

    const TZ = "Europe/Stockholm";
    const TZ_FORMAT = new Intl.DateTimeFormat("en-US", {
        timeZone: TZ, hour12: false,
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
    });

    function tzOffsetMs(date) {
        const parts = {};
        for (const part of TZ_FORMAT.formatToParts(date)) {
            if (part.type !== "literal") parts[part.type] = part.value;
        }
        const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day,
            +parts.hour, +parts.minute, +parts.second);
        return asUtc - date.getTime();
    }

    function parseLocalTime(value) {
        const text = String(value || "");
        const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
        if (!m) return Date.parse(text);
        const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
        const first = tzOffsetMs(new Date(guess));
        const second = tzOffsetMs(new Date(guess - first));
        return guess - second;
    }

    function routeOf(ref) {
        const key = String(ref || "");
        const id = D.routes[key] ? key : ROUTE_BY_NAME.get(key);
        const r = id ? D.routes[id] : null;
        return r ? { id, name: r[0], color: r[1], kind: r[2] } : null;
    }

    function routeName(ref) {
        const route = routeOf(ref);
        return route ? route.name : String(ref || "");
    }

    function slRouteColor(ref) {
        const route = routeOf(ref);
        return route ? route.color : "#005AA0";
    }

    function routeKind(ref) {
        const route = routeOf(ref);
        return route ? route.kind : "bus";
    }

    function isCommuter(line) {
        return routeKind(line) === "commuter";
    }

    function textOn(hex) {
        const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
        if (!m) return "#fff";
        const v = parseInt(m[1], 16);
        const lin = c => {
            c /= 255;
            return c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4);
        };
        const L = .2126 * lin(v >> 16 & 255) + .7152 * lin(v >> 8 & 255)
            + .0722 * lin(v & 255);
        return L > .19 ? "#111" : "#fff";
    }

    function siteForStop(stopId) {
        const id = String(stopId || "");
        if (S.stopSite[id] != null) return S.stopSite[id];
        const n = Number(id);
        if (!Number.isFinite(n)) return null;
        return S.stopSite[String(Math.floor(n / 1000) * 1000)] ?? null;
    }

    const siteByStation = {};
    for (const [stopId, station] of Object.entries(D.platform || {})) {
        if (!D.stations[station]) continue;
        const site = siteForStop(stopId);
        if (site != null && siteByStation[station] == null) siteByStation[station] = site;
    }

    const SITE_OVERRIDES = {
        "9021001005011000": 9001,
    };

    function siteForStation(code) {
        const id = String(code);
        return SITE_OVERRIDES[id] ?? siteByStation[id] ?? null;
    }

    function modeKind(mode) {
        const m = String(mode || "").toUpperCase();
        if (m === "METRO") return "metro";
        if (m === "TRAIN") return "commuter";
        if (m === "TRAM") return "tram";
        if (m === "SHIP" || m === "FERRY") return "ferry";
        if (m === "TAXI") return "taxi";
        return "bus";
    }

    function kindColor(kind, name) {
        if (kind === "metro") {
            if (name === "10" || name === "11") return "#0077C8";
            if (name === "13" || name === "14") return "#D71E28";
            if (name === "17" || name === "18" || name === "19") return "#009E49";
            return "#005AA0";
        }
        if (kind === "commuter") return "#E5007D";
        if (kind === "tram") return "#7A4E9E";
        if (kind === "ferry") return "#00A9CE";
        return "#005AA0";
    }

    function routeForLine(line) {
        const kind = modeKind(line && line.transport_mode);
        const name = String((line && (line.designation || line.name)) || "").trim();
        if (!name) return null;
        const id = ROUTE_BY_KIND_NAME.get(kind + "|" + name);
        const r = id ? D.routes[id] : null;
        return {
            id: id || name,
            name,
            color: r ? r[1] : kindColor(kind, name),
            kind: r ? r[2] : kind,
        };
    }

    function stationOf(code) {
        const s = D.stations[String(code)];
        return s ? {
            Code: String(code), Name: s[0], Lat: s[1], Lon: s[2],
            Lines: (s[3] || []).slice(),
        } : null;
    }

    function slStopName(stopId) {
        const id = String(stopId || "");
        const s = D.stops[id];
        if (s) return s[0];
        const parent = D.platform[id] || id;
        const st = D.stations[parent];
        return st ? st[0] : id;
    }

    function stopRoutes(stopId) {
        const s = D.stops[String(stopId)];
        return s ? (s[3] || []).slice() : [];
    }

    function slNearbyStops(lat, lon, radius) {
        const out = [];
        const meters = Number(radius) || 300;
        for (const [id, s] of Object.entries(D.stops || {})) {
            const d = distance(lat, lon, s[1], s[2], "f") * 0.3048;
            if (d > meters) continue;
            out.push({ StopID: id, Name: s[0], Lat: s[1], Lon: s[2], Routes: (s[3] || []).slice(), dist: d });
        }
        out.sort((a, b) => a.dist - b.dist);
        return out.slice(0, 100).map(({ dist, ...row }) => row);
    }

    function allStops() {
        return Object.entries(D.stops || {}).map(([id, s]) => ({
            StopID: id, Name: s[0], Lat: s[1], Lon: s[2], Routes: (s[3] || []).slice(),
        }));
    }

    async function loadDepartures(siteId) {
        const key = String(siteId);
        if (!key || key === "null") return [];
        const hit = depCache.get(key);
        if (hit && Date.now() - hit.at < DEP_TTL_MS) return hit.rows;
        if (depInflight.has(key)) return depInflight.get(key);
        const load = Likestop.http.get({
            url: BASE + "sites/" + encodeURIComponent(key) + "/departures",
            timeoutMs: 15000,
            memoize: false,
        }).then(({ data, error }) => {
            if (error) throw error;
            const rows = (data && data.departures) || [];
            depCache.set(key, { at: Date.now(), rows });
            return rows;
        }).finally(() => depInflight.delete(key));
        depInflight.set(key, load);
        return load;
    }

    async function loadArlanda() {
        if (arlandaCache.data && Date.now() - arlandaCache.at < DEP_TTL_MS)
            return arlandaCache.data;
        if (arlandaInflight) return arlandaInflight;
        arlandaInflight = Likestop.http.get({
            url: ARLANDA_BASE + "plan-your-journey",
            timeoutMs: 12000,
            memoize: false,
        }).then(({ data, error }) => {
            if (error) {
                if (error.status === 502 || error.status === 503) error.stale = true;
                throw error;
            }
            arlandaCache.at = Date.now();
            arlandaCache.data = data || {};
            return arlandaCache.data;
        }).finally(() => { arlandaInflight = null; });
        return arlandaInflight;
    }

    function arlandaPredictions(data, code, now) {
        let list = null;
        let heads = "";
        let offset = 0;
        if (code === ARLANDA_STOCKHOLM) {
            list = (data && data.stockholmToArlanda) || [];
            heads = "Arlanda";
        } else if (code === ARLANDA_SOUTH || code === ARLANDA_NORTH) {
            list = (data && data.arlandaToStockholm) || [];
            heads = "Stockholm";
            if (code === ARLANDA_NORTH) offset = 60000;
        }
        if (!list) return [];
        const out = [];
        for (const dep of list) {
            const at = parseLocalTime(dep.departure) + offset;
            if (!Number.isFinite(at) || at < now - 60000) continue;
            const min = Math.max(0, Math.round((at - now) / 60000));
            out.push({
                min, at,
                route: "Arlanda Express",
                routeRef: ARLANDA_ROUTE,
                dir: heads,
                heads,
                dirNum: "",
                vehicle: null,
                trip: `arlanda-${dep.departure}`,
                status: min === 0 ? "Arriving" : "",
                etaAt: at,
                observedAt: now,
                toCode: code === ARLANDA_STOCKHOLM ? ARLANDA_NORTH : ARLANDA_STOCKHOLM,
            });
        }
        return out.sort((a, b) => a.min - b.min || a.route.localeCompare(b.route));
    }

    function normName(value) {
        return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    }

    function terminatesAt(dep, route, code, kind) {
        const dest = normName(dep.destination || dep.direction);
        const name = normName(kind === "bus"
            ? (D.stops[String(code)] || [])[0]
            : (D.stations[String(code)] || [])[0]);
        if (dest && name && dest === name) return true;
        const patterns = (D.patterns || {})[route.id] || [];
        const heads = dest;
        const candidates = heads
            ? patterns.filter(p => normName(p[1]) === heads)
            : patterns;
        for (const pattern of candidates.length ? candidates : patterns) {
            const ids = pattern[2] || [];
            if (ids.length && ids[ids.length - 1] === String(code)) return true;
        }
        return false;
    }

    function prediction(dep, route, now) {
        const at = parseLocalTime(dep.expected || dep.scheduled);
        if (!Number.isFinite(at) || at < now - 60000) return null;
        const heads = String(dep.destination || dep.direction || "").trim();
        const min = Math.max(0, Math.round((at - now) / 60000));
        const arriving = dep.state === "ATSTOP" || dep.display === "Nu" || min === 0;
        return {
            min,
            at,
            route: route.name,
            routeRef: route.kind === "bus" ? route.name : route.id,
            dir: heads,
            heads,
            dirNum: "",
            vehicle: null,
            trip: dep.journey && dep.journey.id != null ? String(dep.journey.id) : null,
            status: arriving ? "Arriving" : "",
            etaAt: at,
            observedAt: now,
        };
    }

    async function metroLive(codes) {
        const list = [...new Set((codes || []).map(String).filter(Boolean))];
        const out = {};
        for (const code of list) out[code] = [];
        if (!list.length) return out;

        const bySite = new Map();
        for (const code of list) {
            const site = siteForStation(code);
            if (site == null) continue;
            if (!bySite.has(String(site))) bySite.set(String(site), []);
            bySite.get(String(site)).push(code);
        }
        const now = Date.now();
        await Promise.all([...bySite.keys()].map(async site => {
            let rows;
            try {
                rows = await loadDepartures(site);
            } catch (e) {
                return;
            }
            for (const code of bySite.get(site)) {
                const station = stationOf(code);
                const lines = new Set((station && station.Lines) || []);
                const seen = new Set();
                for (const dep of rows) {
                    const route = routeForLine(dep.line);
                    if (!route || route.kind === "bus" || route.kind === "taxi") continue;
                    if (lines.size && !lines.has(route.id)) continue;
                    if (terminatesAt(dep, route, code, "rail")) continue;
                    const pred = prediction(dep, route, now);
                    if (!pred) continue;
                    const key = pred.routeRef + "|" + (pred.trip || pred.heads);
                    if (seen.has(key)) continue;
                    seen.add(key);
                    out[code].push(pred);
                }
                out[code].sort((a, b) => a.min - b.min || a.route.localeCompare(b.route));
            }
        }));

        if (list.some(code => ARLANDA_STATIONS.has(code))) {
            try {
                const data = await loadArlanda();
                for (const code of list) {
                    if (!ARLANDA_STATIONS.has(code)) continue;
                    out[code].push(...arlandaPredictions(data, code, now));
                    out[code].sort((a, b) => a.min - b.min || a.route.localeCompare(b.route));
                }
            } catch (e) {
                if (list.every(code => ARLANDA_STATIONS.has(code))) throw e;
            }
        }
        return out;
    }

    async function departures(stopIds) {
        const ids = [...new Set((stopIds || []).map(String).filter(Boolean))];
        const out = new Map(ids.map(id => [id, { name: slStopName(id), predictions: [] }]));
        if (!ids.length) return out;

        const bySite = new Map();
        for (const id of ids) {
            const site = siteForStop(id);
            if (site == null) continue;
            if (!bySite.has(String(site))) bySite.set(String(site), []);
            bySite.get(String(site)).push(id);
        }
        const now = Date.now();
        await Promise.all([...bySite.keys()].map(async site => {
            let rows;
            try {
                rows = await loadDepartures(site);
            } catch (e) {
                return;
            }
            for (const id of bySite.get(site)) {
                const served = new Set(stopRoutes(id));
                const seen = new Set();
                for (const dep of rows) {
                    const route = routeForLine(dep.line);
                    if (!route || route.kind !== "bus" || !served.has(route.name)) continue;
                    if (terminatesAt(dep, route, id, "bus")) continue;
                    const pred = prediction(dep, route, now);
                    if (!pred) continue;
                    const key = pred.routeRef + "|" + (pred.trip || pred.heads);
                    if (seen.has(key)) continue;
                    seen.add(key);
                    out.get(id).predictions.push(pred);
                }
                out.get(id).predictions.sort((a, b) => a.min - b.min || a.route.localeCompare(b.route));
            }
        }));
        return out;
    }

    function stopInfo(id) {
        const s = D.stops[String(id)];
        if (s) return { id: String(id), name: s[0], lat: s[1], lon: s[2] };
        const st = D.stations[String(id)];
        if (st) return { id: String(id), name: st[0], lat: st[1], lon: st[2] };
        return { id: String(id), name: String(id) };
    }

    function routeDetails(routeId) {
        const id = (routeOf(routeId) || {}).id || String(routeId || "");
        const list = (D.patterns || {})[id] || [];
        if (!list.length) return null;
        const route = routeOf(id);
        return {
            route: id,
            name: route ? route.name : id,
            directions: list.map(([dirNum, heads, ids]) => {
                const stops = ids.map(stopInfo);
                return {
                    route: id,
                    dirNum: String(dirNum || ""),
                    heads,
                    dirText: heads,
                    stops,
                    byId: Object.fromEntries(stops.map(s => [s.id, s])),
                };
            }),
        };
    }

    async function metroPath(from, to, line) {
        const id = (routeOf(line) || {}).id || String(line || "");
        const a = String(from || ""), b = String(to || "");
        if (!a || !b || a === b) return [];
        for (const [, , ids] of (D.patterns || {})[id] || []) {
            const i = ids.indexOf(a), j = ids.indexOf(b);
            if (i < 0 || j < 0 || i === j) continue;
            const lo = Math.min(i, j), hi = Math.max(i, j);
            let path = ids.slice(lo, hi + 1);
            if (i > j) path = path.slice().reverse();
            return path.map(code => {
                const st = D.stations[code];
                return { StationCode: code, StationName: st ? st[0] : code };
            });
        }
        return [];
    }

    function metroStations() {
        return Object.keys(D.stations || {}).map(stationOf).filter(Boolean);
    }

    function metroRoutes() {
        const map = {};
        for (const [id, r] of Object.entries(D.routes || {})) {
            if (r[2] === "bus") continue;
            map[id] = { name: r[0], color: r[1] };
        }
        return map;
    }

    function busRouteDirectory() {
        const seen = new Set();
        return Object.entries(D.routes || {})
            .filter(([, r]) => r[2] === "bus")
            .map(([, r]) => ({ id: r[0], name: r[0], desc: r[0], color: r[1] }))
            .filter(r => r.id && !seen.has(r.id) && seen.add(r.id))
            .sort((a, b) => a.id.localeCompare(b.id, "sv", { numeric: true }));
    }

    function connections(kind, id) {
        const out = { bus: [], metro: [], places: {} };
        const key = String(id || "");
        if (kind === "bus") {
            const routes = stopRoutes(key);
            out.bus = routes;
            for (const route of routes)
                out.places["bus:" + route.toUpperCase()] = { stopId: key, name: slStopName(key) };
        } else {
            const st = stationOf(key);
            if (st) {
                out.metro = st.Lines.slice();
                for (const line of st.Lines)
                    out.places["metro:" + line.toUpperCase()] = { stopId: st.Code, name: st.Name };
            }
        }
        return out;
    }

    function place(id) {
        const st = stationOf(id);
        if (st) return { id: st.Code, name: st.Name, lat: st.Lat, lon: st.Lon };
        const s = D.stops[String(id)];
        return s ? { id: String(id), name: s[0], lat: s[1], lon: s[2] } : null;
    }

    function resetCaches() {
        depCache.clear();
        depInflight.clear();
        arlandaCache.at = 0;
        arlandaCache.data = null;
        arlandaInflight = null;
    }

    Likestop.registerCity({
        id: "stockholm",
        name: "Stockholm",
        agency: "SL",
        locale: "sv-SE",
        timezone: "Europe/Stockholm",
        center: { lat: 59.3310, lon: 18.0580 },
        metroCenter: { lat: 59.33212, lon: 18.062138 },
        nearbyLabel: "Stockholm",
        nearbyByDefault: true,
        defaultStopId: "9022001010291001",
        storageKey: "stockholm",
        units: "metric",
        defaults: {
            likes: {
                kind: "metro", id: "9021001001051000",
                name: "T-Centralen", route: "9011001001000000",
            },
            airport: {
                bus: [],
                metro: [
                    { id: ARLANDA_SOUTH, name: "Arlanda South (T2/T3/T4)", route: ARLANDA_ROUTE },
                    { id: ARLANDA_NORTH, name: "Arlanda North (T5)", route: ARLANDA_ROUTE },
                ],
            },
            home: [
                { kind: "metro", id: "9021001005011000", name: "Stockholms central", route: "9011001004000000" },
            ],
            work: [
                { kind: "metro", id: "9021001004303000", name: "Kungsträdgården", route: "9011001000700000" },
                { kind: "metro", id: "9021001003031000", name: "Kungsträdgården", route: "9011001001000000" },
            ],
        },
        labels: {
            nextBus: "Next bus", nextTrain: "Next train",
            stop: "stop", station: "station", towards: "towards",
            platform: "Platform", railSection: "Rail", commuterSection: "Commuter rail",
            railNoun: "train",
        },
        capabilities: {
            commuter: true,
            bus: true,
            batchDepartures: true,
            scheduleFallback: false,
            patterns: true,
            rail: true,
            railPath: true,
            metroRoutes: true,
            metroGtfs: false,
            vehicles: false,
            routeColorsFromDirectory: false,
            routeStopsOnDemand: false,
            patternFallback: true,
            stopSearch: true,
            preloadBookmarks: false,
        },
        provider: {
            http: async () => ({ data: null, error: new Error("SL uses the Transport API") }),
            nearbyStops: slNearbyStops, allStops, departures,
            stopSchedule: async () => [],
            routeDetails,
            metroStations, metroRoutes, metroLive,
            metroPath,
            busRouteDirectory, connections, connectionsReady: () => true,
            resetCaches, place,
        },
        theme: {
            icons: "stockholm",
            cssVars: {
                "--city-accent": "#005AA0",
                "--badge-radius": "4px",
                "--hero-bus-bg": "#e6eef7",
                "--hero-bus-color": "#0b2a4a",
                "--hero-metro-bg": "#dce9f5",
                "--hero-metro-color": "#0b2a4a",
            },
            routeColor: slRouteColor,
            routeTextColor: ref => textOn(slRouteColor(ref)),
            badgeClass: () => "",
            metroColor: ref => slRouteColor(ref),
            metroName: ref => routeName(ref),
            isCommuter,
            metroLineIds: () => Object.keys(D.routes || {}).filter(id => D.routes[id][2] !== "bus"),
        },
    });
})();
