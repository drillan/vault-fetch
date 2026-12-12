// Stand-in for `moli serve --port 0`. FAKE_MOLI_MODE selects the behaviour:
//   exit         write "boom" to stderr and exit 1 at once
//   silent       never print the listening line
//   no-cdp       print the line and answer /json/version, but accept WebSocket upgrades without completing them
//   ok           same as no-cdp (tests replace connectOverCDP)
//   panic        print the line, then write "panic-in-connect" to stderr and exit 1
//   ignore-term  like no-cdp, and ignore SIGTERM
// FAKE_MOLI_VERSION replaces the answer to /json/version: "<status> <body>" with PORT for
// the real port, or "silent" for no answer.
// FAKE_MOLI_PIDFILE and FAKE_MOLI_PORTFILE receive the pid and the real port.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import process from "node:process";
import { setInterval, setTimeout } from "node:timers";

const mode = process.env.FAKE_MOLI_MODE ?? "ok";
const pidFile = process.env.FAKE_MOLI_PIDFILE;
const portFile = process.env.FAKE_MOLI_PORTFILE;
const args = process.argv.slice(2);
const expected = ["serve", "--host", "127.0.0.1", "--port", "0", "--log-level", "info", "--lazy"];
if (expected.some((arg, i) => args[i] !== arg)) {
  process.stderr.write(`unexpected arguments: ${args.join(" ")}\n`);
  process.exit(2);
}

if (mode === "exit") {
  process.stderr.write("boom\n");
  process.exit(1);
}

if (pidFile) writeFileSync(pidFile, String(process.pid));
if (mode === "ignore-term") process.on("SIGTERM", () => undefined);

if (mode === "silent") {
  setInterval(() => undefined, 1000);
} else {
  const server = createServer((req, res) => {
    // Playwright asks for the path with a trailing slash.
    if (req.url === "/json/version" || req.url === "/json/version/") {
      const version = process.env.FAKE_MOLI_VERSION;
      if (version === "silent") return;
      if (version !== undefined) {
        res.statusCode = Number(version.slice(0, 3));
        res.end(version.slice(4).replace("PORT", String(server.address().port)));
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          Browser: "fake-moli",
          webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/browser/fake`,
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  server.on("upgrade", () => undefined);
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    if (portFile) writeFileSync(portFile, String(port));
    // The line arrives in two chunks with colour codes, as the real binary prints it.
    const esc = String.fromCharCode(27);
    process.stderr.write(`${esc}[2m2026-12-12T05:52:09.454436Z${esc}[0m ${esc}[32m INFO${esc}[0m protocol server listening `);
    setTimeout(() => {
      process.stderr.write(`${esc}[3maddr${esc}[0m${esc}[2m=${esc}[0m127.0.0.1:${port}\n`);
      if (mode === "panic") {
        setTimeout(() => {
          process.stderr.write("panic-in-connect\n");
          process.exit(1);
        }, 100);
      }
    }, 50);
  });
}
