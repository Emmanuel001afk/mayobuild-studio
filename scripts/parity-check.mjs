#!/usr/bin/env node
// Prove the three shipped builds contain the same app.
//
// There are two build pipelines in this repo:
//
//   shell pipeline  -> app-shell-dist  -> the Windows .exe (electron-builder
//                                        extraResources) AND the Android .apk
//                                        (capacitor webDir). One artifact,
//                                        two packages.
//   web pipeline    -> .output         -> the Vercel site.
//
// The .exe and the .apk are the same bytes by construction, so nothing can
// drift between them. The website is a genuinely different bundler (plain Vite
// vs TanStack Start + nitro), so the shared app code CAN drift — a module the
// shell silently stops pulling in, or one the web build only gets through a
// server-only path, would make the website a different product.
//
// This script builds both pipelines with a module collector attached and
// asserts that every file under src/mayocut (the actual editor) is compiled by
// BOTH. Anything that legitimately differs must be listed in EXPECTED_* below
// with a reason, so an accidental divergence fails the build.
//
// Each pipeline is built in its OWN child process. Vite keeps module state
// across builds in one process, so a single-process run leaks the first
// pipeline's graph into the second and reports a false match.
//
// Deliberately NOT part of `audit`: it runs two full production builds.
import { build } from "vite";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const SELF = path.resolve(process.argv[1]);

/** Local src/ modules compiled by one pipeline (child-process mode). */
async function collect(which) {
  const ids = new Set();
  await build({
    configFile: path.join(root, which === "shell" ? "shell/vite.config.mts" : "vite.config.ts"),
    logLevel: "silent",
    plugins: [
      {
        name: "parity-collect",
        moduleParsed(info) {
          ids.add(info.id);
        },
      },
    ],
    build: { write: false, emptyOutDir: false },
  });
  return [...ids]
    .filter(
      (id) =>
        id && !id.includes("node_modules") && !id.startsWith("\0") && !id.startsWith("virtual:"),
    )
    .map((id) => path.relative(root, id.split("?")[0]))
    .filter((p) => p.startsWith("src/"))
    .sort();
}

// --- child mode: build one pipeline, dump its module list, exit ---------------
if (process.argv[2] === "--collect") {
  const which = process.argv[3];
  const out = process.argv[4];
  const list = await collect(which);
  fs.writeFileSync(out, JSON.stringify(list));
  process.exit(0);
}

function runBoth() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parity-"));
  const read = (which) => {
    const out = path.join(dir, `${which}.json`);
    execFileSync(process.execPath, [SELF, "--collect", which, out], {
      cwd: root,
      stdio: ["ignore", "ignore", "inherit"],
    });
    return JSON.parse(fs.readFileSync(out, "utf8"));
  };
  const shell = new Set(read("shell"));
  const web = new Set(read("web"));
  fs.rmSync(dir, { recursive: true, force: true });
  return { shell, web };
}

/**
 * Modules the SHELL compiles but the WEB build reaches through its server
 * bundle instead (so they are not in the client graph). Each needs a reason.
 */
const EXPECTED_SHELL_ONLY = new Map([
  ["src/routes/api/ai-tunnel.ts", "web serves this from the nitro server bundle, not the client"],
  ["src/routes/api/hub.ts", "web serves this from the nitro server bundle, not the client"],
  ["src/routes/api/hub-relay.ts", "web serves this from the nitro server bundle, not the client"],
  ["src/routes/api/transcribe.ts", "web serves this from the nitro server bundle, not the client"],
  [
    "src/routes/api/public/supabase-config.ts",
    "web serves this from the nitro server bundle, not the client",
  ],
  ["src/lib/orchestrator.functions.ts", "shell has no server functions; web ships it server-side"],
]);

/**
 * Modules the WEB build compiles but the shell does not. All of these are
 * server-only or web-only surfaces — none may be under src/mayocut.
 */
const EXPECTED_WEB_ONLY = new Set([
  "src/start.ts",
  "src/integrations/mysupabase/attach-auth.ts",
  "src/integrations/mysupabase/middleware.server.ts",
]);

console.log("parity: building both pipelines (no output written)…");
const { shell, web } = runBoth();

let failed = false;

// ---- 1. the editor itself must be identical ---------------------------------
const mayocutShell = [...shell].filter((p) => p.startsWith("src/mayocut/"));
const mayocutWeb = [...web].filter((p) => p.startsWith("src/mayocut/"));
const missingFromWeb = mayocutShell.filter((p) => !web.has(p));
const missingFromShell = mayocutWeb.filter((p) => !shell.has(p));

console.log(`parity: src/mayocut — shell ${mayocutShell.length}, web ${mayocutWeb.length}`);
if (mayocutShell.length === 0 || missingFromWeb.length || missingFromShell.length) {
  failed = true;
  console.error("parity: THE EDITOR IS NOT THE SAME APP");
  if (mayocutShell.length === 0)
    console.error("  collected no editor modules — collector is broken");
  for (const p of missingFromWeb) console.error(`  shell only (missing on the website): ${p}`);
  for (const p of missingFromShell) console.error(`  web only (missing in .exe/.apk): ${p}`);
}

// ---- 2. any other divergence must be declared and reasoned ------------------
const shellOnly = [...shell].filter((p) => !web.has(p)).sort();
const webOnly = [...web].filter((p) => !shell.has(p)).sort();

for (const p of shellOnly) {
  if (!EXPECTED_SHELL_ONLY.has(p)) {
    failed = true;
    console.error(`parity: undeclared shell-only module: ${p}`);
  }
}
// Route modules are per-pipeline by design: the shell renders one SPA, the web
// build emits one chunk per route. They are still gated by check 1 for the
// editor itself.
for (const p of webOnly) {
  if (!EXPECTED_WEB_ONLY.has(p) && !p.startsWith("src/routes/")) {
    failed = true;
    console.error(`parity: undeclared web-only module: ${p}`);
  }
}
for (const p of EXPECTED_SHELL_ONLY.keys()) {
  if (!shellOnly.includes(p)) {
    failed = true;
    console.error(`parity: stale allowlist entry (no longer shell-only): ${p}`);
  }
}

if (failed) {
  console.error("\nparity: FAILED — the builds no longer contain the same app (see above)");
  process.exit(1);
}

console.log(
  `parity: OK — all ${mayocutShell.length} editor modules in both pipelines; ` +
    `${shellOnly.length} declared shell-only, ${webOnly.length} declared web-only`,
);
