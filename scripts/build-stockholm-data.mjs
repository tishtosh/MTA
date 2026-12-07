"use strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const OUT = path.join(ROOT, "js", "cities", "stockholm-data.js");
const MOBILITY_URL = "https://files.mobilitydatabase.org/mdb-3237/latest.zip";
const TRAFIKLAB_URL = "https://opendata.samtrafiken.se/gtfs/sl/sl.zip";

function readZip(buf) {
    let eocd = buf.length - 22;
    while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
    if (eocd < 0) throw new Error("not a zip: no end-of-central-directory");
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    const entries = new Map();
    for (let i = 0; i < count; i++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("corrupt central directory");
        const method = buf.readUInt16LE(p + 10);
        const compSize = buf.readUInt32LE(p + 20);
        const nameLen = buf.readUInt16LE(p + 28);
        const extraLen = buf.readUInt16LE(p + 30);
        const commentLen = buf.readUInt16LE(p + 32);
        const localOff = buf.readUInt32LE(p + 42);
        const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
        entries.set(name, { method, compSize, localOff });
        p += 46 + nameLen + extraLen + commentLen;
    }
    return {
        read(name) {
            const e = entries.get(name);
            if (!e) return null;
            const nameLen = buf.readUInt16LE(e.localOff + 26);
            const extraLen = buf.readUInt16LE(e.localOff + 28);
            const start = e.localOff + 30 + nameLen + extraLen;
            const raw = buf.subarray(start, start + e.compSize);
            return e.method === 0 ? raw : zlib.inflateRawSync(raw);
        },
    };
}

function parseCsv(text) {
    const rows = [];
    let row = [], field = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"') {
                if (text[i + 1] === '"') { field += '"'; i++; }
                else quoted = false;
            } else field += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ",") { row.push(field); field = ""; }
        else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
        else if (ch !== "\r") field += ch;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    return rows;
}

function table(text) {
    const rows = parseCsv(text.replace(/^\uFEFF/, ""));
    const head = rows.shift() || [];
    return rows.filter(r => r.length === head.length).map(r => {
        const o = {};
        head.forEach((h, i) => { o[h.trim()] = r[i]; });
        return o;
    });
}

function kindOf(type) {
    if (type === "401") return "metro";
    if (type === "100") return "commuter";
    if (type === "900") return "tram";
    if (type === "1000") return "ferry";
    return "bus";
}

