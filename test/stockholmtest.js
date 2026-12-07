// Stockholm adapter: static SL data + SL Transport departures.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const MODULES = [
  "js/core/http.js", "js/core/gtfsrt.js", "js/core/config.js",
  "js/cities/index.js", "js/cities/dc.js", "js/cities/boston.js",
  "js/cities/london.js", "js/cities/stockholm-data.js",
  "js/cities/stockholm-sites.js", "js/cities/stockholm.js", "js/ui/icons.js",
];
const source = MODULES.map(m => fs.readFileSync(path.join(ROOT, m), "utf8")).join("\n;\n");

const metroStation = "9021001001051000";
const metroPlatform = "9022001001051001";
const busStop = "9022001010291001";
const busLast = "9022001010028003";

let calls = [];
let bodies = {};
const sandbox = {
  console, JSON, Date, Number, String, Boolean, Math, Object, Array, Set, Map,
  Promise, Symbol, RegExp, Error, TypeError, parseInt, parseFloat,
  URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
  TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, Buffer,
  location: { search: "" },
  document: { cookie: "" },
  fetch: async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("/v1/arlanda/plan-your-journey"))
      return { ok: true, status: 200, json: async () => bodies.arlanda };
    const key = Object.keys(bodies).find(site => u.includes(`/v1/sl/sites/${site}/departures`));
    if (!key) throw new Error("unstubbed URL: " + u);
    return { ok: true, status: 200, json: async () => bodies[key] };
  },
  distance(lat1, lon1, lat2, lon2, unit) {
    if (lat1 === lat2 && lon1 === lon2) return 0;
    const radlat1 = Math.PI * lat1 / 180;
    const radlat2 = Math.PI * lat2 / 180;
    const radtheta = Math.PI * (lon1 - lon2) / 180;
    let d = Math.sin(radlat1) * Math.sin(radlat2) +
      Math.cos(radlat1) * Math.cos(radlat2) * Math.cos(radtheta);
    d = Math.acos(Math.max(-1, Math.min(1, d))) * 180 / Math.PI * 60 * 1.1515;
    if (unit === "K") return Math.trunc(d * 1.609344 * 10) / 10;
    if (unit === "f") return Math.trunc(d * 5280);
    return Math.trunc(d * 10) / 10;
  },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: "stockholm-modules.js" });

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name + (extra ? "  " + extra : "")); }
  else { fail++; console.log("FAIL " + name + (extra ? "  " + extra : "")); }
}

const city = sandbox.Likestop.cities.stockholm;
const D = sandbox.window.LIKESTOP_STOCKHOLM_DATA;
const S = sandbox.window.LIKESTOP_STOCKHOLM_SITES;
const baseOf = id => String(Math.floor(Number(id) / 1000) * 1000);
const metroSite = S.stopSite[baseOf(metroPlatform)];
const busSite = S.stopSite[baseOf(busStop)];

check("stockholm: registry entry", !!city && city.name === "Stockholm");
check("stockholm: static stations", Object.keys(D.stations).length > 400);
check("stockholm: static bus stops", Object.keys(D.stops).length > 5000);
check("stockholm: site mapping", metroSite != null && busSite != null);
check("stockholm: metro colour", city.theme.metroColor("9011001001000000") === "#0077C8");
check("stockholm: commuter flag", city.theme.isCommuter("9011001004000000") === true);
check("stockholm: bus colour", city.theme.routeColor("1") === "#005AA0");
check("stockholm: SL city mark", sandbox.Likestop.icons.html("stockholm", "subway").includes("SL"));

const now = Date.now();
const stockholmTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Stockholm", hour12: false,
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit",
});
const arlandaParts = Object.fromEntries(
  stockholmTime.formatToParts(new Date(now + 4 * 60000))
    .filter(p => p.type !== "literal").map(p => [p.type, p.value]));
const arlandaDate = `${arlandaParts.year}-${arlandaParts.month}-${arlandaParts.day}`;
const arlandaTime = `${arlandaParts.hour}:${arlandaParts.minute}`;
bodies = {
  arlanda: {
    stockholmToArlanda: [{
      departure: `${arlandaDate}T${arlandaTime}`,
      arrival: `${arlandaDate}T${arlandaTime}`,
    }],
    arlandaToStockholm: [{
      departure: `${arlandaDate}T${arlandaTime}`,
      arrival: `${arlandaDate}T${arlandaTime}`,
    }],
  },
  [metroSite]: {
    departures: [{
      destination: "Slussen", direction_code: 0, state: "EXPECTED",
      scheduled: new Date(now + 3 * 60000).toISOString(),
      expected: new Date(now + 3 * 60000).toISOString(),
      journey: { id: 111 },
      line: { designation: "10", transport_mode: "METRO" },
    }, {
      destination: "T-Centralen", direction_code: 0, state: "EXPECTED",
      scheduled: new Date(now + 60000).toISOString(),
      expected: new Date(now + 60000).toISOString(),
      journey: { id: 112 },
      line: { designation: "11", transport_mode: "METRO" },
    }],
  },
  [busSite]: {
    departures: [{
      destination: "Frihamnen", direction_code: 1, state: "EXPECTED",
      scheduled: new Date(now + 2 * 60000).toISOString(),
      expected: new Date(now + 2 * 60000).toISOString(),
      journey: { id: 222 },
      line: { designation: "65", transport_mode: "BUS" },
    }, {
      destination: "T-Centralen", direction_code: 1, state: "EXPECTED",
      scheduled: new Date(now + 60000).toISOString(),
      expected: new Date(now + 60000).toISOString(),
      journey: { id: 223 },
      line: { designation: "65", transport_mode: "BUS" },
    }, {
      destination: "Uppsala C", direction_code: 1, state: "EXPECTED",
      scheduled: new Date(now + 5 * 60000).toISOString(),
      expected: new Date(now + 5 * 60000).toISOString(),
      journey: { id: 224 },
      line: { designation: "40", transport_mode: "TRAIN" },
    }],
  },
};

