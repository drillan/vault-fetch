import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { cloakbrowser } from "../src/engines/cloakbrowser.js";
import { EngineError, HttpStatusError, SelectorError } from "../src/errors.js";
import {
  InvalidPdfDataError,
  buildBlockedResourceTypes,
  fetchPage,
  validatePdfBuffer,
} from "../src/fetcher.js";
import type { ResolvedConfig } from "../src/types.js";
import { PDF_BYTES, rejection, sendHtml, plainHtml, startServer } from "./helpers/check-server.js";
import type { TestServer } from "./helpers/check-server.js";

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected function to throw");
}

describe("buildBlockedResourceTypes", () => {
  it("includes all resource types when all blocking enabled", () => {
    const blocked = buildBlockedResourceTypes({
      blockImages: true,
      blockFonts: true,
      blockMedia: true,
    });
    expect(blocked).toEqual(new Set(["image", "font", "media"]));
  });

  it("excludes image when blockImages is false", () => {
    const blocked = buildBlockedResourceTypes({
      blockImages: false,
      blockFonts: true,
      blockMedia: true,
    });
    expect(blocked.has("image")).toBe(false);
    expect(blocked.has("font")).toBe(true);
    expect(blocked.has("media")).toBe(true);
  });

  it("excludes font when blockFonts is false", () => {
    const blocked = buildBlockedResourceTypes({
      blockImages: true,
      blockFonts: false,
      blockMedia: true,
    });
    expect(blocked.has("image")).toBe(true);
    expect(blocked.has("font")).toBe(false);
    expect(blocked.has("media")).toBe(true);
  });

  it("excludes media when blockMedia is false", () => {
    const blocked = buildBlockedResourceTypes({
      blockImages: true,
      blockFonts: true,
      blockMedia: false,
    });
    expect(blocked.has("image")).toBe(true);
    expect(blocked.has("font")).toBe(true);
    expect(blocked.has("media")).toBe(false);
  });

  it("returns empty set when all blocking disabled", () => {
    const blocked = buildBlockedResourceTypes({
      blockImages: false,
      blockFonts: false,
      blockMedia: false,
    });
    expect(blocked.size).toBe(0);
  });
});

describe("validatePdfBuffer", () => {
  it("accepts valid PDF buffer", () => {
    const validPdf = Buffer.from("%PDF-1.4 fake content");
    expect(() => { validatePdfBuffer(validPdf, "https://example.com/doc.pdf"); }).not.toThrow();
  });

  it("throws for empty buffer", () => {
    const empty = Buffer.alloc(0);
    expect(() => { validatePdfBuffer(empty, "https://example.com/doc.pdf"); }).toThrow(
      "Empty PDF response received from https://example.com/doc.pdf",
    );
  });

  it("throws for non-PDF data", () => {
    const html = Buffer.from("<html><body>Not a PDF</body></html>");
    expect(() => { validatePdfBuffer(html, "https://example.com/doc.pdf"); }).toThrow(
      "body is not valid PDF data",
    );
  });

  it("throws InvalidPdfDataError for an empty buffer", () => {
    const error = captureError(() => { validatePdfBuffer(Buffer.alloc(0), "https://example.com/doc.pdf"); });
    expect(error).toBeInstanceOf(InvalidPdfDataError);
  });

  it("throws InvalidPdfDataError for non-PDF data", () => {
    const html = Buffer.from("<html><body>Not a PDF</body></html>");
    const error = captureError(() => { validatePdfBuffer(html, "https://example.com/doc.pdf"); });
    expect(error).toBeInstanceOf(InvalidPdfDataError);
  });

  it("throws for PDF viewer HTML (Chromium inline PDF case)", () => {
    const viewerHtml = Buffer.from('<!DOCTYPE html><html><body><embed type="application/pdf"');
    expect(() => { validatePdfBuffer(viewerHtml, "https://example.com/doc.pdf"); }).toThrow(
      "body is not valid PDF data",
    );
  });
});

