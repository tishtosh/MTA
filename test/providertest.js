// Provider contract tests: endpoint selection + normalization for DC,
// Boston, and London without a DOM. The page modules are classic scripts,
// so they can be evaluated together in a VM.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const MODULES = [
  "js/core/http.js", "js/core/config.js", "js/cities/index.js", "js/cities/dc.js",
  "js/cities/boston.js", "js/cities/london.js", "js/ui/icons.js",
];
const source = MODULES.map(m => fs.readFileSync(path.join(ROOT, m), "utf8")).join("\n;\n");

let calls = [];
const responses = [];
const sandbox = {
  console, JSON, Date, Number, String, Boolean, Math, Object, Array,
  Set, Map, Promise, Symbol, RegExp, Error, TypeError, parseInt, parseFloat,
  URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
  location: { search: "" },
  document: { cookie: "" },
  fetch: async (url) => {
    calls.push(String(url));
    const hit = responses.find(r => r.match(String(url)));
    if (!hit) throw new Error("unstubbed URL: " + url);
    return { ok: true, status: 200, json: async () => hit.body };
  },
  allStopsName: id => ({ "17091": "Boston Logan Airport Terminal A",
    "940GZZLUOXC": "Oxford Circus Underground Station" }[String(id)] || ""),
  TOPOLOGY_TTL_MS: 86400000,
  metroStationsCache: [],
  readCache: () => null,
  writeCache: () => {},
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: "providers.js" });

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name + (extra ? "  " + extra : "")); }
  else { fail++; console.log("FAIL " + name + (extra ? "  " + extra : "")); }
}
const cities = sandbox.Likestop.cities;

check("registry has dc, boston, london",
  !!cities.dc && !!cities.boston && !!cities.london);
check("london is keyless by default", !!cities.london.keyOptional);

// ── Boston: one batched predictions request ─────────────────────────
responses.push({
  match: u => u.includes("/predictions") && u.includes("filter%5Bstop%5D=17091"),
  body: {
    data: [{
      id: "p1",
      attributes: {
        arrival_time: new Date(Date.now() + 4 * 60000).toISOString(),
        departure_time: new Date(Date.now() + 4 * 60000).toISOString(),
        direction_id: 0,
      },
      relationships: {
        route: { data: { id: "741" } },
        trip: { data: { id: "t1" } },
        stop: { data: { id: "17091" } },
      },
    }],
    included: [
      { type: "route", id: "741", attributes: { short_name: "SL1", direction_destinations: ["Logan Airport"] } },
      { type: "trip", id: "t1", attributes: { headsign: "Logan Airport" } },
      { type: "stop", id: "17091", attributes: { name: "Boston Logan Airport Terminal A" } },
    ],
  },
});

