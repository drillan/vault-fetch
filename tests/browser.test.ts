import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const launchMock = vi.fn();
vi.mock("cloakbrowser", () => ({ launch: launchMock }));

const { launchBrowser, toContextProxy } = await import("../src/browser.js");

describe("toContextProxy", () => {
  it("splits credentials out of the server URL", () => {
    expect(toContextProxy("http://user:secret@proxy.example:8080")).toEqual({
      server: "http://proxy.example:8080",
      username: "user",
      password: "secret",
    });
  });

  it("decodes percent-encoded credentials", () => {
    expect(toContextProxy("http://us%40er:p%3Ass@proxy.example:8080")).toEqual({
      server: "http://proxy.example:8080",
      username: "us@er",
      password: "p:ss",
    });
  });

  it("returns only the server when the URL has no credentials", () => {
    expect(toContextProxy("https://proxy.example:3128")).toEqual({
      server: "https://proxy.example:3128",
    });
  });
});

describe("launchBrowser", () => {
  const originalAutoUpdate = process.env.CLOAKBROWSER_AUTO_UPDATE;

  beforeEach(() => {
    launchMock.mockReset();
    launchMock.mockResolvedValue({});
    delete process.env.CLOAKBROWSER_AUTO_UPDATE;
  });

  afterEach(() => {
    if (originalAutoUpdate === undefined) {
      delete process.env.CLOAKBROWSER_AUTO_UPDATE;
    } else {
      process.env.CLOAKBROWSER_AUTO_UPDATE = originalAutoUpdate;
    }
  });

  it("disables CloakBrowser auto-update before launching", async () => {
    launchMock.mockImplementation(() => {
      expect(process.env.CLOAKBROWSER_AUTO_UPDATE).toBe("false");
      return Promise.resolve({});
    });
    await launchBrowser({ headless: true });
    expect(launchMock).toHaveBeenCalledOnce();
  });

  it("overrides a user-set auto-update value", async () => {
    process.env.CLOAKBROWSER_AUTO_UPDATE = "true";
    await launchBrowser({ headless: true });
    expect(process.env.CLOAKBROWSER_AUTO_UPDATE).toBe("false");
  });

  it("never passes a proxy to the browser launch", async () => {
    await launchBrowser({ headless: false });
    expect(launchMock).toHaveBeenCalledWith({ headless: false });
  });
});
