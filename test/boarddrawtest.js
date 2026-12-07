// Piece 7a: board drawing tests (vm-extracted pure functions).
const fs = require("fs");
const vm = require("vm");
const script = require("./lib/extract").pageScript();
const ctx = { console };
vm.createContext(ctx);
function extractFn(name) {
  const i = script.indexOf("function " + name);
  if (i < 0) throw new Error("not found: " + name);
  const brace = script.indexOf("{", i);
  let depth = 0;
  for (let j = brace; j < script.length; j++) {
    if (script[j] === "{") depth++;
    else if (script[j] === "}") { depth--; if (!depth) return script.slice(i, j + 1); }
  }
  throw new Error("unbalanced: " + name);
}
// One full const declaration (single- or multi-line), comments tolerated.
function constBlock(name) {
  const lines = script.split("\n");
  const re = new RegExp("^(const|let) " + name + "\\b");
  const i = lines.findIndex((l) => re.test(l));
  if (i < 0) throw new Error("const not found: " + name);
  let j = i;
  while (j < lines.length && !lines[j].replace(/\/\/.*$/, "").trimEnd().endsWith(";")) j++;
  if (j >= lines.length) throw new Error("unterminated const: " + name);
  return lines.slice(i, j + 1).join("\n");
}
const names = ["BOARD_MAX_SIDE_PX", "BOARD_MIN_EXTENT_FT", "BOARD_MIN_EXTENT_PX",
  "LAT_FT_PER_DEG", "stopScheduleCache",
  "expandedStops", "rowKey"];
let src = [names.map(constBlock).join("\n"),
  'const ROUTE_COLORS = ["#c62828","#1565c0","#2e7d32","#ef6c00","#6a1b9a","#00838f","#ad1457","#5d4037","#455a64","#827717","#37474f","#9e9d24"];',
  "function cityTheme(){ return { routeColor: (id) => { let h=0; for (const c of String(id||'')) h=(h*31+c.charCodeAt(0))>>>0; return ROUTE_COLORS[h % ROUTE_COLORS.length]; }, routeTextColor: () => '#fff', badgeClass: () => '', metroColor: () => '#c62828', metroName: (l) => l, isCommuter: () => false }; }",
  "function cityProvider(){ return {}; }",
  extractFn("routeBulletHtml"), extractFn("themeBadge"), extractFn("themedBullet"),
  "function clearPendingFocus() {}",
  extractFn("iconHtml"), extractFn("distance"), extractFn("localXY"), extractFn("projArcOnShape"),
  extractFn("trackArcs"), extractFn("rowLayout"), extractFn("boardScale"),
  extractFn("boardGeometry"), extractFn("esc"), extractFn("stopName"), extractFn("routeColor"),
  extractFn("fmtEta"), extractFn("boardEtasHtml"), extractFn("normHeads"),
  extractFn("scheduleDayKey"), extractFn("nextScheduledFor"), extractFn("fmtScheduleTime"),
  extractFn("sortRowsBySoonest"),
  "let selectionVersion = 0, acrossStop = null, boardUserScrolled = false, boardAuto = {}, likes = [];",
  extractFn("isLike"), extractFn("favStarHtml"),
  extractFn("routeActionsHtml"),
  extractFn("noteSelectionChange"),
  extractFn("boardRowHead"), extractFn("boardHtml"),
  extractFn("busBadgeClass"), extractFn("busTextColor"), extractFn("badgeTextColor"),
  extractFn("cityCapability"),
  extractFn("statusReplacesDue"), extractFn("isImminentMin"),
  extractFn("isImminentRow"), extractFn("lineDisplayName"), extractFn("metroLineName"),
  extractFn("etaToken"), extractFn("statusChipHtml")].join("\n");
