import { describe, expect, it, vi } from "vitest";
import { getEngine, launchEngine } from "../../src/engines/index.js";
import { EngineError } from "../../src/errors.js";
import type { BrowserEngine } from "../../src/engines/types.js";

function fakeEngine(overrides: Partial<BrowserEngine>): BrowserEngine {
  return {
    name: "cloakbrowser",
    supportsHeaded: true,
    canReadPdfBody: true,
    launch: vi.fn(),
    ...overrides,
  };
}

describe("launchEngine", () => {
  it("refuses a visible window on an engine that cannot show one, without launching", async () => {
    const launch = vi.fn();
    const engine = fakeEngine({ supportsHeaded: false, launch });
    const error = await launchEngine(engine, { headless: false, loadResources: false }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(EngineError);
    expect((error as Error).message).toContain("cannot show a browser window");
    expect((error as Error).message).toContain("--engine cloakbrowser");
    expect(launch).not.toHaveBeenCalled();
  });

  it("wraps a launch failure in EngineError and keeps the original as cause", async () => {
    const original = new Error("boom");
    const engine = fakeEngine({ launch: vi.fn().mockRejectedValue(original) });
    const error = await launchEngine(engine, { headless: true, loadResources: false }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(EngineError);
    expect((error as Error).message).toContain("boom");
    expect((error as Error).cause).toBe(original);
  });

  it("does not re-wrap an error that already is an EngineError", async () => {
    const original = new EngineError("not installed");
    const engine = fakeEngine({ launch: vi.fn().mockRejectedValue(original) });
    await expect(
      launchEngine(engine, { headless: true, loadResources: false }),
    ).rejects.toBe(original);
  });

  it("returns the launched browser", async () => {
    const launched = { browser: {}, close: vi.fn() };
    const engine = fakeEngine({ launch: vi.fn().mockResolvedValue(launched) });
    await expect(
      launchEngine(engine, { headless: true, loadResources: false }),
    ).resolves.toBe(launched);
  });
});

describe("getEngine", () => {
  it("returns CloakBrowser, which can show a window and read PDF bodies", () => {
    const engine = getEngine("cloakbrowser");
    expect(engine.name).toBe("cloakbrowser");
    expect(engine.supportsHeaded).toBe(true);
    expect(engine.canReadPdfBody).toBe(true);
  });

  it("rejects an unknown name instead of substituting another engine", () => {
    expect(() => getEngine("firefox" as never)).toThrow(EngineError);
  });
});
