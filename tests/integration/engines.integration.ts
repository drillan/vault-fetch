import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getEngine, launchEngine } from "../../src/engines/index.js";
import { ENGINE_NAMES } from "../../src/engines/types.js";
import type { EngineName } from "../../src/engines/types.js";
import { ChallengeError, HttpStatusError, SelectorError } from "../../src/errors.js";
import { fetchPage } from "../../src/fetcher.js";
import { getSessionPath } from "../../src/session.js";
import type { FetchResult, ResolvedConfig, WaitUntilOption } from "../../src/types.js";
import { startAuthProxy } from "../helpers/auth-proxy.js";
import type { AuthProxy } from "../helpers/auth-proxy.js";
import { PDF_BYTES, checkHtml, plainHtml, rejection, sendHtml, startServer } from "../helpers/check-server.js";
import type { TestServer } from "../helpers/check-server.js";
import { childrenOf, descendantsOf, eventually, stillRunning } from "../helpers/processes.js";
import type { ProcessInfo } from "../helpers/processes.js";

const CLI = join(import.meta.dirname, "..", "..", "dist", "cli.js");
const LIMIT = 60_000;
/** Resolved by the test proxy only. */
const PROXIED_ORIGIN = "http://vault-fetch.test";
const LARGE_PDF = Buffer.concat([PDF_BYTES, randomBytes(3 * 1024 * 1024)]);
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function enginesUnderTest(): EngineName[] {
  const value = process.env.VAULT_FETCH_TEST_ENGINES;
  if (value === undefined) return [...ENGINE_NAMES];
  return value.split(",").map((name) => {
    const engine = ENGINE_NAMES.find((known) => known === name.trim());
    if (engine === undefined) throw new Error(`VAULT_FETCH_TEST_ENGINES names an unknown engine: "${name}"`);
    return engine;
  });
}

const ARTICLE =
  "<!DOCTYPE html><html><head><title>Article</title></head><body><article><h1>Article</h1>" +
  `<p>${"This paragraph is long enough to be taken for the body of an article. ".repeat(12)}</p>`.repeat(3) +
  '<div id="part"><b>selected</b></div></article></body></html>';

const LATE =
  "<!DOCTYPE html><html><head><title>late</title></head><body><p>first</p><script>" +
  'fetch("/late-text").then((r) => r.text()).then((text) => { document.body.append(text); });' +
  "</script></body></html>";

const RESOURCES =
  '<!DOCTYPE html><html><head><title>resources</title><style>@font-face { font-family: "T"; src: url("/font.woff2") format("woff2"); }' +
  'p { font-family: "T"; }</style></head><body><p>text</p><img src="/pixel.png" alt=""></body></html>';

const SHOW_STORAGE =
  '<!DOCTYPE html><html><head><title>session</title></head><body><p id="cookie">COOKIE</p><p id="stored"></p><script>' +
  'document.getElementById("stored").textContent = String(localStorage.getItem("token"));</script></body></html>';

const STORE =
  "<!DOCTYPE html><html><head><title>store</title></head><body><script>" +
  'localStorage.setItem("token", "stored-token");</script></body></html>';

let requests: string[] = [];
let reloadVisits = 0;

function sendPdf(res: ServerResponse, body: Buffer, disposition: "inline" | "attachment"): void {
  res.writeHead(200, {
    "content-type": "application/pdf",
    "content-disposition": `${disposition}; filename="doc.pdf"`,
    "content-length": body.length,
  });
  res.end(body);
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  requests.push(path);
  switch (path) {
    case "/article": sendHtml(res, ARTICLE); return;
    case "/redirect": res.writeHead(302, { location: "/article" }).end(); return;
    case "/late": sendHtml(res, LATE); return;
    case "/late-text":
      setTimeout(() => { res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("LATE-日本語"); }, 300);
      return;
    case "/resources": sendHtml(res, RESOURCES); return;
    case "/pixel.png": res.writeHead(200, { "content-type": "image/png" }).end(PIXEL); return;
    case "/font.woff2": res.writeHead(200, { "content-type": "font/woff2" }).end("not a font"); return;
    case "/attached.pdf": sendPdf(res, PDF_BYTES, "attachment"); return;
    case "/inline.pdf": sendPdf(res, PDF_BYTES, "inline"); return;
    case "/large.pdf": sendPdf(res, LARGE_PDF, "inline"); return;
    case "/show-storage": sendHtml(res, SHOW_STORAGE.replace("COOKIE", req.headers.cookie ?? "no cookie")); return;
    case "/store":
      res.setHeader("set-cookie", "sid=stored-cookie; Path=/; Max-Age=3600");
      sendHtml(res, STORE);
      return;
    case "/check-reload":
      reloadVisits += 1;
      if (reloadVisits > 1) sendHtml(res, plainHtml("behind the check"));
      else sendHtml(res, checkHtml({ script: "setTimeout(() => { location.reload(); }, 500);" }), 403);
      return;
    case "/silent": return;
    default: sendHtml(res, plainHtml("missing"), 404);
  }
}

