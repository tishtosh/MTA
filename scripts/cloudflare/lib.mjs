import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(SCRIPT_DIR, "../..");
export const CLOUDFLARE_DIR = path.join(ROOT, "cloudflare");
export const STATE_DIR = path.join(CLOUDFLARE_DIR, ".state");
export const STATE_FILE = path.join(STATE_DIR, "state.json");
export const CONFIG_FILE = path.join(CLOUDFLARE_DIR, "config.json");
export const LOCAL_CONFIG_FILE = path.join(CLOUDFLARE_DIR, "config.local.json");
export const DEV_VARS_FILE = path.join(CLOUDFLARE_DIR, ".dev.vars");
export const SERVER_DIR = path.join(ROOT, "server");
export const WRANGLER_CONFIG = path.join(SERVER_DIR, "wrangler.toml");

const ANSI = /\u001B\[[0-9;]*m/g;

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

function deepMerge(base, override) {
    if (Array.isArray(base) || Array.isArray(override)) return override;
    if (!base || typeof base !== "object" || !override || typeof override !== "object") return override;
    const out = { ...base };
    for (const [key, value] of Object.entries(override)) {
        out[key] = key in base ? deepMerge(base[key], value) : value;
    }
    return out;
}

function validateConfig(config) {
    const required = [
        "worker.name",
        "worker.entry",
        "worker.compatibilityDate",
        "pages.project",
        "pages.branch",
        "topology.kvNamespaceTitle",
    ];
    for (const key of required) {
        const value = key.split(".").reduce((node, part) => node && node[part], config);
        if (typeof value !== "string" || !value.trim()) {
            throw new Error(`cloudflare/config.json is missing ${key}`);
        }
    }
    if (!Array.isArray(config.pages.include) || !config.pages.include.length) {
        throw new Error("cloudflare/config.json needs a non-empty pages.include array");
    }
    if (!Array.isArray(config.secrets)) {
        throw new Error("cloudflare/config.json needs a secrets array");
    }
}

export const config = (() => {
    if (!fs.existsSync(CONFIG_FILE)) throw new Error("cloudflare/config.json not found");
    const base = readJson(CONFIG_FILE);
    const local = fs.existsSync(LOCAL_CONFIG_FILE) ? readJson(LOCAL_CONFIG_FILE) : {};
    const merged = deepMerge(base, local);
    validateConfig(merged);
    return merged;
})();

function normalizeOrigin(value) {
    if (!value) return "";
    const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    return withScheme.replace(/\/+$/, "");
}

function projectOrigin(project) {
    return normalizeOrigin(`https://${project}.pages.dev`);
}

export function pagesDevOrigin() {
    return projectOrigin(config.pages.project);
}

export function pagesOrigin(target = config.pages) {
    return normalizeOrigin(target.customDomain) || projectOrigin(target.project);
}

// Optional second Pages project used for a public staging deployment. It
// reuses pages.include / pages.indexFrom and deploys to its own project.
export function stagingTarget() {
    const staging = config.staging;
    if (!staging || !staging.project) return null;
    return {
        project: staging.project,
        branch: staging.branch || config.pages.branch,
        customDomain: staging.customDomain || "",
    };
}

export function stagingOrigin() {
    const target = stagingTarget();
    return target ? projectOrigin(target.project) : "";
}

export function fallbackWorkerUrl() {
    if (config.worker.publicUrl) return normalizeOrigin(config.worker.publicUrl);
    const subdomain = config.worker.workersDevSubdomain;
    return subdomain ? `https://${config.worker.name}.${subdomain}.workers.dev` : "";
}

export function loadState() {
    try {
        return readJson(STATE_FILE);
    } catch (error) {
        return { phase: "unconfigured" };
    }
}

export function saveState(next) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const state = { ...loadState(), ...next, updatedAt: new Date().toISOString() };
    fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
    return state;
}

function wranglerEnv() {
    const env = { ...process.env };
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || config.accountId;
    if (accountId) env.CLOUDFLARE_ACCOUNT_ID = accountId;
    // A local API token can live in process.env, config.local.json
    // ("apiToken" or "cloudflare.apiToken"), or cloudflare/.dev.vars
    // (CLOUDFLARE_API_TOKEN). Never commit it.
    let token = process.env.CLOUDFLARE_API_TOKEN ||
        config.apiToken ||
        (config.cloudflare && config.cloudflare.apiToken) || "";
    if (!token && fs.existsSync(DEV_VARS_FILE)) {
        const vars = parseDotenv(fs.readFileSync(DEV_VARS_FILE, "utf8"));
        token = vars.CLOUDFLARE_API_TOKEN || "";
    }
    if (token) env.CLOUDFLARE_API_TOKEN = token;
    return env;
}

