import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { detectChallenge } from "../src/challenge.js";

const fixture = (name: string): string =>
  readFileSync(`tests/fixtures/${name}`, "utf-8");

const page = (head: string, body: string): string =>
  `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;

describe("detectChallenge: bot-check pages", () => {
  it("detects the stooq page as js-verify", () => {
    expect(detectChallenge(fixture("challenge-stooq.html"))).toBe("js-verify");
  });

  it("detects the marketscreener page as akamai", () => {
    expect(detectChallenge(fixture("challenge-marketscreener.html"))).toBe("akamai");
  });

  it("detects the Cloudflare page as cloudflare", () => {
    expect(detectChallenge(fixture("challenge-cloudflare.html"))).toBe("cloudflare");
  });

  it("detects a bare _cf_chl_opt assignment script", () => {
    const html = page("", "<script>window._cf_chl_opt={};</script>");
    expect(detectChallenge(html)).toBe("cloudflare");
  });

  it("detects the title Just a moment...", () => {
    expect(detectChallenge(page("<title>  Just a moment...  </title>", "<p>x</p>"))).toBe("cloudflare");
  });

  it("detects a title starting with Attention Required! | Cloudflare", () => {
    const html = page("<title>Attention Required! | Cloudflare</title>", "<p>x</p>");
    expect(detectChallenge(html)).toBe("cloudflare");
  });

  it("matches akamai http-equiv case-insensitively", () => {
    const html = page(
      `<meta http-equiv="Refresh" content="5; URL='/?bm-verify=T'">`,
      `<script>xhr.open("POST", "/_sec/verify?provider=interstitial");</script>`,
    );
    expect(detectChallenge(html)).toBe("akamai");
  });

  it.each(["", "text/javascript", "module", "MODULE"])('reads a script with type="%s"', (type) => {
    const html = page("", `<script type="${type}">window._cf_chl_opt = {};</script>`);
    expect(detectChallenge(html)).toBe("cloudflare");
  });
});

describe("detectChallenge: ordinary pages", () => {
  it("returns null for an empty string", () => {
    expect(detectChallenge("")).toBeNull();
  });

  it("returns null for the article fixture", () => {
    expect(detectChallenge(fixture("article.html"))).toBeNull();
  });

  it("returns null for an article titled Just a moment of peace", () => {
    expect(detectChallenge(page("<title>Just a moment of peace</title>", "<p>x</p>"))).toBeNull();
  });

  it("returns null when markers are quoted in a pre block", () => {
    const html = page(
      "<title>Notes</title>",
      "<pre>window._cf_chl_opt = {}\n/__verify\nbm-verify=abc\nprovider=interstitial</pre>" +
        "<noscript>requires JavaScript to verify your browser</noscript>",
    );
    expect(detectChallenge(html)).toBeNull();
  });

  it("returns null when markers are embedded in serialized script data", () => {
    const html = page(
      "",
      `<script>self.__next_f.push([1,"... window._cf_chl_opt = {} ..."])</script>`,
    );
    expect(detectChallenge(html)).toBeNull();
  });

  it("returns null when JSON-LD articleBody contains the markers", () => {
    const html = page(
      `<script type="application/ld+json">{"articleBody":"window._cf_chl_opt = {} /__verify provider=interstitial"}</script>`,
      "<p>x</p>",
    );
    expect(detectChallenge(html)).toBeNull();
  });

  it("returns null for a script that only loads challenge-platform", () => {
    const html = page("", `<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script><p>x</p>`);
    expect(detectChallenge(html)).toBeNull();
  });

  it("returns null for a login page with cf-turnstile", () => {
    const html = page("", `<div class="cf-turnstile" data-sitekey="k"></div><p>Log in</p>`);
    expect(detectChallenge(html)).toBeNull();
  });

  it.each(["text/template", "application/json"])("does not read a script of type %s", (type) => {
    const html = page("", `<script type="${type}">window._cf_chl_opt = {};</script>`);
    expect(detectChallenge(html)).toBeNull();
  });
});

describe("detectChallenge: two-condition kinds", () => {
  it("returns null for akamai with only the meta refresh", () => {
    const html = page(`<meta http-equiv="refresh" content="5; URL='/?bm-verify=T'">`, "<script>var a=1;</script>");
    expect(detectChallenge(html)).toBeNull();
  });

  it("returns null for akamai with only the interstitial script", () => {
    const html = page("", `<script>x("/_sec/verify?provider=interstitial")</script>`);
    expect(detectChallenge(html)).toBeNull();
  });

  it("returns null for js-verify with only the noscript text", () => {
    const html = page("", "<noscript>This site requires JavaScript to verify your browser.</noscript><script>var a=1;</script>");
    expect(detectChallenge(html)).toBeNull();
  });

  it("returns null for js-verify with only the /__verify script", () => {
    const html = page("", `<script>fetch("/__verify")</script>`);
    expect(detectChallenge(html)).toBeNull();
  });
});

describe("detectChallenge: diagnostics", () => {
  it("prints nothing for CSS that cannot be parsed", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      detectChallenge(page("<style>@media { } } a { : }{</style>", "<p>x</p>"));
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
