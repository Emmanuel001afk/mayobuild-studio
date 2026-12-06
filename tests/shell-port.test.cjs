// The desktop shell must serve itself on the SAME origin every launch.
//
// Electron keys IndexedDB (projects, imported media, proxies) by origin, and an
// origin includes the port. The shell used to `server.listen(0)`, i.e. a new
// random port on every start, so each launch opened a brand-new empty store:
// autosave wrote perfectly and the next launch never looked there. That was the
// "on desktop the project does not show and is not saved" report, and no amount
// of fixing persistence inside the app could have helped.
//
// These tests drive desktop/shell-port.cjs — the module main.cjs actually
// requires — because an earlier version of this file re-implemented the port
// walk, and a mutation of the real startup code passed straight through it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const MAIN = fs.readFileSync(path.join(ROOT, "desktop", "main.cjs"), "utf8");
const { PREFERRED_PORT, PORT_WALK, listenStable } = require("../desktop/shell-port.cjs");

const open = [];
function newServer() {
  const s = http.createServer((_req, res) => res.end("ok"));
  open.push(s);
  return s;
}
test.after(() => {
  for (const s of open) if (s.listening) s.close();
});
const close = (s) => new Promise((r) => s.close(r));

test("the shell serves on a fixed port, never an OS-assigned one", () => {
  assert.ok(Number.isInteger(PREFERRED_PORT) && PREFERRED_PORT > 1024, "a real port");
  assert.ok(PORT_WALK >= 2, "must have fallbacks");
  assert.ok(
    !/server\.listen\(0,/.test(MAIN),
    "port 0 gives every launch a new origin, which is an empty IndexedDB",
  );
});

test("two launches share an origin, so the second one sees the first one's work", async () => {
  const first = newServer();
  const a = await listenStable(first);
  assert.equal(a.port, PREFERRED_PORT, "the normal launch is stable");
  assert.equal(a.stable, true);
  await close(first);

  const second = newServer();
  const b = await listenStable(second);
  assert.equal(
    b.port,
    a.port,
    "same port on the next launch = same IndexedDB = the project is still there",
  );
  await close(second);
});

test("a taken port walks upward instead of refusing to start", async () => {
  const blocker = newServer();
  await new Promise((r) => blocker.listen(PREFERRED_PORT, "127.0.0.1", r));
  const app = newServer();
  try {
    const r = await listenStable(app);
    assert.equal(r.port, PREFERRED_PORT + 1, "steps to the next port");
    assert.equal(r.err?.code, "EADDRINUSE", "and it walked because the port was taken");
    assert.equal(r.stable, true, "a walk still lands on a real, reusable port");
  } finally {
    await close(blocker);
    if (app.listening) await close(app);
  }
});

test("once the port is free again the shell returns to the stable origin", async () => {
  const blocker = newServer();
  await new Promise((r) => blocker.listen(PREFERRED_PORT, "127.0.0.1", r));
  const shiftedServer = newServer();
  try {
    const shifted = await listenStable(shiftedServer);
    assert.notEqual(shifted.port, PREFERRED_PORT, "the blocker really forced a shift");
  } finally {
    if (shiftedServer.listening) await close(shiftedServer);
    await close(blocker);
  }

  const back = newServer();
  const r = await listenStable(back);
  assert.equal(r.port, PREFERRED_PORT);
  await close(back);
});

test("an exhausted range still opens the app, and says the origin moved", async () => {
  const blockers = [];
  try {
    for (let i = 0; i < PORT_WALK; i += 1) {
      const s = newServer();
      await new Promise((r) => s.listen(PREFERRED_PORT + i, "127.0.0.1", r));
      blockers.push(s);
    }
    const app = newServer();
    const r = await listenStable(app);
    assert.notEqual(r.port, PREFERRED_PORT, "an OS-assigned port");
    assert.equal(r.stable, false, "the caller must be able to warn that storage moved");
    await close(app);
  } finally {
    for (const s of blockers) await close(s);
  }
});
