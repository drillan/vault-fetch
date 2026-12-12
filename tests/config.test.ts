import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readConfigEngine, resolveConfig, resolveEngine } from "../src/config.js";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

describe("resolveConfig", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `vault-fetch-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.VAULT_FETCH_DEST;
    delete process.env.VAULT_FETCH_TIMEOUT;
    delete process.env.VAULT_FETCH_PROXY;
    delete process.env.VAULT_FETCH_ENGINE;
  });

  it("throws when dest is not specified anywhere", () => {
    expect(() => resolveConfig({}, undefined)).toThrow("dest");
  });

  it("reads dest from config file", () => {
    const configPath = join(tmpDir, "config.yaml");
    writeFileSync(configPath, "dest: /vault/clippings\n");
    const config = resolveConfig({}, configPath);
    expect(config.dest).toBe("/vault/clippings");
  });

  it("env overrides config file", () => {
    const configPath = join(tmpDir, "config.yaml");
    writeFileSync(configPath, "dest: /from/file\n");
    process.env.VAULT_FETCH_DEST = "/from/env";
    const config = resolveConfig({}, configPath);
    expect(config.dest).toBe("/from/env");
  });

  it("CLI overrides env", () => {
    process.env.VAULT_FETCH_DEST = "/from/env";
    const config = resolveConfig({ dest: "/from/cli" }, undefined);
    expect(config.dest).toBe("/from/cli");
  });

  it("always includes clippings tag", () => {
    const config = resolveConfig({ dest: "/vault" }, undefined);
    expect(config.tags).toContain("clippings");
  });

  it("merges custom tags with clippings", () => {
    const config = resolveConfig({ dest: "/vault", tags: ["custom"] }, undefined);
    expect(config.tags).toContain("clippings");
    expect(config.tags).toContain("custom");
  });

  it("deduplicates clippings tag", () => {
    const config = resolveConfig({ dest: "/vault", tags: ["clippings", "other"] }, undefined);
    const clippingsCount = config.tags.filter((t: string) => t === "clippings").length;
    expect(clippingsCount).toBe(1);
  });

  it("applies default timeout when not specified", () => {
    const config = resolveConfig({ dest: "/vault" }, undefined);
    expect(config.timeout).toBe(30);
  });

  it("expands tilde in dest path", () => {
    const config = resolveConfig({ dest: "~/Documents/Vault" }, undefined);
    expect(config.dest).not.toContain("~");
    expect(config.dest).toContain("Documents/Vault");
  });

  it("throws on non-numeric VAULT_FETCH_TIMEOUT", () => {
    process.env.VAULT_FETCH_TIMEOUT = "abc";
    expect(() => resolveConfig({ dest: "/vault" }, undefined)).toThrow(
      "Invalid VAULT_FETCH_TIMEOUT",
    );
  });

  it("throws on invalid waitUntil value", () => {
    expect(() =>
      resolveConfig({ dest: "/vault", waitUntil: "invalid" as never }, undefined),
    ).toThrow("Invalid waitUntil value");
  });

  it("throws on invalid timeout type in config file", () => {
    const configPath = join(tmpDir, "config.yaml");
    writeFileSync(configPath, "dest: /vault\ntimeout: not-a-number\n");
    expect(() => resolveConfig({}, configPath)).toThrow("Invalid timeout in config file");
  });

  it("throws on invalid waitUntil in config file", () => {
    const configPath = join(tmpDir, "config.yaml");
    writeFileSync(configPath, "dest: /vault\nwaitUntil: invalid\n");
    expect(() => resolveConfig({}, configPath)).toThrow("Invalid waitUntil value");
  });

  it("throws when the config file's top level is an array", () => {
    const configPath = join(tmpDir, "config.yaml");
    writeFileSync(configPath, "- dest: /vault\n");
    expect(() => resolveConfig({ dest: "/from/cli" }, configPath)).toThrow("Invalid config file");
  });

  describe("resource blocking options", () => {
    it("defaults blockImages to true", () => {
      const config = resolveConfig({ dest: "/vault" }, undefined);
      expect(config.blockImages).toBe(true);
    });

    it("defaults blockFonts to true", () => {
      const config = resolveConfig({ dest: "/vault" }, undefined);
      expect(config.blockFonts).toBe(true);
    });

    it("defaults blockMedia to true", () => {
      const config = resolveConfig({ dest: "/vault" }, undefined);
      expect(config.blockMedia).toBe(true);
    });

    it("allows disabling blockImages via CLI", () => {
      const config = resolveConfig({ dest: "/vault", blockImages: false }, undefined);
      expect(config.blockImages).toBe(false);
    });

    it("allows disabling blockFonts via CLI", () => {
      const config = resolveConfig({ dest: "/vault", blockFonts: false }, undefined);
      expect(config.blockFonts).toBe(false);
    });

    it("allows disabling blockMedia via CLI", () => {
      const config = resolveConfig({ dest: "/vault", blockMedia: false }, undefined);
      expect(config.blockMedia).toBe(false);
    });
  });

  describe("title option", () => {
    it("defaults title to null", () => {
      const config = resolveConfig({ dest: "/vault" }, undefined);
      expect(config.title).toBeNull();
    });

    it("passes through title from CLI", () => {
      const config = resolveConfig({ dest: "/vault", title: "My Article" }, undefined);
      expect(config.title).toBe("My Article");
    });
  });

  describe("raw option", () => {
    it("defaults raw to false", () => {
      const config = resolveConfig({ dest: "/vault" }, undefined);
      expect(config.raw).toBe(false);
    });

    it("allows enabling raw via CLI", () => {
      const config = resolveConfig({ dest: "/vault", raw: true }, undefined);
      expect(config.raw).toBe(true);
    });
  });

  describe("proxy option", () => {
    it("defaults proxy to null", () => {
      const config = resolveConfig({ dest: "/vault" }, undefined);
      expect(config.proxy).toBeNull();
    });

    it("reads proxy from CLI", () => {
      const config = resolveConfig({ dest: "/vault", proxy: "http://proxy:8080" }, undefined);
      expect(config.proxy).toBe("http://proxy:8080");
    });

    it("reads proxy from VAULT_FETCH_PROXY env var", () => {
      process.env.VAULT_FETCH_PROXY = "http://env-proxy:3128";
      const config = resolveConfig({ dest: "/vault" }, undefined);
      expect(config.proxy).toBe("http://env-proxy:3128");
    });

    it("CLI --proxy overrides env var", () => {
      process.env.VAULT_FETCH_PROXY = "http://env-proxy:3128";
      const config = resolveConfig({ dest: "/vault", proxy: "http://cli-proxy:9090" }, undefined);
      expect(config.proxy).toBe("http://cli-proxy:9090");
    });

    it("accepts https proxy", () => {
      const config = resolveConfig({ dest: "/vault", proxy: "https://secure:443" }, undefined);
      expect(config.proxy).toBe("https://secure:443");
    });

    it("throws for socks5 scheme", () => {
      expect(() =>
        resolveConfig({ dest: "/vault", proxy: "socks5://proxy:1080" }, undefined),
      ).toThrow("Unsupported proxy scheme");
    });

    it("sanitizes credentials in socks5 error message", () => {
      expect(() =>
        resolveConfig({ dest: "/vault", proxy: "socks5://user:secret@proxy:1080" }, undefined),
      ).toThrow(/\*\*\*/);
    });

    it("throws for invalid URL", () => {
      expect(() =>
        resolveConfig({ dest: "/vault", proxy: "not-a-url" }, undefined),
      ).toThrow("Invalid proxy URL");
    });
  });
});

describe("resolveEngine", () => {
  it("defaults to cloakbrowser", () => {
    expect(resolveEngine(undefined, undefined, undefined)).toBe("cloakbrowser");
  });

  it("prefers the CLI value over a bad env and file value", () => {
    expect(resolveEngine("cloakbrowser", "firefox", "chrome")).toBe("cloakbrowser");
  });

  it("prefers the env value over a bad file value", () => {
    expect(resolveEngine(undefined, "cloakbrowser", "chrome")).toBe("cloakbrowser");
  });

  it("uses the file value when nothing else is set", () => {
    expect(resolveEngine(undefined, undefined, "cloakbrowser")).toBe("cloakbrowser");
  });

  it("prefers the CLI value moli over the env and file values", () => {
    expect(resolveEngine("moli", "cloakbrowser", "cloakbrowser")).toBe("moli");
  });

  it("prefers the env value moli over the file value", () => {
    expect(resolveEngine(undefined, "moli", "cloakbrowser")).toBe("moli");
  });

  it("uses the file value moli when nothing else is set", () => {
    expect(resolveEngine(undefined, undefined, "moli")).toBe("moli");
  });

  it("prefers the CLI value cloakbrowser over an env value moli", () => {
    expect(resolveEngine("cloakbrowser", "moli", undefined)).toBe("cloakbrowser");
  });

  it("rejects an invalid env value", () => {
    expect(() => resolveEngine(undefined, "firefox", undefined)).toThrow('Invalid engine: "firefox"');
  });

  it("rejects an invalid file value", () => {
    expect(() => resolveEngine(undefined, undefined, "firefox")).toThrow('Invalid engine: "firefox"');
  });

  it("rejects an invalid CLI value and lists the valid names", () => {
    expect(() => resolveEngine("firefox", undefined, undefined)).toThrow(
      /Invalid engine: "firefox".*cloakbrowser/,
    );
  });
});

describe("engine in the config file", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `vault-fetch-engine-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.VAULT_FETCH_ENGINE;
  });

  function write(content: string): string {
    const path = join(tmpDir, "config.yaml");
    writeFileSync(path, content);
    return path;
  }

  it("rejects a non-string engine", () => {
    expect(() => readConfigEngine(write("engine: 1\n"))).toThrow("Invalid engine in config file");
  });

  it("returns undefined without a path", () => {
    expect(readConfigEngine(undefined)).toBeUndefined();
  });

  it("returns the engine string", () => {
    expect(readConfigEngine(write("engine: cloakbrowser\n"))).toBe("cloakbrowser");
  });

  it.each([
    ["no dest", "engine: cloakbrowser\n"],
    ["unrelated invalid timeout", "timeout: abc\n"],
    ["empty file", ""],
  ])("does not fail on %s", (_label, content) => {
    expect(() => readConfigEngine(write(content))).not.toThrow();
  });

  it("fails on a YAML syntax error", () => {
    expect(() => readConfigEngine(write("engine: [unclosed\n"))).toThrow();
  });

  it("resolveConfig carries the engine from the file", () => {
    const config = resolveConfig({}, write("dest: /v\nengine: cloakbrowser\n"));
    expect(config.engine).toBe("cloakbrowser");
  });

  it("resolveConfig rejects a non-string engine in the file", () => {
    expect(() => resolveConfig({}, write("dest: /v\nengine: 1\n"))).toThrow(
      "Invalid engine in config file",
    );
  });

  it("resolveConfig rejects an invalid VAULT_FETCH_ENGINE", () => {
    process.env.VAULT_FETCH_ENGINE = "firefox";
    expect(() => resolveConfig({ dest: "/v" }, undefined)).toThrow('Invalid engine: "firefox"');
  });
});

describe("resolveConfig timeout validation", () => {
  it("rejects NaN", () => {
    expect(() => resolveConfig({ dest: "/v", timeout: Number.NaN }, undefined)).toThrow("timeout");
  });

  it("rejects a negative value", () => {
    expect(() => resolveConfig({ dest: "/v", timeout: -1 }, undefined)).toThrow("timeout");
  });

  it("accepts 0", () => {
    expect(resolveConfig({ dest: "/v", timeout: 0 }, undefined).timeout).toBe(0);
  });
});
