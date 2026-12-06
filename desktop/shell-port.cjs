// Where the desktop shell serves itself, and why it is fixed.
//
// Electron keys IndexedDB (projects, imported media, proxy files) by ORIGIN, and
// an origin includes the PORT. The shell used `server.listen(0)`, so every launch
// got a fresh random port — and therefore a brand-new empty database. Autosave
// was working perfectly into a store the next launch would never look at, which
// is why "on desktop the project does not show and is not saved" could not be
// fixed inside the app's persistence layer.
//
// Kept in its own module so the shipped startup path and its test are literally
// the same code. The first version of this test re-implemented the walk, and a
// mutation of main.cjs went straight through it.
const PREFERRED_PORT = 47821;
const PORT_WALK = 10;

/** Listen on one specific port. Rejects with the socket error (e.g. EADDRINUSE). */
function listenOn(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => {
      server.removeListener("listening", onListening);
      reject(e);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve(server.address().port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

/**
 * Listen on the stable port, walking upward if something else holds it, and
 * only falling back to an OS-assigned port if the whole range is busy. Refusing
 * to start would be worse than a shifted origin, but shifted costs the user
 * their previous session, so it is the last resort and the caller is told.
 */
async function listenStable(server) {
  let lastErr = null;
  for (let i = 0; i < PORT_WALK; i += 1) {
    const port = PREFERRED_PORT + i;
    try {
      // `err` is the reason we are not on the preferred port, if there is one:
      // null on a clean start, EADDRINUSE after a walk.
      return { port: await listenOn(server, port), stable: true, err: lastErr };
    } catch (e) {
      lastErr = e;
      if (e && e.code !== "EADDRINUSE") break;
    }
  }
  try {
    return { port: await listenOn(server, 0), stable: false, err: lastErr };
  } catch (e) {
    throw lastErr || e;
  }
}

module.exports = { PREFERRED_PORT, PORT_WALK, listenOn, listenStable };