function run(command, args, options = {}) {
    const {
        cwd = ROOT,
        capture = false,
        quiet = false,
        input,
        allowFailure = false,
    } = options;
    const result = spawnSync(command, args, {
        cwd,
        env: wranglerEnv(),
        encoding: "utf8",
        input,
        stdio: capture ? ["pipe", "pipe", "pipe"] : "inherit",
    });
    if (capture && !quiet) {
        if (result.stdout) process.stdout.write(result.stdout);
        if (result.stderr) process.stderr.write(result.stderr);
    }
    if (result.error && !allowFailure) throw result.error;
    if (result.status !== 0 && !allowFailure) {
        const output = `${result.stdout || ""}${result.stderr || ""}`.replace(ANSI, "").trim();
        throw new Error(`${command} ${args.join(" ")} failed${output ? `\n${output}` : ""}`);
    }
    return result;
}

function wrangler(args, options = {}) {
    return run(process.env.WRANGLER || "wrangler", args, options);
}

function combinedOutput(result) {
    return `${result.stdout || ""}${result.stderr || ""}`.replace(ANSI, "");
}

function parseJsonArray(text) {
    const start = text.indexOf("[");
    const end = text.lastIndexOf("]");
    if (start < 0 || end < start) return [];
    return JSON.parse(text.slice(start, end + 1));
}

function parseDotenv(text) {
    const out = {};
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const index = line.indexOf("=");
        if (index < 1) continue;
        const key = line.slice(0, index).trim().replace(/^export\s+/, "");
        let value = line.slice(index + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        out[key] = value;
    }
    return out;
}

function ensureWrangler() {
    const result = wrangler(["--version"], { capture: true, quiet: true, allowFailure: true });
    if (result.error || result.status !== 0) {
        throw new Error("wrangler is not installed. Run: npm --prefix cloudflare install");
    }
}

function ensureLogin() {
    if (process.env.CLOUDFLARE_API_TOKEN) return;
    const result = wrangler(["whoami"], { capture: true, quiet: true, allowFailure: true });
    if (!result.error && result.status === 0) return;
    console.log("No Wrangler session found. Starting wrangler login...");
    wrangler(["login"]);
}

function listKvNamespaces() {
    const result = wrangler(["kv", "namespace", "list"], { capture: true, quiet: true, allowFailure: true });
    if (result.error || result.status !== 0) return null;
    try {
        return parseJsonArray(combinedOutput(result));
    } catch (error) {
        return null;
    }
}

function lookupKvNamespace() {
    const list = listKvNamespaces();
    return list ? (list.find(row => row.title === config.topology.kvNamespaceTitle) || null) : null;
}

export function ensureKvNamespace() {
    const state = loadState();
    const list = listKvNamespaces();
    if (state.kvNamespaceId) {
        const byTitle = list ? list.find(row => row.title === config.topology.kvNamespaceTitle) : null;
        if (byTitle && byTitle.id && byTitle.id !== state.kvNamespaceId) {
            saveState({ kvNamespaceId: byTitle.id });
            console.log(`KV namespace: ${config.topology.kvNamespaceTitle} (${byTitle.id})`);
            return byTitle.id;
        }
        return state.kvNamespaceId;
    }
    if (list) {
        const byTitle = list.find(row => row.title === config.topology.kvNamespaceTitle);
        if (byTitle && byTitle.id) {
            saveState({ kvNamespaceId: byTitle.id });
            console.log(`KV namespace: ${config.topology.kvNamespaceTitle} (${byTitle.id})`);
            return byTitle.id;
        }
    }

    const result = wrangler(["kv", "namespace", "create", config.topology.kvNamespaceTitle], { capture: true });
    const output = combinedOutput(result);
    const match = output.match(/\bid\s*=\s*"([^"]+)"/) || output.match(/"id"\s*:\s*"([^"]+)"/);
    if (!match) {
        throw new Error(`Could not read the new KV namespace id from:\n${output}`);
    }
    saveState({ kvNamespaceId: match[1] });
    console.log(`Created KV namespace: ${config.topology.kvNamespaceTitle} (${match[1]})`);
    return match[1];
}