describe("fetchPage", () => {
  const LIMIT = 60_000;
  let server: TestServer;
  let sessionsDir: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    sessionsDir = mkdtempSync(join(tmpdir(), "vault-fetch-sessions-"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(sessionsDir, { recursive: true, force: true });
  });

  function config(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
    return {
      engine: "cloakbrowser",
      dest: sessionsDir,
      tags: [],
      timeout: 20,
      waitUntil: "domcontentloaded",
      headed: false,
      selector: null,
      title: null,
      noSession: false,
      dryRun: true,
      blockImages: true,
      blockFonts: true,
      blockMedia: true,
      raw: false,
      proxy: null,
      fields: {},
      ...overrides,
    };
  }

  it("throws HttpStatusError for a 404 page", async () => {
    const url = `${server.base}/missing`;
    const error = await rejection(fetchPage(url, config(), sessionsDir));
    expect(error).toBeInstanceOf(HttpStatusError);
    expect(error).toMatchObject({ status: 404, message: `HTTP 404 received from ${url}` });
  }, LIMIT);

  it("throws HttpStatusError when an attached PDF cannot be downloaded again", async () => {
    let requests = 0;
    const once = await startServer((req, res) => {
      if (req.url !== "/doc.pdf" || requests++ > 0) {
        sendHtml(res, plainHtml("gone"), 404);
        return;
      }
      res.writeHead(200, { "content-type": "application/pdf", "content-disposition": "attachment" });
      res.end(PDF_BYTES);
    });
    try {
      const url = `${once.base}/doc.pdf`;
      const error = await rejection(fetchPage(url, config(), sessionsDir));
      expect(error).toBeInstanceOf(HttpStatusError);
      expect(error).toMatchObject({
        status: 404,
        message: `HTTP 404 received when downloading PDF from ${url}`,
      });
    } finally {
      await once.close();
    }
  }, LIMIT);

  it("throws SelectorError when no element matches", async () => {
    const error = await rejection(
      fetchPage(`${server.base}/article`, config({ selector: ".absent" }), sessionsDir),
    );
    expect(error).toBeInstanceOf(SelectorError);
    expect(error.message).toBe("Selector not found: .absent");
  }, LIMIT);

  it.each(["div[", "p:no-such-pseudo"])("throws SelectorError for the invalid selector %s", async (selector) => {
    const error = await rejection(
      fetchPage(`${server.base}/article`, config({ selector }), sessionsDir),
    );
    expect(error).toBeInstanceOf(SelectorError);
    expect(error.message).toContain(selector);
  }, LIMIT);

  it("throws EngineError for an invalid URL before starting a browser", async () => {
    vi.stubEnv("CLOAKBROWSER_BINARY_PATH", join(sessionsDir, "no-such-browser"));
    const error = await rejection(fetchPage("not a url", config(), sessionsDir));
    expect(error).toBeInstanceOf(EngineError);
    expect(error.message).toBe("Invalid URL: not a url");
  }, LIMIT);

  it("throws EngineError for a session file that is not JSON", async () => {
    writeFileSync(join(sessionsDir, "127.0.0.1.json"), "not json");
    const error = await rejection(fetchPage(`${server.base}/article`, config(), sessionsDir));
    expect(error).toBeInstanceOf(EngineError);
    expect(error.message).toContain("127.0.0.1.json");
  }, LIMIT);

  it.each([
    ["/inline.pdf", "/inline.pdf"],
    ["/attached.pdf", "/attached.pdf"],
    ["/check-inline", "/inline.pdf"],
    ["/check-attached", "/attached.pdf"],
  ])("returns the exact PDF bytes for %s", async (path, finalPath) => {
    const url = server.base + path;
    const result = await fetchPage(url, config(), sessionsDir);
    if (result.kind !== "pdf") throw new Error("expected a PDF");
    expect(result.url).toBe(url);
    expect(result.finalUrl).toBe(server.base + finalPath);
    expect(result.pdfBuffer.equals(PDF_BYTES)).toBe(true);
  }, LIMIT);

  describe("when closing the browser fails", () => {
    let printed: string[];

    beforeEach(() => {
      const launch = cloakbrowser.launch.bind(cloakbrowser);
      vi.spyOn(cloakbrowser, "launch").mockImplementation(async (options) => {
        const launched = await launch(options);
        return {
          browser: launched.browser,
          close: async () => {
            await launched.close();
            throw new Error("close failed");
          },
        };
      });
      printed = [];
      vi.spyOn(console, "error").mockImplementation((message: unknown) => {
        printed.push(String(message));
      });
    });

    it("throws the fetch error and prints the close failure", async () => {
      const error = await rejection(fetchPage(`${server.base}/missing`, config(), sessionsDir));
      expect(error).toBeInstanceOf(HttpStatusError);
      expect(error.message).toBe(`HTTP 404 received from ${server.base}/missing`);
      expect(printed.join("\n")).toContain("close failed");
    }, LIMIT);

    it("throws the close failure when the fetch succeeded", async () => {
      const error = await rejection(fetchPage(`${server.base}/article`, config(), sessionsDir));
      expect(error).toBeInstanceOf(EngineError);
      expect(error.message).toBe("Failed to close the browser: close failed");
      expect(printed).toEqual([]);
    }, LIMIT);
  });

  it("returns the page a check leads to", async () => {
    const result = await fetchPage(`${server.base}/check403-article`, config(), sessionsDir);
    expect(result).toMatchObject({ kind: "html", finalUrl: `${server.base}/article` });
    if (result.kind !== "html") throw new Error("expected HTML");
    expect(result.html).toContain("<p>article</p>");
  }, LIMIT);
});