// const/let bindings stay in the script's lexical scope, not on ctx — expose
// the two piece-11 ones so the tests can poke them.
src += "\nglobalThis.__expandedStops = expandedStops;\nglobalThis.__rowKey = rowKey;\nglobalThis.__stopScheduleCache = stopScheduleCache;";
vm.runInContext(src, ctx);

let pass = 0, fail = 0;
function t(label, ok, extra) {
  if (ok) { pass++; console.log("PASS  " + label + (extra ? "  " + extra : "")); }
  else { fail++; console.log("FAIL  " + label + (extra ? "  " + extra : "")); }
}
const S = (id, name, lat, lon) => ({ id, name, lat, lon });
const dlon = (ft) => ft / (Number(script.match(/const LAT_FT_PER_DEG = (\d+)/)[1]) * Math.cos(40 * Math.PI / 180));
// Mirror of the page's routeColor hash, for an independent expectation.
const palette = ["#c62828","#1565c0","#2e7d32","#ef6c00","#6a1b9a","#00838f","#ad1457","#5d4037","#455a64","#827717","#37474f","#9e9d24"];
const expectColor = (r) => { let h = 0; for (const c of String(r)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return palette[h % palette.length]; };

// ── routeColor / fmtEta / boardEtasHtml ───────────────────────────────
t("R1 routeColor deterministic palette member",
  ctx.routeColor("C87") === expectColor("C87") && /^#[0-9a-f]{6}$/.test(ctx.routeColor("C87")), ctx.routeColor("C87"));
t("R2 distinct routes land on stable colors",
  ctx.routeColor("D72") === expectColor("D72") && ctx.routeColor("M1") === ctx.routeColor("M1"));
t("A1 0 min = Due", ctx.fmtEta(0) === "Due");
t("A2 plain minutes", ctx.fmtEta(3) === "3 min" && ctx.fmtEta(17.4) === "17 min");
t("A3 empty list", ctx.boardEtasHtml([]).includes("no arrival or departure"));
t("A3b no prediction + schedule → time + not seen", (() => {
  const h = ctx.boardEtasHtml([], { at: new Date(2099, 0, 1, 9, 15).getTime() });
  return h.includes("not seen") && /\d{1,2}:\d{2}/.test(h);
})());
{
  const h = ctx.boardEtasHtml([3, 14, 40]);
  t("A4 soon highlight, rest uniform",
    h.includes('class="board-eta-soon">3 min') &&
    h.includes("then 14, 40 min"), h.slice(0, 120));
}

// ── boardHtml: header layout + compact rows + stop list ──────────────
{
  const d15 = 15000 * dlon(1), d1 = 1000 * dlon(1);
  const longPat = { stops: [S("a","A",40,-77), S("b","B",40,-77+d15), S("tb","TerB",40,-77+2*d15)], shape: [] };
  const shortPat = { stops: [S("c","C",40,-77), S("c2","C2",40,-77+d1), S("tc","TerC",40,-77+2*d1)], shape: [] };
  const rows = [
    { kind: "track", route: "M1", dest: "TerB", mins: [4, 12], pattern: longPat, anchorIdx: 0, anchorPatStop: longPat.stops[0] },
    { kind: "track", route: "M2", dest: "TerC", mins: [7], pattern: shortPat, anchorIdx: 0, anchorPatStop: shortPat.stops[0] },
    { kind: "compact", route: "M3", dest: "Somewhere", dir: "North", mins: [1], note: "route details unavailable" },
    { kind: "service", route: "M4", dirNum: "0", heads: "Sched End", dest: "Sched End", mins: [],
      pattern: shortPat, anchorIdx: 0, anchorPatStop: shortPat.stops[0] },
  ];
  ctx.__stopScheduleCache["c"] = {
    day: ctx.scheduleDayKey(), ok: true, at: Date.now(),
    arrivals: [{ at: Date.now() + 3600000, route: "M4", dirNum: "0", heads: "Sched End" }],
  };
  const html = ctx.boardHtml(ctx.boardGeometry(rows), rows);
  delete ctx.__stopScheduleCache["c"];
  t("D1 no SVG track graphic", !html.includes("board-tracksvg") && !html.includes("<svg"));
  t("D2 badge, then ETAs, then the destination column",
    /row-badge[^]*?board-etas[^]*?board-dest/.test(html) &&
    html.includes('class="board-eta-soon">4 min'));
  t("D3 destination is the final headsign", html.includes("TerB") && html.includes("TerC"));
  t("D3b service row with no prediction shows schedule + not seen",
    html.includes("not seen") && /\d{1,2}:\d{2}/.test(html) &&
    html.includes('class="board-row is-scheduled"'));
  t("D4 compact row hides its route-details note", !html.includes("route details unavailable"));
  t("D5 stop lists are unnumbered and each stop is selectable",
    html.includes('<ul class="bt-stoplist" hidden>') && !html.includes("<ol") &&
    html.includes('class="bt-stop-item" role="button" tabindex="0" data-stop="a"') &&
    !/\d+\.\s/.test(html));
  {
    const actions = ctx.routeActionsHtml("bus", "M1", "a", "A", "b", "B",
      '<span class="next-stops-label">Next stops…</span>');
    const aStop = actions.indexOf("See stop");
    const aRoute = actions.indexOf("See route");
    const aNext = actions.indexOf("Next stops");
    t("D5b expanded route actions order", aStop >= 0 && aStop < aRoute && aRoute < aNext);
  }
  t("D6 route badge carries the stop-list chevron; no separate button",
    html.includes('bt-allstops') && html.includes('bt-chevron') &&
    !html.includes("View all stops") &&
    html.includes('<b class="bt-mark">your stop</b>') && html.includes('<b class="bt-mark">last stop</b>'));
  {
    const k1 = ctx.__rowKey({ route: "M1", dest: "TerB" });   // dirNum absent, like these rows
    ctx.__expandedStops.add(k1);
    const html2 = ctx.boardHtml(ctx.boardGeometry(rows), rows);
    ctx.__expandedStops.delete(k1);
    t("D7 expansion remembered across re-renders",
      (html.match(/<ul class="bt-stoplist" hidden>/g) || []).length === 3 &&
      (html2.match(/<ul class="bt-stoplist" hidden>/g) || []).length === 2 &&
      html2.includes('aria-expanded="true"') && html2.includes('<ul class="bt-stoplist">'));
  }
  ctx.__expandedStops.add("stale-key");
  ctx.noteSelectionChange();
  t("D8 changing stops collapses every stop list", ctx.__expandedStops.size === 0);
}

// ── departed / arriving bus treatment ─────────────────────────────────
{
  const d = 1000 * dlon(1);
  const pat = { stops: [S("a","A",40,-77), S("b","B",40,-77+d)], shape: [] };
  const rows = [
    { kind: "track", route: "M5", dest: "Departed End", mins: [0], departed: true,
      departedAt: Date.now() - 60000, pattern: pat, anchorIdx: 0, anchorPatStop: pat.stops[0] },
    { kind: "track", route: "M6", dest: "Arriving End", mins: [0],
      pattern: pat, anchorIdx: 0, anchorPatStop: pat.stops[0] },
  ];
  const html = ctx.boardHtml(ctx.boardGeometry(rows), rows);
  t("E1 departed row: hollow badge and Departed label",
    html.includes('row-badge hollow') &&
    html.includes(">Departed<") && html.includes("min ago"));
  t("E2 arriving row (0 min): Due ETA, no status icon",
    html.includes('board-eta-soon">Due') && !html.includes("bus-status arriving"));
  t("E3 departed row sorts/keys separately", html.includes("is-departed") &&
    html.includes(encodeURIComponent("M5\u0000\u0000Departed End\u0000departed")));
}

// ── soonest-first sorting across predicted + scheduled rows ───────────
{
  const now = Date.now();
  ctx.__stopScheduleCache["sortstop"] = {
    day: ctx.scheduleDayKey(), ok: true, at: now,
    arrivals: [{ at: now + 5 * 60000, route: "B", dirNum: "0", heads: "B" }],
  };
  const rows = [
    { route: "A", dirNum: "0", dest: "A", mins: [10], first: 10 },
    { route: "B", dirNum: "0", dest: "B", mins: [], first: 0 },
  ];
  ctx.sortRowsBySoonest(rows, "sortstop", now);
  delete ctx.__stopScheduleCache["sortstop"];
  t("F1 scheduled row (5 min out) sorts before a 10-min prediction",
    rows[0].route === "B" && rows[0].scheduled && rows[1].route === "A");
  const live = [
    { route: "A", dirNum: "0", dest: "A", mins: [10], first: 10 },
    { route: "B", dirNum: "0", dest: "B", mins: [2], first: 2 },
  ];
  ctx.sortRowsBySoonest(live, "no-schedule", now);
  t("F2 predicted rows sort by soonest ETA", live[0].route === "B" && live[1].route === "A");
}

// ── imminent rows (first ETA <= 2 min) get the wash + rail class ───────
{
  const d = 1000 * dlon(1);
  const pat = { stops: [S("i","I",40,-77), S("j","J",40,-77+d)], shape: [] };
  const rows = [
    { kind: "track", route: "N1", dest: "Two", mins: [2],
      pattern: pat, anchorIdx: 0, anchorPatStop: pat.stops[0] },
    { kind: "track", route: "N2", dest: "Three", mins: [3],
      pattern: pat, anchorIdx: 0, anchorPatStop: pat.stops[0] },
    { kind: "track", route: "N3", dest: "Gone", mins: [0], departed: true,
      departedAt: Date.now() - 60000, pattern: pat, anchorIdx: 0, anchorPatStop: pat.stops[0] },
  ];
  const html = ctx.boardHtml(ctx.boardGeometry(rows), rows);
  const tagged = html.split('<div class="board-row').slice(1);
  t("G1 2-min row is imminent, 3-min and departed rows are not",
    /\bis-imminent/.test(tagged[0]) && !/imminent/.test(tagged[1]) &&
    !/imminent/.test(tagged[2]));
  t("G2 pale line colours get dark badge text, saturated ones stay white",
    ctx.badgeTextColor("#FFC80A") === "#111" &&
    ctx.badgeTextColor("#F589A6") === "#111" &&
    ctx.badgeTextColor("#DC241F") === "#fff" &&
    ctx.badgeTextColor("#0019A8") === "#fff");
  t("G3 station names get air around the hyphen",
    ctx.stopName("Flatbush Av-Brooklyn College") === "Flatbush Av - Brooklyn College" &&
    ctx.stopName("Park Rd NW + 19 St NW") === "Park Rd NW and 19 St NW");
  t("G3b slash in a line name gets air around it",
    ctx.lineDisplayName("Framingham/Worcester") === "Framingham / Worcester" &&
    ctx.lineDisplayName("Framingham / Worcester") === "Framingham / Worcester" &&
    ctx.lineDisplayName("Hammersmith & City") === "Hammersmith & City");
  // A city with no rail patterns (NYC phase 0) must not offer "Next stops…".
  ctx.cityCfg = () => ({ capabilities: { railPath: false } });
  const metroHead = ctx.boardRowHead({
    kind: "compact", metro: true, route: "A", routeRef: "A",
    dest: "Far Rockaway", mins: [4], toCode: "H04", fromCode: "H03",
  }, "#0062CF", null, "metro-key", null);
  t("G4 no route-expansion affordance without rail patterns",
    !/bt-allstops/.test(metroHead) && !/bt-chevron/.test(metroHead) &&
    /row-badge/.test(metroHead));
  delete ctx.cityCfg;
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
