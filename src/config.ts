import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import yaml from "js-yaml";
import { RESERVED_FRONTMATTER_KEYS, WAIT_UNTIL_OPTIONS } from "./types.js";
import { ENGINE_NAMES, isEngineName } from "./engines/types.js";
import type { EngineName } from "./engines/types.js";
import type { ResolvedConfig, WaitUntilOption } from "./types.js";

export { RESERVED_FRONTMATTER_KEYS };

export function parseFields(raw: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const entry of raw) {
    const eq = entry.indexOf("=");
    if (eq === -1) {
      throw new Error(`Invalid --field "${entry}": expected key=value`);
    }
    const key = entry.slice(0, eq).trim();
    const rawValue = entry.slice(eq + 1);
    if (key.length === 0) {
      throw new Error(`Invalid --field "${entry}": key must not be empty`);
    }
    if (
      (RESERVED_FRONTMATTER_KEYS as readonly string[]).includes(key)
    ) {
      throw new Error(
        `--field key "${key}" is reserved. title/tags can be set via --title/--tag; ` +
        `the others (source, author, published, created, description) are extracted automatically.`,
      );
    }
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new Error(`--field key "${key}" is not allowed`);
    }
    result[key] = yaml.load(rawValue);
  }
  return result;
}

const DEFAULT_TIMEOUT = 30;
const DEFAULT_ENGINE: EngineName = "cloakbrowser";
const DEFAULT_WAIT_UNTIL: WaitUntilOption = "networkidle";
const REQUIRED_TAG = "clippings";

interface FileConfig {
  dest?: string;
  engine?: string;
  tags?: string[];
  timeout?: number;
  waitUntil?: WaitUntilOption;
}

interface CliOptions {
  dest?: string;
  engine?: string;
  tags?: string[];
  timeout?: number;
  waitUntil?: WaitUntilOption;
  headed?: boolean;
  selector?: string;
  title?: string;
  noSession?: boolean;
  dryRun?: boolean;
  blockImages?: boolean;
  blockFonts?: boolean;
  blockMedia?: boolean;
  raw?: boolean;
  proxy?: string;
  fields?: Record<string, unknown>;
}

function expandTilde(filePath: string): string {
  if (filePath.startsWith("~/")) {
    return resolve(homedir(), filePath.slice(2));
  }
  return filePath;
}

const SUPPORTED_PROXY_SCHEMES = ["http:", "https:"] as const;

function sanitizeProxyUrl(proxy: string): string {
  try {
    const parsed = new URL(proxy);
    if (parsed.username || parsed.password) {
      parsed.username = "***";
      parsed.password = "***";
    }
    return parsed.toString();
  } catch {
    return "<invalid URL>";
  }
}

function validateProxyUrl(proxy: string): void {
  let parsed: URL;
  try {
    parsed = new URL(proxy);
  } catch {
    throw new Error(`Invalid proxy URL: ${sanitizeProxyUrl(proxy)}`);
  }
  const scheme = parsed.protocol;
  if (
    !SUPPORTED_PROXY_SCHEMES.includes(
      scheme as (typeof SUPPORTED_PROXY_SCHEMES)[number],
    )
  ) {
    throw new Error(
      `Unsupported proxy scheme: "${scheme}" in ${sanitizeProxyUrl(proxy)}. Only HTTP and HTTPS proxies are supported.`,
    );
  }
}

const VALID_WAIT_UNTIL: readonly string[] = WAIT_UNTIL_OPTIONS;

function validateWaitUntil(value: string): WaitUntilOption {
  if (!VALID_WAIT_UNTIL.includes(value)) {
    throw new Error(
      `Invalid waitUntil value: "${value}". Must be one of: ${VALID_WAIT_UNTIL.join(", ")}`,
    );
  }
  return value as WaitUntilOption;
}

function validateEngineName(value: string): EngineName {
  if (!isEngineName(value)) {
    throw new Error(`Invalid engine: "${value}". Must be one of: ${ENGINE_NAMES.join(", ")}`);
  }
  return value;
}

export function validateTimeout(seconds: number): number {
  if (Number.isNaN(seconds) || seconds < 0) {
    throw new Error(`Invalid timeout: ${seconds}. Must be a number of seconds >= 0`);
  }
  return seconds;
}

function checkFileEngineType(config: Record<string, unknown>): string | undefined {
  if (config.engine !== undefined && typeof config.engine !== "string") {
    throw new Error(`Invalid engine in config file: expected string, got ${typeof config.engine}`);
  }
  return config.engine;
}

