// Stand-in for `moli serve`. FAKE_MOLI_MODE selects the behaviour:
//   exit    write "boom" to stderr and exit 1 at once
//   silent  listen on nothing and never answer
//   no-cdp  answer /json/version but accept WebSocket upgrades without ever completing them
//   ok      answer /json/version
// FAKE_MOLI_PIDFILE receives the pid once the process is ready to be observed.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import process from "node:process";
import { setInterval } from "node:timers";

const mode = process.env.FAKE_MOLI_MODE ?? "ok";
const pidFile = process.env.FAKE_MOLI_PIDFILE;
const portIndex = process.argv.indexOf("--port");
const port = Number(process.argv[portIndex + 1]);

if (mode === "exit") {
  process.stderr.write("boom\n");
  process.exit(1);
}

if (pidFile) writeFileSync(pidFile, String(process.pid));

if (mode === "silent") {
  setInterval(() => undefined, 1000);
} else {
  const server = createServer((req, res) => {
    // Playwright asks for the path with a trailing slash.
    if (req.url === "/json/version" || req.url === "/json/version/") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          Browser: "fake-moli",
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/fake`,
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  server.on("upgrade", () => undefined);
  server.listen(port, "127.0.0.1");
}