(async () => {
  const bos = cities.boston.provider;
  const dep = await bos.departures(["17091"]);
  const row = (dep.get("17091") || {}).predictions || [];
  check("boston: batched departures returns SL1", dep.has("17091") && row.length === 1 && row[0].route === "SL1");
  check("boston: headsign + minutes normalized", row[0] && row[0].heads === "Logan Airport" && row[0].min === 4);
  check("boston: one request for the stop cluster",
    calls.filter(u => u.includes("/predictions")).length === 1);

  // ── London: per-station arrivals, absolute time + dedupe ─────────
  const now = Date.now();
  responses.push({
    match: u => u.includes("/StopPoint/940GZZLUOXC/Arrivals"),
    body: [{
      lineId: "victoria", lineName: "Victoria", modeName: "tube",
      direction: "inbound", destinationName: "Brixton",
      expectedArrival: new Date(now + 3 * 60000).toISOString(),
      timeToStation: 180, vehicleId: "v1", stationName: "Oxford Circus",
    }, {
      lineId: "victoria", lineName: "Victoria", modeName: "tube",
      direction: "inbound", destinationName: "Brixton",
      expectedArrival: new Date(now + 3 * 60000).toISOString(),
      timeToStation: 180, vehicleId: "v1", stationName: "Oxford Circus",
    }, {
      // Destination is a different station: kept.
      lineId: "central", lineName: "Central", modeName: "tube",
      direction: "outbound", destinationName: "Epping",
      destinationNaptanId: "940GZZLUEPG",
      expectedArrival: new Date(now + 6 * 60000).toISOString(),
      timeToStation: 360, vehicleId: "v3", stationName: "Oxford Circus",
    }, {
      // Terminates at Oxford Circus: nobody boards it, so the board must not
      // show it (this is the London bug the other providers already avoid).
      lineId: "piccadilly", lineName: "Piccadilly", modeName: "tube",
      direction: "inbound", destinationName: "Oxford Circus",
      destinationNaptanId: "940GZZLUOXC",
      expectedArrival: new Date(now + 2 * 60000).toISOString(),
      timeToStation: 120, vehicleId: "v2", stationName: "Oxford Circus",
    }],
  });
  const lon = cities.london.provider;
  const ldep = await lon.departures(["940GZZLUOXC"]);
  const lrow = (ldep.get("940GZZLUOXC") || {}).predictions || [];
  check("london: arrivals normalized to Victoria",
    lrow.some(p => p.route === "Victoria") && lrow.length === 2);
  check("london: terminating arrival (destination = this station) dropped",
    lrow.every(p => p.heads !== "Oxford Circus"));
  const lrail = await lon.metroLive(["940GZZLUOXC"]);
  const lrailRows = lrail["940GZZLUOXC"] || [];
  check("london rail: terminating arrival dropped from the Metro feed too",
    lrailRows.length === 3 && lrailRows.every(p => p.heads !== "Oxford Circus"));
  check("london: absolute ETA + headsign", lrow[0] && lrow[0].at > now && lrow[0].heads === "Brixton");
  check("london: app_key omitted when no key", calls.every(u => !u.includes("app_key=")));

  // ── London: ordered pattern from Route/Sequence ──────────────────
  responses.push({
    match: u => u.includes("/Line/victoria/Route/Sequence/all"),
    body: { stopPointSequences: [{
      direction: "inbound", name: "Brixton",
      stopPoint: [
        { naptanId: "940GZZLUOXC", name: "Oxford Circus", lat: 51.515, lon: -0.141 },
        { naptanId: "940GZZLUGPK", name: "Green Park", lat: 51.506, lon: -0.142 },
      ],
    }] },
  });
  const details = await lon.routeDetails("victoria");
  check("london: pattern has both stops",
    details && details.directions.length === 1 && details.directions[0].stops.length === 2);
  check("london: pattern terminal is the headsign",
    details && details.directions[0].heads === "Green Park");

  // ── London: segmented branches resolve through the stop graph ────
  responses.push({
    match: u => u.includes("/Line/testline/Route/Sequence/all"),
    body: { stopPointSequences: [
      { direction: "inbound", stopPoint: [
        { id: "A", name: "A" }, { id: "B", name: "B" }, { id: "C", name: "C" },
      ] },
      { direction: "inbound", stopPoint: [
        { id: "C", name: "C" }, { id: "D", name: "D" },
      ] },
    ] },
  });
  const branch = await lon.metroPath("A", "D", "testline");
  check("london: branch segments stitch into one path",
    branch.length === 4 && branch[0].StationCode === "A" && branch[3].StationCode === "D");

  // ── London: connection classification + place metadata ──────────
  responses.push({
    match: u => u.includes("/StopPoint/490000173RC"),
    body: {
      naptanId: "490000173RC", commonName: "Oxford Circus Station",
      modes: ["bus"],
      lines: [{ id: "12", name: "12" }, { id: "n15", name: "N15" }],
    },
  });
  const busStopConn = await lon.connections("bus", "490000173RC");
  check("london: bus stop lines classify as bus",
    busStopConn.bus.includes("12") && busStopConn.bus.includes("N15") &&
    busStopConn.metro.length === 0);
  check("london: bus connection carries its stop",
    busStopConn.places["bus:12"] && busStopConn.places["bus:12"].stopId === "490000173RC");

  responses.push({
    match: u => u.includes("/StopPoint/910GHTRWAPT"),
    body: {
      naptanId: "910GHTRWAPT", commonName: "Heathrow Terminals 2 & 3 Rail Station",
      modes: ["elizabeth-line"],
      lines: [{ id: "elizabeth", name: "Elizabeth line" }, { id: "105", name: "105" }],
    },
  });
  const railConn = await lon.connections("metro", "910GHTRWAPT");
  check("london: rail station keeps the line, not the bus",
    railConn.metro.includes("elizabeth") && railConn.bus.includes("105"));
  check("london: rail connection carries its station",
    railConn.places["metro:ELIZABETH"].stopId === "910GHTRWAPT");

  // ── Theme + icons ────────────────────────────────────────────────
  check("london: Victoria line color", cities.london.theme.metroColor("victoria") === "#039BE5");
  check("london: Piccadilly line color", cities.london.theme.metroColor("piccadilly") === "#0019A8");
  check("london: Elizabeth line color", cities.london.theme.metroColor("elizabeth") === "#60399E");
  check("london: Central line color", cities.london.theme.metroColor("central") === "#DC241F");
  check("london: District line color", cities.london.theme.metroColor("district") === "#007D32");
  check("london: Overground color", cities.london.theme.metroColor("overground") === "#FA7B05");
  check("london: DLR color", cities.london.theme.metroColor("dlr") === "#00AFAD");
  check("london: bus badge is TfL red", cities.london.theme.routeColor("38") === "#DC241F");
  check("boston: badge class", cities.boston.theme.badgeClass().includes("boston-bus"));
  check("dc: metro color", cities.dc.theme.metroColor("RD") === "#c62828");

  const iconL = sandbox.Likestop.icons.html("london", "subway");
  const iconB = sandbox.Likestop.icons.html("boston", "subway");
  const iconD = sandbox.Likestop.icons.html("dc", "bus");
  check("london icon is a roundel SVG", iconL.includes("<svg") && iconL.includes("<circle"));
  check("boston icon uses the T", iconB.includes(">T<"));
  check("dc bus icon is standalone SVG", iconD.includes("<svg") && !iconD.includes("fa-"));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