function colorOf(name, kind) {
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

function routeOrder(a, b) {
    const an = parseInt(a, 10), bn = parseInt(b, 10);
    if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
    return a.localeCompare(b, "sv", { numeric: true });
}

async function download(url) {
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return Buffer.from(await res.arrayBuffer());
}

async function main() {
    const arg = process.argv[2];
    const key = process.env.TRAFIKLAB_API_KEY || "";
    const url = arg || process.env.STOCKHOLM_GTFS_URL ||
        (key ? `${TRAFIKLAB_URL}?key=${encodeURIComponent(key)}` : MOBILITY_URL);
    const buf = arg ? fs.readFileSync(path.resolve(arg)) : await download(url);
    const zip = readZip(buf);
    const read = name => {
        const b = zip.read(name);
        if (!b) throw new Error("missing zip entry " + name);
        return b.toString("utf8");
    };

    const routes = table(read("routes.txt"));
    const stops = table(read("stops.txt"));
    const trips = table(read("trips.txt"));

    const routeById = new Map();
    const routeOut = {};
    for (const r of routes) {
        const id = String(r.route_id || "");
        if (!id) continue;
        const kind = kindOf(String(r.route_type || ""));
        const name = String(r.route_short_name || r.route_long_name || id).trim() || id;
        const color = colorOf(name, kind);
        routeById.set(id, { id, name, kind, color });
        routeOut[id] = [name, color, kind];
    }

    const tripMeta = new Map();
    for (const t of trips) {
        const id = String(t.trip_id || "");
        if (!id) continue;
        tripMeta.set(id, {
            route: String(t.route_id || ""),
            dir: String(t.direction_id || ""),
            heads: String(t.trip_headsign || "").trim(),
        });
    }

    const stopsById = new Map();
    const platform = {};
    for (const s of stops) {
        const id = String(s.stop_id || "");
        if (!id) continue;
        const lat = Number(s.stop_lat), lon = Number(s.stop_lon);
        stopsById.set(id, {
            id, name: String(s.stop_name || "").trim() || id,
            lat: Number.isFinite(lat) ? lat : null,
            lon: Number.isFinite(lon) ? lon : null,
            type: String(s.location_type || "0"),
            parent: String(s.parent_station || ""),
        });
        platform[id] = String(s.parent_station || id);
    }

    const busLines = new Map();
    const railLines = new Map();
    const rawPatterns = [];
    let curTrip = "";
    let curStops = [];
    const flushTrip = () => {
        if (!curTrip || curStops.length < 2) return;
        const meta = tripMeta.get(curTrip);
        if (!meta) return;
        rawPatterns.push({
            route: meta.route, dir: meta.dir, heads: meta.heads,
            stops: curStops.slice(),
        });
    };
    const text = read("stop_times.txt");
    let lineStart = 0;
    const len = text.length;
    let first = true;
    for (let i = 0; i <= len; i++) {
        if (i !== len && text.charCodeAt(i) !== 10) continue;
        let line = text.slice(lineStart, i);
        lineStart = i + 1;
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (first) { first = false; continue; }
        if (!line) continue;
        const cols = line.split(",");
        const tripId = cols[0], stopId = cols[3];
        if (!tripId || !stopId) continue;
        if (tripId !== curTrip) {
            flushTrip();
            curTrip = tripId;
            curStops = [];
        }
        if (curStops[curStops.length - 1] !== stopId) curStops.push(stopId);
        const meta = tripMeta.get(tripId);
        const route = meta && routeById.get(meta.route);
        if (!route) continue;
        if (route.kind === "bus") {
            let set = busLines.get(stopId);
            if (!set) busLines.set(stopId, set = new Set());
            set.add(route.name);
        } else {
            const station = platform[stopId] || stopId;
            let set = railLines.get(station);
            if (!set) railLines.set(station, set = new Set());
            set.add(route.id);
        }
    }
    flushTrip();

    const stopOut = {};
    for (const [id, set] of busLines) {
        const s = stopsById.get(id);
        if (!s || s.lat == null || s.lon == null) continue;
        stopOut[id] = [s.name, s.lat, s.lon, [...set].sort(routeOrder)];
    }

    const rawStations = [];
    for (const [id, set] of railLines) {
        const s = stopsById.get(id);
        if (!s || s.lat == null || s.lon == null) continue;
        rawStations.push({ id, name: s.name, lat: s.lat, lon: s.lon, lines: [...set] });
    }

    function distanceFt(a, b) {
        const R = 20902231;
        const toRad = d => d * Math.PI / 180;
        const dLat = toRad(b.lat - a.lat);
        const dLon = toRad(b.lon - a.lon) * Math.cos(toRad((a.lat + b.lat) / 2));
        return Math.sqrt(dLat * dLat + dLon * dLon) * R;
    }

    const groups = [];
    for (const station of rawStations) {
        const key = station.name.toLowerCase().replace(/\s+/g, " ").trim();
        let group = groups.find(g => g.key === key &&
            distanceFt(g.anchor, station) < 500);
        if (!group) {
            group = { key, anchor: station, members: [] };
            groups.push(group);
        }
        group.members.push(station);
    }

    const stationOut = {};
    const canonicalOf = {};
    for (const group of groups) {
        const canonical = group.members.slice().sort((a, b) =>
            b.lines.length - a.lines.length || a.id.localeCompare(b.id))[0];
        const lines = new Set();
        for (const member of group.members) {
            for (const line of member.lines) lines.add(line);
            canonicalOf[member.id] = canonical.id;
        }
        stationOut[canonical.id] = [
            canonical.name, canonical.lat, canonical.lon, [...lines].sort(routeOrder),
        ];
    }
    for (const stopId of Object.keys(platform)) {
        const parent = platform[stopId];
        platform[stopId] = canonicalOf[parent] || parent;
    }

    const patternsOut = {};
    const seenPattern = new Map();
    for (const raw of rawPatterns) {
        const route = routeById.get(raw.route);
        if (!route) continue;
        const ids = [];
        for (const stopId of raw.stops) {
            const id = route.kind === "bus"
                ? stopId
                : (canonicalOf[platform[stopId] || stopId] || platform[stopId] || stopId);
            if (route.kind === "bus" ? !stopOut[id] : !stationOut[id]) continue;
            if (ids[ids.length - 1] !== id) ids.push(id);
        }
        if (ids.length < 2) continue;
        const lastId = ids[ids.length - 1];
        const heads = raw.heads ||
            (route.kind === "bus" ? stopOut[lastId] && stopOut[lastId][0]
                                  : stationOut[lastId] && stationOut[lastId][0]) || "";
        const key = `${raw.dir}|${heads}|${ids.join(",")}`;
        let seen = seenPattern.get(route.id);
        if (!seen) seenPattern.set(route.id, seen = new Set());
        if (seen.has(key)) continue;
        seen.add(key);
        (patternsOut[route.id] || (patternsOut[route.id] = []))
            .push([raw.dir, heads, ids]);
    }
    for (const list of Object.values(patternsOut))
        list.sort((a, b) => b[2].length - a[2].length);

    const out = {
        built: new Date().toISOString().slice(0, 10),
        source: "SL GTFS Regional (Trafiklab / Samtrafiken)",
        routes: routeOut,
        stations: stationOut,
        stops: stopOut,
        platform,
        patterns: patternsOut,
    };

    const js = "// Generated by scripts/build-stockholm-data.mjs — do not edit by hand.\n"
        + "// Source: " + out.source + " (" + out.built + ").\n"
        + "window.LIKESTOP_STOCKHOLM_DATA = " + JSON.stringify(out) + ";\n";
    fs.writeFileSync(OUT, js);
    const kb = (Buffer.byteLength(js) / 1024).toFixed(1);
    const patternCount = Object.values(patternsOut).reduce((n, l) => n + l.length, 0);
    console.log(`wrote ${path.relative(ROOT, OUT)} — ${Object.keys(stationOut).length} stations, `
        + `${Object.keys(stopOut).length} bus stops, ${Object.keys(routeOut).length} routes, `
        + `${patternCount} patterns, ${kb} KB`);
}

main().catch(e => { console.error(e); process.exit(1); });