export function ensurePagesProject(target = config.pages) {
    const result = wrangler([
        "pages", "project", "create", target.project,
        "--production-branch", target.branch,
        "--force",
    ], { capture: true, quiet: true, allowFailure: true });
    const output = combinedOutput(result);
    if (result.error || result.status !== 0) {
        if (/already exists|already[\s-]+exists|project.*exists/i.test(output)) {
            console.log(`Pages project: ${target.project} (exists)`);
            return;
        }
        throw new Error(`Could not create Pages project ${target.project}:\n${output.trim()}`);
    }
    console.log(`Created Pages project: ${target.project}`);
}

function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

function clearDir(dir) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function copyPath(from, to) {
    if (!fs.existsSync(from)) return false;
    fs.cpSync(from, to, { recursive: true });
    return true;
}

function writeHeaders(dir, lines) {
    fs.writeFileSync(path.join(dir, "_headers"), `${lines.join("\n")}\n`);
}

export function buildPagesSite(dirName = "pages") {
    const dir = clearDir(path.join(STATE_DIR, dirName));
    for (const entry of config.pages.include) {
        const copied = copyPath(path.join(ROOT, entry), path.join(dir, entry));
        if (!copied) console.warn(`Pages include not found, skipping: ${entry}`);
    }
    if (config.pages.indexFrom) {
        const indexSource = path.join(ROOT, config.pages.indexFrom);
        const indexTarget = path.join(dir, "index.html");
        if (fs.existsSync(indexSource) && !fs.existsSync(indexTarget)) {
            fs.copyFileSync(indexSource, indexTarget);
        }
    }
    if (!fs.existsSync(path.join(dir, "index.html"))) {
        throw new Error("Pages artifact has no index.html; set pages.indexFrom or include one");
    }
    writeHeaders(dir, [
        "/*",
        "  X-Content-Type-Options: nosniff",
        "  Referrer-Policy: no-referrer",
    ]);
    fs.writeFileSync(path.join(dir, "_redirects"), [
        "/likestop / 301",
        "/likestop.html / 301",
    ].join("\n") + "\n");
    return dir;
}

