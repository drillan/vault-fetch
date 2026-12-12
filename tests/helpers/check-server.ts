import { createServer } from "node:http";
import type { RequestListener, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** Body deliberately holds non-UTF-8 bytes so a re-encoded copy cannot compare equal. */
export const PDF_BYTES = Buffer.concat([
  Buffer.from("%PDF-1.4\n%"),
  Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 0x00, 0xff]),
  Buffer.from("\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"),
]);

const CHATTER = "setInterval(() => { fetch('/ping?' + Math.random()); }, 100);";

interface CheckOptions {
  to?: string;
  afterMs?: number;
  chatty?: boolean;
  /** Extra script, e.g. one that removes the marker. */
  script?: string;
}

/** A js-verify page that moves to `to` after `afterMs`, or never clears. */
export function checkHtml({ to, afterMs = 500, chatty = false, script = "" }: CheckOptions = {}): string {
  const move = to === undefined ? "" : `setTimeout(() => { location.href = "${to}"; }, ${afterMs});`;
  return (
    "<!DOCTYPE html><html><head></head><body>" +
    "<noscript>This site requires JavaScript to verify your browser.</noscript>" +
    `<script>const verify = "/__verify"; ${move} ${chatty ? CHATTER : ""} ${script}</script></body></html>`
  );
}

export function plainHtml(text: string, script = "", padding = ""): string {
  return `<!DOCTYPE html><html><head><title>${text}</title></head><body><p>${text}</p><script>${script}</script>${padding}</body></html>`;
}

export function sendHtml(res: ServerResponse, html: string, status = 200): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
}

function sendPdf(res: ServerResponse, disposition: "inline" | "attachment"): void {
  res.writeHead(200, {
    "content-type": "application/pdf",
    "content-disposition": `${disposition}; filename="doc.pdf"`,
  });
  res.end(PDF_BYTES);
}

const moveTo = (to: string, afterMs: number): string =>
  `setTimeout(() => { location.href = "${to}"; }, ${afterMs});`;

const moveNow = (to: string): string => `location.href = "${to}";`;
const dropMarkerAfter = (ms: number): string =>
  `setTimeout(() => { document.querySelector("noscript").remove(); }, ${ms});`;
const FIVE_MB = `<p>${"x".repeat(5_000_000)}</p>`;

const handle: RequestListener = (req, res) => {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  switch (path) {
    case "/article": sendHtml(res, plainHtml("article")); return;
    case "/chatty": sendHtml(res, plainHtml("chatty", CHATTER)); return;
    case "/missing": sendHtml(res, plainHtml("missing"), 404); return;
    case "/forbidden": sendHtml(res, plainHtml("forbidden"), 403); return;
    case "/inline.pdf": sendPdf(res, "inline"); return;
    case "/attached.pdf": sendPdf(res, "attachment"); return;
    case "/silent": return;
    case "/ping": res.end("pong"); return;
    case "/check403-article": sendHtml(res, checkHtml({ to: "/article" }), 403); return;
    case "/check-missing": sendHtml(res, checkHtml({ to: "/missing" })); return;
    case "/fast-missing": sendHtml(res, checkHtml({ to: "/missing", afterMs: 100 })); return;
    case "/fast-inline": sendHtml(res, checkHtml({ to: "/inline.pdf", afterMs: 100 })); return;
    case "/fast-attached": sendHtml(res, checkHtml({ to: "/attached.pdf", afterMs: 100 })); return;
    case "/check-inline": sendHtml(res, checkHtml({ to: "/inline.pdf" })); return;
    case "/check-attached": sendHtml(res, checkHtml({ to: "/attached.pdf" })); return;
    case "/check403-chatty": sendHtml(res, checkHtml({ to: "/chatty" }), 403); return;
    case "/check-check-article": sendHtml(res, checkHtml({ to: "/check403-article" })); return;
    case "/check-forever": sendHtml(res, checkHtml()); return;
    case "/check-forever-chatty": sendHtml(res, checkHtml({ chatty: true })); return;
    case "/self-move200": sendHtml(res, plainHtml("first", moveTo("/article", 100))); return;
    case "/self-move403": sendHtml(res, plainHtml("first", moveTo("/article", 100)), 403); return;
    case "/now200": sendHtml(res, plainHtml("first", moveNow("/article"))); return;
    case "/now403": sendHtml(res, plainHtml("first", moveNow("/article")), 403); return;
    case "/now-missing": sendHtml(res, plainHtml("first", moveNow("/missing"))); return;
    case "/refresh0":
      sendHtml(res, '<html><head><meta http-equiv="refresh" content="0;url=/article"></head><body>first</body></html>');
      return;
    case "/big": sendHtml(res, plainHtml("big", "", FIVE_MB)); return;
    case "/big-move": sendHtml(res, plainHtml("first", moveTo("/article", 100), FIVE_MB)); return;
    case "/check403-marker-gone-article":
      sendHtml(res, checkHtml({ to: "/article", afterMs: 2_000, script: dropMarkerAfter(600) }), 403);
      return;
    case "/check403-marker-gone-early":
      sendHtml(res, checkHtml({ to: "/article", afterMs: 2_000, script: dropMarkerAfter(50) }), 403);
      return;
    case "/check-in-place": sendHtml(res, checkHtml({ script: dropMarkerAfter(600) })); return;
    case "/check403-in-place": sendHtml(res, checkHtml({ script: dropMarkerAfter(600) }), 403); return;
    case "/auto-zip": sendHtml(res, plainHtml("auto", moveTo("/file.zip", 50))); return;
    case "/auto-pdf": sendHtml(res, plainHtml("auto", moveTo("/attached.pdf", 50))); return;
    case "/check-auto-zip": sendHtml(res, checkHtml({ to: "/auto-zip" }), 403); return;
    case "/check-auto-pdf": sendHtml(res, checkHtml({ to: "/auto-pdf" }), 403); return;
    case "/check403-now-attached":
      sendHtml(res, checkHtml({ script: moveNow("/attached.pdf") }), 403);
      return;
    case "/file.zip": res.writeHead(200, { "content-type": "application/zip" }); res.end("PK"); return;
    default: sendHtml(res, plainHtml("unknown route"), 404);
  }
};

export interface TestServer {
  base: string;
  close(): Promise<void>;
}

export async function startServer(handler: RequestListener = handle): Promise<TestServer> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => { if (error) reject(error); else resolve(); });
        server.closeAllConnections();
      }),
  };
}

export async function rejection(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error("rejected with something that is not an Error", { cause: error });
  }
  throw new Error("expected a rejection");
}
