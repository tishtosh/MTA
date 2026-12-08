// Local deployment: stage the static site, point it at the local Worker, and
// run `wrangler dev` so the site and the /v1 proxy share one origin.
//
//   node scripts/local/serve.mjs            # http://localhost:8787
//   PORT=9000 node scripts/local/serve.mjs
//
// Requires `npm --prefix cloudflare install` (for wrangler).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildPagesSite, ROOT } from "../cloudflare/lib.mjs";

const pagesDir = buildPagesSite();

// The committed config points at the deployed Worker; the staged copy talks to
// the local Worker on the same origin so there is no CORS or manual edit.
const configFile = path.join(pagesDir, "js/core/config.js");
const deployedHost = /const HOST = "https:\/\/api\.likestop\.workers\.dev\/v1";/;
const source = fs.readFileSync(configFile, "utf8");
if (!deployedHost.test(source)) {
    throw new Error(`Unexpected HOST line in ${path.relative(ROOT, configFile)}`);
}
fs.writeFileSync(configFile, source.replace(deployedHost, 'const HOST = "/v1";'));

const localWrangler = path.join(ROOT, "cloudflare/node_modules/.bin/wrangler");
const command = fs.existsSync(localWrangler) ? localWrangler : "npx";
const args = fs.existsSync(localWrangler)
    ? ["dev"]
    : ["wrangler", "dev"];
const port = process.env.PORT || "8787";
args.push("--port", port, "--ip", process.env.HOST_IP || "0.0.0.0");
// Serve the staged static site through the same Worker. Passing --assets keeps
// this working even after a production deploy rewrites server/wrangler.toml.
args.push("--assets", pagesDir);

console.log(`Serving ${path.relative(ROOT, pagesDir)} + /v1 on http://localhost:${port}`);
const child = spawn(command, args, { cwd: path.join(ROOT, "server"), stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
}
child.on("exit", code => process.exit(code ?? 0));