export function buildMaintenanceSite() {
    const dir = clearDir(path.join(STATE_DIR, "maintenance"));
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(config.maintenance.title)}</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f5f2; color: #1f1f1f; font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 34rem; padding: 2rem; text-align: center; }
h1 { font-size: 1.4rem; margin: 0 0 .75rem; }
p { margin: 0; color: #555; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(config.maintenance.title)}</h1>
<p>${escapeHtml(config.maintenance.message)}</p>
</main>
</body>
</html>
`;
    for (const name of ["index.html", "likestop.html", "404.html"]) {
        fs.writeFileSync(path.join(dir, name), html);
    }
    writeHeaders(dir, [
        "/*",
        "  Cache-Control: no-store",
        "  X-Content-Type-Options: nosniff",
        "  Referrer-Policy: no-referrer",
    ]);
    return dir;
}

function toPosix(value) {
    return value.split(path.sep).join("/");
}

export function writeWorkerConfig(enabled, analyticsEnabled = true) {
    fs.mkdirSync(SERVER_DIR, { recursive: true });
    const state = loadState();
    if (!state.kvNamespaceId) {
        throw new Error("KV namespace id is missing; run setup first");
    }
    const entry = path.resolve(ROOT, config.worker.entry);
    const main = toPosix(path.relative(SERVER_DIR, entry));
    const origins = [...new Set([
        ...(config.api.allowedOrigins || []),
        pagesDevOrigin(),
        normalizeOrigin(config.pages.customDomain),
        stagingOrigin(),
    ].filter(Boolean))];
    const lines = [
        `name = ${JSON.stringify(config.worker.name)}`,
        `main = ${JSON.stringify(main)}`,
        `compatibility_date = ${JSON.stringify(config.worker.compatibilityDate)}`,
        `workers_dev = ${config.worker.workersDev !== false}`,
        "",
        "[vars]",
        `${config.worker.serviceEnabledVar || "SERVICE_ENABLED"} = ${JSON.stringify(enabled ? "true" : "false")}`,
        `ALLOWED_ORIGINS = ${JSON.stringify(origins.join(","))}`,
        `CACHE_VERSION = ${JSON.stringify(String(config.topology.cacheVersion || "1"))}`,
        `API_VERSION = ${JSON.stringify(config.api.version || "v1")}`,
        "",
        "[[kv_namespaces]]",
        `binding = ${JSON.stringify(config.worker.kvBinding || "TOPOLOGY")}`,
        `id = ${JSON.stringify(state.kvNamespaceId)}`,
        "",
    ];
    if (analyticsEnabled && (!config.analytics || config.analytics.enabled !== false)) {
        lines.push(
            "[[analytics_engine_datasets]]",
            `binding = ${JSON.stringify((config.analytics && config.analytics.binding) || "ANALYTICS")}`,
            `dataset = ${JSON.stringify((config.analytics && config.analytics.dataset) || "likestop_analytics")}`,
            "",
        );
    }
    fs.writeFileSync(WRANGLER_CONFIG, lines.join("\n"));
    return WRANGLER_CONFIG;
}

function requireWorkerEntry() {
    const entry = path.resolve(ROOT, config.worker.entry);
    if (!fs.existsSync(entry)) {
        throw new Error(`Worker entry not found: ${config.worker.entry}. Add it before running start or stop.`);
    }
    return entry;
}

function extractWorkerUrl(output) {
    const match = output.match(/https:\/\/[^\s"'<>]+\.workers\.dev/);
    return match ? normalizeOrigin(match[0]) : "";
}

export function deployWorker(enabled) {
    requireWorkerEntry();
    writeWorkerConfig(enabled, true);
    let result = wrangler(["deploy"], { cwd: SERVER_DIR, capture: true, allowFailure: true });
    let output = combinedOutput(result);
    if (result.status !== 0 && /no_access_to_analytics_engine|10089/i.test(output)) {
        console.warn("Analytics Engine is not enabled for this account; deploying without the ANALYTICS binding.");
        writeWorkerConfig(enabled, false);
        result = wrangler(["deploy"], { cwd: SERVER_DIR, capture: true });
        output = combinedOutput(result);
    } else if (result.status !== 0) {
        throw new Error(`wrangler deploy failed\n${output.trim()}`);
    }
    const url = extractWorkerUrl(output) || fallbackWorkerUrl();
    if (!url) throw new Error("Worker deployed but no workers.dev URL was found");
    const expected = normalizeOrigin(config.worker.publicUrl);
    if (expected && expected !== url) {
        console.warn(`Worker URL is ${url}, but config.worker.publicUrl is ${expected}. Update config.json.`);
    }
    return url;
}

export function uploadSecrets() {
    if (!fs.existsSync(DEV_VARS_FILE)) {
        console.warn("cloudflare/.dev.vars not found; skipping secret upload");
        return;
    }
    const vars = parseDotenv(fs.readFileSync(DEV_VARS_FILE, "utf8"));
    for (const name of config.secrets) {
        const value = vars[name];
        if (!value) {
            console.warn(`Secret ${name} is empty or missing in .dev.vars`);
            continue;
        }
        wrangler(["secret", "put", name], {
            cwd: SERVER_DIR,
            capture: true,
            quiet: true,
            input: `${value}\n`,
        });
        console.log(`Uploaded secret: ${name}`);
    }
}

export function deployPages(dir, target = config.pages) {
    ensurePagesProject(target);
    const result = wrangler([
        "pages", "deploy", dir,
        "--project-name", target.project,
        "--branch", target.branch,
    ], { capture: true });
    return pagesOrigin(target);
}

export function deleteWorker() {
    const result = wrangler(["delete", config.worker.name, "--force"], {
        capture: true,
        allowFailure: true,
    });
    if (result.error || result.status !== 0) {
        console.warn(`Worker delete skipped or failed: ${combinedOutput(result).trim()}`);
    } else {
        console.log(`Deleted Worker: ${config.worker.name}`);
    }
}

export function deletePagesProject() {
    let result = wrangler(["pages", "project", "delete", config.pages.project, "--yes"], {
        capture: true,
        allowFailure: true,
        input: "y\n",
    });
    let output = combinedOutput(result);
    if (result.error || result.status !== 0) {
        if (/unknown|unexpected|not supported/i.test(output)) {
            result = wrangler(["pages", "project", "delete", config.pages.project], {
                capture: true,
                allowFailure: true,
                input: "y\n",
            });
            output = combinedOutput(result);
        }
    }
    if (result.error || result.status !== 0) {
        console.warn(`Pages project delete skipped or failed: ${output.trim()}`);
    } else {
        console.log(`Deleted Pages project: ${config.pages.project}`);
    }
}

export function deleteKvNamespace() {
    const state = loadState();
    const existing = lookupKvNamespace();
    const id = state.kvNamespaceId || (existing || {}).id;
    if (!id) {
        console.warn("No KV namespace id found; nothing to delete");
        return;
    }
    let result = wrangler(["kv", "namespace", "delete", "--namespace-id", id], {
        capture: true,
        allowFailure: true,
        input: "y\n",
    });
    if ((result.error || result.status !== 0) && existing && existing.id && existing.id !== id) {
        result = wrangler(["kv", "namespace", "delete", "--namespace-id", existing.id], {
            capture: true,
            allowFailure: true,
            input: "y\n",
        });
    }
    if (result.error || result.status !== 0) {
        console.warn(`KV namespace delete skipped or failed: ${combinedOutput(result).trim()}`);
    } else {
        console.log(`Deleted KV namespace: ${id}`);
    }
}

function removeGenerated() {
    fs.rmSync(STATE_DIR, { recursive: true, force: true });
    fs.rmSync(WRANGLER_CONFIG, { force: true });
}

export function setup() {
    ensureWrangler();
    ensureLogin();
    const kvNamespaceId = ensureKvNamespace();
    ensurePagesProject();
    const state = loadState();
    saveState({
        phase: state.phase === "running" || state.phase === "stopped" ? state.phase : "configured",
        kvNamespaceId,
        workerName: config.worker.name,
        pagesProject: config.pages.project,
    });
    console.log("Setup complete. Run start to deploy.");
}

export function start() {
    ensureWrangler();
    ensureLogin();
    const kvNamespaceId = ensureKvNamespace();
    ensurePagesProject();
    const workerUrl = deployWorker(true);
    uploadSecrets();
    const pagesDir = buildPagesSite();
    const pagesUrl = deployPages(pagesDir);
    saveState({
        phase: "running",
        kvNamespaceId,
        workerName: config.worker.name,
        pagesProject: config.pages.project,
        workerUrl,
        pagesUrl,
    });
    console.log(`Started: ${pagesUrl} -> ${workerUrl}`);
}

// Public staging Pages project (e.g. likeabus-staging.pages.dev). It uploads
// the same static build but keeps its own artifact directory so a running
// local server (which rewrites config.js to /v1) cannot contaminate it.
export function deployStaging() {
    const target = stagingTarget();
    if (!target) throw new Error("cloudflare/config.json has no staging.project");
    ensureWrangler();
    ensureLogin();
    const phase = loadState().phase;
    const kvNamespaceId = ensureKvNamespace();
    // The staging site shares the production Worker. Redeploy it in the same
    // enabled/disabled state so ALLOWED_ORIGINS picks up the staging origin.
    const workerUrl = deployWorker(phase !== "stopped");
    const pagesDir = buildPagesSite("staging-pages");
    const pagesUrl = deployPages(pagesDir, target);
    saveState({
        stagingPagesProject: target.project,
        stagingPagesUrl: pagesUrl,
        kvNamespaceId,
        workerName: config.worker.name,
        workerUrl,
    });
    console.log(`Staging: ${pagesUrl} -> ${workerUrl}`);
    return pagesUrl;
}

export function stop() {
    ensureWrangler();
    ensureLogin();
    const kvNamespaceId = ensureKvNamespace();
    const workerUrl = deployWorker(false);
    const maintenanceDir = buildMaintenanceSite();
    const pagesUrl = deployPages(maintenanceDir);
    saveState({
        phase: "stopped",
        kvNamespaceId,
        workerName: config.worker.name,
        pagesProject: config.pages.project,
        workerUrl,
        pagesUrl,
    });
    console.log(`Stopped: ${pagesUrl} (maintenance), ${workerUrl} (disabled)`);
}

async function confirmReset(skip) {
    if (skip) return;
    if (!process.stdin.isTTY) {
        throw new Error("Refusing to reset without --yes in a non-interactive session");
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(
        "Delete the Worker, Pages project, KV namespace, and local state? Type yes to continue: ");
    rl.close();
    if (answer.trim().toLowerCase() !== "yes") {
        throw new Error("Reset cancelled");
    }
}

export async function reset(options = {}) {
    const { yes = false, offline = false, deleteOnly = false } = options;
    await confirmReset(yes);
    ensureWrangler();
    ensureLogin();
    deleteWorker();
    deletePagesProject();
    deleteKvNamespace();
    removeGenerated();
    if (deleteOnly) {
        console.log("Reset complete. Resources deleted; nothing was recreated.");
        return;
    }
    setup();
    if (offline) {
        stop();
    } else {
        start();
    }
}

export function hasFlag(name) {
    return process.argv.slice(2).includes(name);
}