(async () => {
  const near = city.provider.nearbyStops(59.331, 18.058, 1000);
  check("stockholm: nearby stops", near.length > 0 && near.every(s => s.Lat != null && s.Lon != null));
  const all = city.provider.allStops();
  check("stockholm: all stops", all.length > 5000);

  const live = await city.provider.metroLive([metroStation]);
  check("stockholm: metro live row", live[metroStation].length === 1);
  check("stockholm: terminating metro suppressed", live[metroStation].every(p => p.heads !== "T-Centralen"));
  const train = live[metroStation][0] || {};
  check("stockholm: metro route label", train.route === "10" && train.routeRef === "9011001001000000");
  check("stockholm: metro headsign", train.heads === "Slussen", train.heads);

  const bus = await city.provider.departures([busStop]);
  const busRow = (bus.get(busStop) || { predictions: [] }).predictions[0] || {};
  check("stockholm: terminating bus suppressed", (bus.get(busStop) || { predictions: [] }).predictions.every(p => p.heads !== "T-Centralen"));
  check("stockholm: bus departure", busRow.route === "65" && busRow.routeRef === "65");
  check("stockholm: bus headsign", busRow.heads === "Frihamnen", busRow.heads);

  const central = await city.provider.metroLive(["9021001005011000"]);
  check("stockholm: central commuter departure", (central["9021001005011000"] || [])
    .some(p => p.route === "40" && p.routeRef === "9011001004000000"));

  const arlanda = await city.provider.metroLive(["arlanda-express-stockholm"]);
  const arlandaRow = (arlanda["arlanda-express-stockholm"] || [])[0] || {};
  check("stockholm: Arlanda Express row", arlandaRow.route === "Arlanda Express" &&
    arlandaRow.routeRef === "arlanda-express" && arlandaRow.heads === "Arlanda" &&
    arlandaRow.toCode === "arlanda-express-north");
  check("stockholm: Arlanda Express route", city.provider.metroRoutes()["arlanda-express"]?.name === "Arlanda Express");
  check("stockholm: Arlanda Express yellow", city.theme.metroColor("arlanda-express") === "#FEF380");
  const arlandaSouth = await city.provider.metroLive(["arlanda-express-south"]);
  const southRow = (arlandaSouth["arlanda-express-south"] || [])[0] || {};
  check("stockholm: Arlanda South departure", southRow.route === "Arlanda Express" && southRow.heads === "Stockholm");
  const arlandaNorth = await city.provider.metroLive(["arlanda-express-north"]);
  const northRow = (arlandaNorth["arlanda-express-north"] || [])[0] || {};
  check("stockholm: Arlanda North departure", northRow.route === "Arlanda Express" && northRow.heads === "Stockholm");

  const details = city.provider.routeDetails("9011001001000000");
  const metroSeq = (D.patterns["9011001001000000"] || [])[0] || [null, null, []];
  const metroPath = await city.provider.metroPath(metroStation, metroSeq[2][metroSeq[2].length - 1], "9011001001000000");
  check("stockholm: route details", details && details.directions.length > 0 &&
    details.directions.some(d => d.byId[metroStation]));
  check("stockholm: metro path", metroPath.length > 1 &&
    metroPath[0].StationCode === metroStation);
  check("stockholm: route expansion enabled", city.capabilities.patterns === true &&
    city.capabilities.railPath === true);
  const arlandaStations = city.provider.metroStations()
    .filter(s => (s.Lines || []).includes("arlanda-express"));
  const firstArlanda = arlandaStations.find(s => /arlanda/i.test(s.Name));
  check("stockholm: Arlanda terminal ordering", firstArlanda &&
    firstArlanda.Code === "arlanda-express-north");
  const arlandaPath = await city.provider.metroPath("arlanda-express-stockholm", "arlanda-express-north", "arlanda-express");
  check("stockholm: Arlanda Express path", arlandaPath.length === 3 &&
    arlandaPath[0].StationCode === "arlanda-express-stockholm" &&
    arlandaPath[2].StationCode === "arlanda-express-north");

  const busDetails = city.provider.routeDetails("9011001006500000");
  check("stockholm: bus route stops", busDetails && busDetails.directions.some(d => d.byId[busStop]));

  const conn = city.provider.connections("metro", metroStation);
  check("stockholm: metro connections", conn.metro.includes("9011001001000000"));
  const busConn = city.provider.connections("bus", busStop);
  check("stockholm: bus connections", busConn.bus.includes(D.stops[busStop][3][0]));
  check("stockholm: place", city.provider.place(metroStation)?.name === "T-Centralen");
  check("stockholm: calls the SL Transport API", calls.some(u => u.includes("/v1/sl/sites/")));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
