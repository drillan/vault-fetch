import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EventEmitter } from "node:events";
import type { BrowserContext, Page } from "playwright-core";
import { cloakbrowser } from "../src/engines/cloakbrowser.js";
import type { LaunchedBrowser } from "../src/engines/types.js";
import { ChallengeError } from "../src/errors.js";
import { isPdfContentType, openPage } from "../src/navigation.js";
import type { OpenedPage } from "../src/navigation.js";
import type { WaitUntilOption } from "../src/types.js";
import { rejection, startServer } from "./helpers/check-server.js";
import type { TestServer } from "./helpers/check-server.js";

const LIMIT = 60_000;

describe("isPdfContentType", () => {
  it("returns true for application/pdf", () => {
    expect(isPdfContentType("application/pdf")).toBe(true);
  });

  it("returns true for application/pdf with charset", () => {
    expect(isPdfContentType("application/pdf; charset=utf-8")).toBe(true);
  });

  it("returns true regardless of case", () => {
    expect(isPdfContentType("Application/PDF")).toBe(true);
  });

  it("returns false for text/html", () => {
    expect(isPdfContentType("text/html")).toBe(false);
  });

  it("returns false for empty string", () => {
    expect(isPdfContentType("")).toBe(false);
  });
});

describe("openPage", () => {
  let launched: LaunchedBrowser;
  let server: TestServer;
  let context: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    server = await startServer();
    launched = await cloakbrowser.launch({ headless: true, loadResources: false });
  }, LIMIT);

  afterAll(async () => {
    await launched.close();
    await server.close();
  }, LIMIT);

  beforeEach(async () => {
    context = await launched.browser.newContext();
    page = await context.newPage();
  }, LIMIT);

  afterEach(async () => {
    await context.close();
  }, LIMIT);

  const open = (path: string, waitUntil: WaitUntilOption, timeoutMs = 20_000): Promise<OpenedPage> =>
    openPage(page, server.base + path, { waitUntil, timeoutMs });

  function summary(opened: OpenedPage): Record<string, unknown> {
    if (opened.kind === "download") {
      return { kind: opened.kind, path: new URL(opened.url).pathname, afterChallenge: opened.afterChallenge };
    }
    return {
      kind: opened.kind,
      path: new URL(opened.response.url()).pathname,
      status: opened.response.status(),
      afterChallenge: opened.afterChallenge,
    };
  }

  it("returns an ordinary page as it was opened", async () => {
    const opened = await open("/article", "networkidle");
    expect(summary(opened)).toEqual({ kind: "page", path: "/article", status: 200, afterChallenge: false });
  }, LIMIT);

  it("removes its listeners", async () => {
    const emitter = page as unknown as EventEmitter;
    const count = (): number[] => ["response", "framenavigated", "download"].map((name) => emitter.listenerCount(name));
    const before = count();
    await open("/article", "load");
    expect(count()).toEqual(before);
    await rejection(open("/silent", "load", 300));
    expect(count()).toEqual(before);
  }, LIMIT);

  it.each(["networkidle", "domcontentloaded", "load"] as const)(
    "returns the page shown after a 403 check clears (%s)",
    async (waitUntil) => {
      const opened = await open("/check403-article", waitUntil);
      expect(summary(opened)).toEqual({ kind: "page", path: "/article", status: 200, afterChallenge: true });
      expect(await page.content()).toContain("<p>article</p>");
    },
    LIMIT,
  );

  it("returns the 404 a check leads to", async () => {
    const opened = await open("/check-missing", "domcontentloaded");
    expect(summary(opened)).toEqual({ kind: "page", path: "/missing", status: 404, afterChallenge: true });
  }, LIMIT);

  it("returns the 404 when the check clears while networkidle is awaited", async () => {
    const opened = await open("/fast-missing", "networkidle");
    expect(summary(opened)).toEqual({ kind: "page", path: "/missing", status: 404, afterChallenge: true });
  }, LIMIT);

  it.each([
    ["/fast-inline", "networkidle"],
    ["/check-inline", "domcontentloaded"],
  ] as const)("returns the inline PDF after a check (%s, %s)", async (path, waitUntil) => {
    const opened = await open(path, waitUntil);
    expect(summary(opened)).toEqual({ kind: "page", path: "/inline.pdf", status: 200, afterChallenge: true });
    if (opened.kind !== "page") throw new Error("expected a page");
    expect(opened.response.headers()["content-type"]).toBe("application/pdf");
  }, LIMIT);

  it("waits again when one check leads to another", async () => {
    const opened = await open("/check-check-article", "domcontentloaded");
    expect(summary(opened)).toEqual({ kind: "page", path: "/article", status: 200, afterChallenge: true });
  }, LIMIT);

  it.each([
    ["/self-move200", 200],
    ["/self-move403", 403],
  ] as const)("keeps the first response when an ordinary page moves by itself (%s)", async (path, status) => {
    const opened = await open(path, "networkidle");
    expect(summary(opened)).toEqual({ kind: "page", path, status, afterChallenge: false });
    expect(new URL(page.url()).pathname).toBe("/article");
  }, LIMIT);

  describe.each(["networkidle", "domcontentloaded"] as const)("ordinary pages that move at once (%s)", (waitUntil) => {
    it("shows the article a 200 page moves to by script", async () => {
      const opened = await open("/now200", waitUntil);
      expect(summary(opened)).toEqual({ kind: "page", path: "/now200", status: 200, afterChallenge: false });
      await page.waitForURL("**/article");
      expect(await page.content()).toContain("<p>article</p>");
    }, LIMIT);

    it("keeps the 403 of a page that moves by script", async () => {
      const opened = await open("/now403", waitUntil);
      expect(summary(opened)).toEqual({ kind: "page", path: "/now403", status: 403, afterChallenge: false });
    }, LIMIT);

    it("accepts a meta refresh", async () => {
      const opened = await open("/refresh0", waitUntil);
      expect(summary(opened)).toEqual({ kind: "page", path: "/refresh0", status: 200, afterChallenge: false });
    }, LIMIT);

    it("does not wait for the body of a large page that moved", async () => {
      const started = Date.now();
      const opened = await open("/big-move", waitUntil);
      expect(summary(opened)).toEqual({ kind: "page", path: "/big-move", status: 200, afterChallenge: false });
      expect(Date.now() - started).toBeLessThan(8_000);
    }, LIMIT);

    it("fails when an unreadable first page led to an error page", async () => {
      const error = await rejection(open("/now-missing", waitUntil));
      expect(error.name).toBe("Error");
      expect(error.message).toContain("moved on, and its first page could not be read");
    }, LIMIT);
  });

  it.each([
    ["/check403-marker-gone-article", "domcontentloaded"],
    ["/check403-marker-gone-article", "networkidle"],
    ["/check403-marker-gone-early", "domcontentloaded"],
    ["/check403-marker-gone-early", "networkidle"],
  ] as const)("waits for the next page after the marker vanishes (%s, %s)", async (path, waitUntil) => {
    const opened = await open(path, waitUntil);
    expect(summary(opened)).toEqual({ kind: "page", path: "/article", status: 200, afterChallenge: true });
  }, LIMIT);

  it.each([
    ["/check-in-place", 200],
    ["/check403-in-place", 403],
  ] as const)("does not accept a check replaced in place (%s)", async (path, status) => {
    const error = await rejection(open(path, "domcontentloaded", 2_500));
    expect(error).toBeInstanceOf(ChallengeError);
    expect(error).toMatchObject({ kind: "js-verify", status });
  }, LIMIT);

  describe.each(["networkidle", "domcontentloaded"] as const)("downloads near a check (%s)", (waitUntil) => {
    it.each([
      ["/check-auto-zip", "/auto-zip"],
      ["/check-auto-pdf", "/auto-pdf"],
    ])("returns the page behind the check when that page starts a download (%s)", async (path, shown) => {
      const opened = await open(path, waitUntil);
      expect(summary(opened)).toEqual({ kind: "page", path: shown, status: 200, afterChallenge: true });
    }, LIMIT);

    it("returns the download a check starts at once", async () => {
      const opened = await open("/check403-now-attached", waitUntil, 3_000);
      expect(summary(opened)).toEqual({ kind: "download", path: "/attached.pdf", afterChallenge: true });
    }, LIMIT);
  });

  it.each([
    ["/check-attached", "domcontentloaded"],
    ["/fast-attached", "networkidle"],
  ] as const)("returns the URL of a download a check leads to (%s, %s)", async (path, waitUntil) => {
    const opened = await open(path, waitUntil);
    expect(summary(opened)).toEqual({ kind: "download", path: "/attached.pdf", afterChallenge: true });
  }, LIMIT);

  it("returns the requested URL for an attachment", async () => {
    const opened = await open("/attached.pdf", "networkidle");
    expect(summary(opened)).toEqual({ kind: "download", path: "/attached.pdf", afterChallenge: false });
  }, LIMIT);

  it("times out when the check clears but the next page never reaches networkidle", async () => {
    const error = await rejection(open("/check403-chatty", "networkidle", 3_000));
    expect(error.name).toBe("TimeoutError");
  }, LIMIT);

  it("waits for a check without a limit when the timeout is 0", async () => {
    const opened = await open("/check403-article", "domcontentloaded", 0);
    expect(summary(opened)).toEqual({ kind: "page", path: "/article", status: 200, afterChallenge: true });
  }, LIMIT);

  it("fails at the deadline when the check does not clear", async () => {
    const started = Date.now();
    const error = await rejection(open("/check-forever", "domcontentloaded", 2_000));
    const elapsed = Date.now() - started;
    expect(error).toBeInstanceOf(ChallengeError);
    expect(error).toMatchObject({ kind: "js-verify", status: 200 });
    expect(error.message).toContain("js-verify");
    expect(error.message).toContain(`${server.base}/check-forever`);
    expect(elapsed).toBeGreaterThanOrEqual(1_990);
    expect(elapsed).toBeLessThan(4_000);
  }, LIMIT);

  it("reports a check that keeps networkidle from being reached", async () => {
    const error = await rejection(open("/check-forever-chatty", "networkidle", 2_000));
    expect(error).toBeInstanceOf(ChallengeError);
    expect(error).toMatchObject({ kind: "js-verify", status: 200 });
  }, LIMIT);

  it.each(["/chatty", "/silent"])("passes on the timeout of goto when no check is shown (%s)", async (path) => {
    const error = await rejection(open(path, "networkidle", 2_000));
    expect(error.name).toBe("TimeoutError");
    expect(error.message).toContain("page.goto: Timeout 2000ms exceeded");
  }, LIMIT);

  it("returns an ordinary 403 without waiting", async () => {
    const started = Date.now();
    const opened = await open("/forbidden", "domcontentloaded");
    expect(summary(opened)).toEqual({ kind: "page", path: "/forbidden", status: 403, afterChallenge: false });
    expect(Date.now() - started).toBeLessThan(5_000);
  }, LIMIT);

  it("passes on a connection failure", async () => {
    const error = await rejection(
      openPage(page, "http://127.0.0.1:1/", { waitUntil: "load", timeoutMs: 20_000 }),
    );
    expect(error.name).toBe("Error");
    expect(error.message).toContain("page.goto: net::ERR_");
  }, LIMIT);

  it("fails at once when the page is closed during the wait", async () => {
    const started = Date.now();
    const failure = rejection(open("/check-forever", "domcontentloaded"));
    setTimeout(() => void page.close(), 1_000);
    const error = await failure;
    expect(error).not.toBeInstanceOf(ChallengeError);
    expect(error.message).toContain("has been closed");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, LIMIT);
});
