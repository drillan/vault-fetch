import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const launchMock = vi.fn();
vi.mock("cloakbrowser", () => ({ launch: launchMock }));

const { cloakbrowser } = await import("../../src/engines/cloakbrowser.js");

describe("cloakbrowser engine", () => {
  const originalAutoUpdate = process.env.CLOAKBROWSER_AUTO_UPDATE;
  const browser = { close: vi.fn() };

  beforeEach(() => {
    launchMock.mockReset();
    browser.close.mockReset();
    launchMock.mockResolvedValue(browser);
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
      return Promise.resolve(browser);
    });
    await cloakbrowser.launch({ headless: true, loadResources: false });
    expect(launchMock).toHaveBeenCalledOnce();
  });

  it("overrides a user-set auto-update value", async () => {
    process.env.CLOAKBROWSER_AUTO_UPDATE = "true";
    await cloakbrowser.launch({ headless: true, loadResources: false });
    expect(process.env.CLOAKBROWSER_AUTO_UPDATE).toBe("false");
  });

  it("never passes a proxy to the browser launch", async () => {
    await cloakbrowser.launch({ headless: false, loadResources: true });
    expect(launchMock).toHaveBeenCalledWith({ headless: false });
  });

  it("closes the underlying browser on close()", async () => {
    const launched = await cloakbrowser.launch({ headless: true, loadResources: false });
    expect(launched.browser).toBe(browser);
    await launched.close();
    expect(browser.close).toHaveBeenCalledOnce();
  });

  it("propagates a close() failure", async () => {
    browser.close.mockRejectedValue(new Error("close failed"));
    const launched = await cloakbrowser.launch({ headless: true, loadResources: false });
    await expect(launched.close()).rejects.toThrow("close failed");
  });
});