function pdfOf(result: FetchResult): Buffer {
  if (result.kind !== "pdf") throw new Error("expected a PDF");
  return result.pdfBuffer;
}

function htmlOf(result: FetchResult): string {
  if (result.kind !== "html") throw new Error("expected HTML");
  return result.html;
}

describe.each(enginesUnderTest())("%s", (engine) => {
  let pages: TestServer;
  let checks: TestServer;
  let dir: string;

  beforeAll(async () => {
    pages = await startServer(handle);
    checks = await startServer();
  });

  afterAll(async () => {
    await pages.close();
    await checks.close();
  });

  beforeEach(() => {
    requests = [];
    reloadVisits = 0;
    dir = mkdtempSync(join(tmpdir(), "vault-fetch-engines-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function get(url: string, overrides: Partial<ResolvedConfig> = {}): Promise<FetchResult> {
    const config: ResolvedConfig = {
      engine, dest: dir, tags: [], timeout: 30, waitUntil: "load", headed: false, selector: null,
      title: null, noSession: false, dryRun: true, blockImages: true, blockFonts: true, blockMedia: true,
      raw: false, proxy: null, fields: {}, ...overrides,
    };
    return fetchPage(url, config, dir);
  }

  function startCli(url: string, env: Record<string, string> = {}) {
    const child = spawn("node", [CLI, "fetch", url, "--engine", engine, "--dry-run", "--dest", dir], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        CLOAKBROWSER_CACHE_DIR: join(homedir(), ".cloakbrowser"),
        // With HOME moved, Camoufox would look for its browser below the temporary one.
        XDG_CACHE_HOME: process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>(
      (resolve) => { child.on("close", (code, signal) => { resolve({ code, signal, stdout, stderr }); }); },
    );
    return { child, closed };
  }

  describe("pages", () => {
    it.each<WaitUntilOption>(["domcontentloaded", "load"])("opens a page with --wait-until %s", async (waitUntil) => {
      const result = await get(`${pages.base}/article`, { waitUntil });
      expect(htmlOf(result)).toContain("long enough to be taken");
    }, LIMIT);

    it("waits with networkidle for text that arrives late", async () => {
      expect(htmlOf(await get(`${pages.base}/late`, { waitUntil: "networkidle" }))).toContain("LATE-日本語");
    }, LIMIT);

    it("returns only the part --selector matches", async () => {
      expect(htmlOf(await get(`${pages.base}/article`, { selector: "#part" }))).toBe("<b>selected</b>");
    }, LIMIT);

    it.each(["#no-such-part", "p["])("rejects the selector %s", async (selector) => {
      expect(await rejection(get(`${pages.base}/article`, { selector }))).toBeInstanceOf(SelectorError);
    }, LIMIT);

    it("reports the URL a redirect led to", async () => {
      expect((await get(`${pages.base}/redirect`)).finalUrl).toBe(`${pages.base}/article`);
    }, LIMIT);

    it("fails on a 404", async () => {
      const error = await rejection(get(`${pages.base}/missing`));
      expect(error).toBeInstanceOf(HttpStatusError);
      expect(error.message).toBe(`HTTP 404 received from ${pages.base}/missing`);
    }, LIMIT);

    it("gives up on a server that never answers", async () => {
      const started = Date.now();
      const error = await rejection(get(`${pages.base}/silent`, { timeout: 2 }));
      expect(error.name).toBe("TimeoutError");
      expect(Date.now() - started).toBeLessThan(15_000);
    }, LIMIT);
  });

  describe("resources", () => {
    it("requests neither images nor fonts by default", async () => {
      await get(`${pages.base}/resources`, { waitUntil: "networkidle" });
      expect(requests).toContain("/resources");
      expect(requests).not.toContain("/pixel.png");
      expect(requests).not.toContain("/font.woff2");
    }, LIMIT);

    it("requests images but still no fonts with --no-block-images", async () => {
      await get(`${pages.base}/resources`, { waitUntil: "networkidle", blockImages: false });
      expect(requests).toContain("/pixel.png");
      expect(requests).not.toContain("/font.woff2");
    }, LIMIT);

    it("requests fonts with --no-block-fonts", async () => {
      await get(`${pages.base}/resources`, { waitUntil: "networkidle", blockFonts: false });
      expect(requests).toContain("/font.woff2");
      expect(requests).not.toContain("/pixel.png");
    }, LIMIT);
  });

  describe("PDF", () => {
    it.each([
      ["attached", "/attached.pdf", PDF_BYTES],
      ["inline", "/inline.pdf", PDF_BYTES],
      ["3 MB inline", "/large.pdf", LARGE_PDF],
    ])("returns the %s file byte for byte", async (_label, path, expected) => {
      expect(pdfOf(await get(pages.base + path)).equals(expected)).toBe(true);
    }, LIMIT);
  });

  describe("sessions", () => {
    it("sends the cookies and the localStorage of a saved session", async () => {
      const state = {
        cookies: [{
          name: "sid", value: "saved-cookie", domain: "127.0.0.1", path: "/",
          expires: -1, httpOnly: false, secure: false, sameSite: "Lax",
        }],
        origins: [{ origin: pages.base, localStorage: [{ name: "token", value: "saved-token" }] }],
      };
      writeFileSync(getSessionPath(pages.base, dir), JSON.stringify(state));
      const html = htmlOf(await get(`${pages.base}/show-storage`));
      expect(html).toContain("sid=saved-cookie");
      expect(html).toContain("saved-token");
    }, LIMIT);

    it("saves a session that a later fetch can use", async () => {
      const path = getSessionPath(pages.base, dir);
      const launched = await launchEngine(getEngine(engine), { headless: true, loadResources: true });
      try {
        const context = await launched.browser.newContext();
        const page = await context.newPage();
        await page.goto(`${pages.base}/store`);
        await context.storageState({ path });
      } finally {
        await launched.close();
      }
      expect(readFileSync(path, "utf-8")).toContain("stored-cookie");
      const html = htmlOf(await get(`${pages.base}/show-storage`));
      expect(html).toContain("sid=stored-cookie");
      expect(html).toContain("stored-token");
    }, LIMIT);
  });

  describe("through a proxy with a password", () => {
    let proxy: AuthProxy;

    beforeEach(async () => {
      proxy = await startAuthProxy(Number(new URL(pages.base).port), "user", "p@ss:word");
    });

    afterEach(async () => {
      await proxy.close();
    });

    it("fetches a page", async () => {
      const result = await get(`${PROXIED_ORIGIN}/article`, { proxy: proxy.url });
      expect(htmlOf(result)).toContain("long enough to be taken");
      expect(proxy.served.length).toBeGreaterThan(0);
    }, LIMIT);

    it.each([
      ["attached", "/attached.pdf", PDF_BYTES],
      ["inline", "/inline.pdf", PDF_BYTES],
    ])("fetches an %s PDF", async (_label, path, expected) => {
      const result = await get(PROXIED_ORIGIN + path, { proxy: proxy.url });
      expect(pdfOf(result).equals(expected)).toBe(true);
    }, LIMIT);
  });

  describe("bot checks", () => {
    it("passes a check that leads to an article", async () => {
      const result = await get(`${checks.base}/check403-article`);
      expect(htmlOf(result)).toContain("<p>article</p>");
      expect(result.finalUrl).toBe(`${checks.base}/article`);
    }, LIMIT);

    it("passes a check that reloads its own URL", async () => {
      const result = await get(`${pages.base}/check-reload`);
      expect(htmlOf(result)).toContain("<p>behind the check</p>");
      expect(result.finalUrl).toBe(`${pages.base}/check-reload`);
    }, LIMIT);

    it("reports the 404 behind a check", async () => {
      const error = await rejection(get(`${checks.base}/check-missing`));
      expect(error).toBeInstanceOf(HttpStatusError);
      expect(error).toMatchObject({ status: 404 });
    }, LIMIT);

    it.each(["/check-inline", "/check-attached"])("returns the PDF behind %s", async (path) => {
      expect(pdfOf(await get(checks.base + path)).equals(PDF_BYTES)).toBe(true);
    }, LIMIT);

    it("fails when the check does not clear", async () => {
      const error = await rejection(get(`${checks.base}/check-forever`, { timeout: 3 }));
      expect(error).toBeInstanceOf(ChallengeError);
      expect(error).toMatchObject({ kind: "js-verify" });
    }, LIMIT);
  });

  describe("command line and processes", () => {
    it("prints nothing before the frontmatter with --dry-run", async () => {
      const { code, stdout, stderr } = await startCli(`${pages.base}/article`).closed;
      expect(stderr).not.toContain("Error");
      expect(code).toBe(0);
      expect(stdout.startsWith("---\n")).toBe(true);
      expect(stdout).toContain("long enough to be taken");
    }, LIMIT);

    it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("ends by %s during a fetch, with no record and no process left", async (signal) => {
      const tmp = join(dir, "tmp");
      mkdirSync(tmp);
      const { child, closed } = startCli(`${pages.base}/silent`, { TMPDIR: tmp });
      try {
        await eventually(() => requests.includes("/silent"), 30_000, "the page was requested");
        if (child.pid === undefined) throw new Error("the CLI did not start");
        const own = await descendantsOf(child.pid);
        expect(own.length).toBeGreaterThan(0);
        child.kill(signal);
        expect(await closed).toMatchObject({ code: null, signal, stdout: "" });
        await eventually(async () => (await stillRunning(own)).length === 0, 2_000, `${engine} is gone`);
        expect(existsSync(join(dir, ".config", "vault-fetch", "history.jsonl"))).toBe(false);
        expect(readdirSync(tmp).filter((name) => name.startsWith("playwright"))).toEqual([]);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
    }, LIMIT);

    it.each([
      ["a page was fetched", "/late", "networkidle", 30],
      ["the time limit was reached", "/silent", "load", 2],
    ] as const)("leaves no process behind after %s", async (_label, path, waitUntil, timeout) => {
      const before = new Set((await descendantsOf(process.pid)).map(({ pid }) => pid));
      const seen = new Map<number, ProcessInfo>();
      const running = new AbortController();
      const fetching = get(pages.base + path, { waitUntil, timeout }).then(
        () => "fetched",
        (error: unknown) => (error instanceof Error ? error.name : "not an Error"),
      ).finally(() => { running.abort(); });
      // Recorded while they run: a leftover that lost its parent is no longer a descendant.
      while (!running.signal.aborted) {
        for (const found of await descendantsOf(process.pid)) {
          if (!before.has(found.pid)) seen.set(found.pid, found);
        }
      }
      expect(await fetching).toBe(path === "/silent" ? "TimeoutError" : "fetched");
      expect(seen.size).toBeGreaterThan(0);
      await eventually(async () => (await stillRunning([...seen.values()])).length === 0, 5_000, `${engine} is gone`);
    }, LIMIT);
  });

  if (engine !== "moli") return;

  describe("moli's own process", () => {
    it("fails at once when moli is killed during a fetch", async () => {
      const fetching = rejection(get(`${pages.base}/silent`, { timeout: 30 }));
      await eventually(() => requests.includes("/silent"), 20_000, "the page was requested");
      const own = (await childrenOf(process.pid)).filter(({ command }) => command === "moli");
      expect(own).toHaveLength(1);
      const killed = Date.now();
      process.kill(own[0].pid, "SIGKILL");
      const error = await fetching;
      expect(Date.now() - killed).toBeLessThan(5_000);
      expect(error.name).not.toBe("TimeoutError");
    }, LIMIT);

    it("is reached directly when the environment names a proxy", async () => {
      const dead = "http://127.0.0.1:1";
      const { stderr } = await startCli(`${pages.base}/article`, {
        HTTP_PROXY: dead, http_proxy: dead, ALL_PROXY: dead, all_proxy: dead, NODE_USE_ENV_PROXY: "1",
      }).closed;
      expect(stderr).not.toContain("moli");
    }, LIMIT);
  });
});