function loadConfigFile(configPath: string): FileConfig {
  const content = readFileSync(configPath, "utf-8");
  const parsed = yaml.load(content);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid config file: ${configPath}`);
  }
  const config = parsed as Record<string, unknown>;

  checkFileEngineType(config);
  if (config.timeout !== undefined && typeof config.timeout !== "number") {
    throw new Error(`Invalid timeout in config file: expected number, got ${typeof config.timeout}`);
  }
  if (config.dest !== undefined && typeof config.dest !== "string") {
    throw new Error(`Invalid dest in config file: expected string, got ${typeof config.dest}`);
  }
  if (config.waitUntil !== undefined) {
    if (typeof config.waitUntil !== "string") {
      throw new Error(`Invalid waitUntil in config file: expected string, got ${typeof config.waitUntil}`);
    }
    validateWaitUntil(config.waitUntil);
  }
  if (config.tags !== undefined) {
    if (!Array.isArray(config.tags) || !config.tags.every((t: unknown) => typeof t === "string")) {
      throw new Error("Invalid tags in config file: expected array of strings");
    }
  }

  return config;
}

export function resolveProxy(
  cliProxy: string | undefined,
  envProxy: string | undefined,
): string | null {
  const proxy = cliProxy ?? envProxy ?? null;
  if (proxy !== null) {
    validateProxyUrl(proxy);
  }
  return proxy;
}

export function resolveEngine(
  cli: string | undefined,
  env: string | undefined,
  file: string | undefined,
): EngineName {
  return validateEngineName(cli ?? env ?? file ?? DEFAULT_ENGINE);
}

/**
 * Read only `engine` from the config file. `login` never read the file before,
 * so unrelated mistakes (missing dest, bad timeout) must not start failing it.
 */
export function readConfigEngine(configPath: string | undefined): string | undefined {
  if (configPath === undefined) return undefined;
  const parsed = yaml.load(readFileSync(configPath, "utf-8"));
  if (parsed === null || parsed === undefined) return undefined;
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid config file: ${configPath}`);
  }
  return checkFileEngineType(parsed as Record<string, unknown>);
}

export function resolveConfig(
  cliOptions: CliOptions,
  configPath: string | undefined,
): ResolvedConfig {
  // Layer 1: Config file
  let fileConfig: FileConfig = {};
  if (configPath) {
    fileConfig = loadConfigFile(configPath);
  }

  // Layer 2: Environment variables
  const envDest = process.env.VAULT_FETCH_DEST;
  const envTimeout = process.env.VAULT_FETCH_TIMEOUT;
  const envProxy = process.env.VAULT_FETCH_PROXY;

  // Resolve each field: CLI > env > file > default
  const dest = cliOptions.dest ?? envDest ?? fileConfig.dest;
  if (dest === undefined) {
    throw new Error(
      "dest is required. Set via --dest, VAULT_FETCH_DEST, or config file.",
    );
  }

  let timeout: number;
  if (cliOptions.timeout !== undefined) {
    timeout = cliOptions.timeout;
  } else if (envTimeout !== undefined) {
    const parsed = Number(envTimeout);
    if (Number.isNaN(parsed)) {
      throw new Error(`Invalid VAULT_FETCH_TIMEOUT value: ${envTimeout}`);
    }
    timeout = parsed;
  } else {
    timeout = fileConfig.timeout ?? DEFAULT_TIMEOUT;
  }

  const rawWaitUntil = cliOptions.waitUntil ?? fileConfig.waitUntil ?? DEFAULT_WAIT_UNTIL;
  const waitUntil = validateWaitUntil(rawWaitUntil);

  // Merge tags: file tags + CLI tags + always clippings
  const allTags = [
    ...(fileConfig.tags ?? []),
    ...(cliOptions.tags ?? []),
    REQUIRED_TAG,
  ];
  const tags = [...new Set(allTags)];

  return {
    dest: expandTilde(dest),
    tags,
    timeout: validateTimeout(timeout),
    waitUntil,
    engine: resolveEngine(cliOptions.engine, process.env.VAULT_FETCH_ENGINE, fileConfig.engine),
    headed: cliOptions.headed ?? false,
    selector: cliOptions.selector ?? null,
    title: cliOptions.title ?? null,
    noSession: cliOptions.noSession ?? false,
    dryRun: cliOptions.dryRun ?? false,
    blockImages: cliOptions.blockImages ?? true,
    blockFonts: cliOptions.blockFonts ?? true,
    blockMedia: cliOptions.blockMedia ?? true,
    raw: cliOptions.raw ?? false,
    proxy: resolveProxy(cliOptions.proxy, envProxy),
    fields: cliOptions.fields ?? {},
  };
}
