import { Command } from "commander";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseFields,
  readConfigEngine,
  resolveConfig,
  resolveEngine,
  resolveProxy,
  validateTimeout,
} from "./config.js";
import { getConfigDir } from "./paths.js";
import { toContextProxy } from "./browser.js";
import { getEngine, launchEngine } from "./engines/index.js";
import { fetchPage } from "./fetcher.js";
import { extract, extractMetadata } from "./extractor.js";
import { convertToMarkdown } from "./converter.js";
import { writeMarkdownFile, buildFrontmatter } from "./writer.js";
import {
  getSessionDir,
  getSessionPath,
  ensureSessionDir,
} from "./session.js";
import { ENGINE_NAMES } from "./engines/types.js";
import type { LaunchedBrowser } from "./engines/types.js";
import { OptionError, errorText } from "./errors.js";
import {
  appendHistory,
  classifyFailure,
  formatHistory,
  getHistoryPath,
  parseHostArgument,
  readHistory,
  summarizeHistory,
} from "./history.js";
import type { Outcome } from "./history.js";
import { interruptible, uninterrupted } from "./interrupt.js";
import type { Metadata, ResolvedConfig, WaitUntilOption } from "./types.js";

const CONFIG_PATH = join(getConfigDir(), "config.yaml");

// Single source of truth: read the version from package.json (shipped alongside
// dist via the "files" allowlist) so the CLI never drifts from the published
// version. import.meta.url resolves to dist/cli.js at runtime; ../ is the
// package root in both the built output and the src tree.
const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
) as { version: string };

interface Converted {
  markdown: string;
  metadata: Metadata;
}

async function fetchAndConvert(url: string, config: ResolvedConfig): Promise<Converted> {
  const fetchResult = await interruptible(() => fetchPage(url, config, getSessionDir()));
  let markdown: string;
  let metadata: Metadata;

  if (fetchResult.kind === "pdf") {
    if (config.selector) {
      throw new OptionError("--selector cannot be used with PDF URLs.");
    }
    if (config.raw) {
      throw new OptionError("--raw cannot be used with PDF URLs.");
    }
    const { convertPdfToMarkdown } = await import("./pdf-converter.js");
    const pdfResult = await convertPdfToMarkdown(fetchResult.pdfBuffer, fetchResult.finalUrl);
    markdown = pdfResult.markdown;
    metadata = pdfResult.metadata;
  } else if (config.selector) {
    // --selector mode: skip Readability, extract metadata from full page
    metadata = extractMetadata(fetchResult.fullHtml, fetchResult.finalUrl);
    markdown = convertToMarkdown(fetchResult.html);
  } else if (config.raw) {
    // --raw mode: skip Readability, convert full page HTML directly
    metadata = extractMetadata(fetchResult.fullHtml, fetchResult.finalUrl);
    markdown = convertToMarkdown(fetchResult.fullHtml);
  } else {
    const result = extract(fetchResult.html, fetchResult.finalUrl);
    metadata = result.metadata;
    markdown = convertToMarkdown(result.content);
  }

  if (config.title !== null) {
    metadata = { ...metadata, title: config.title };
  }
  return { markdown, metadata };
}

function outputMarkdown({ markdown, metadata }: Converted, config: ResolvedConfig): void {
  if (config.dryRun) {
    const frontmatter = buildFrontmatter(metadata, config.tags, config.fields);
    process.stdout.write(`${frontmatter}\n\n${markdown}\n`);
  } else {
    const filePath = writeMarkdownFile(config.dest, metadata, markdown, config.tags, config.fields);
    console.error(`Saved: ${filePath}`);
  }
}

/** Only http(s) fetches are recorded; the host is what URL gives, redirects not followed. */
function recordableHost(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.hostname : null;
}

function printErrors(errors: unknown[]): void {
  for (const error of errors) console.error(`Error: ${errorText(error)}`);
}

async function exitWithFailure(): Promise<void> {
  // process.exit alone can cut off a large dry-run output still queued on a pipe.
  await new Promise<void>((resolve) => process.stdout.write("", () => { resolve(); }));
  process.exit(1);
}

const program = new Command();

program
  .name("vault-fetch")
  .description(
    "Fetch JS-rendered web pages and save as Markdown to Obsidian Vault",
  )
  .version(version);

program
  .command("fetch")
  .description("Fetch a page and save as Markdown")
  .argument("<url>", "URL to fetch")
  .option("--dest <path>", "Destination directory")
  .option("--engine <name>", `Browser engine: ${ENGINE_NAMES.join(", ")} (default: cloakbrowser)`)
  .option("--headed", "Run browser in headed mode")
  .option("--selector <css>", "CSS selector to extract")
  .option("--timeout <seconds>", "Timeout in seconds", parseInt)
  .option("--tag <name>", "Add tag (repeatable)", (val: string, acc: string[]) => {
    acc.push(val);
    return acc;
  }, [] as string[])
  .option(
    "--wait-until <event>",
    "Wait condition: load, domcontentloaded, networkidle",
  )
  .option("--skip-session", "Do not use saved session")
  .option("--dry-run", "Output to stdout instead of saving")
  .option("--no-block-images", "Do not block image requests")
  .option("--no-block-fonts", "Do not block font requests")
  .option("--no-block-media", "Do not block media requests")
  .option("--raw", "Convert full page HTML without Readability extraction")
  .option("--title <text>", "Override the page title for the output filename")
  .option(
    "--field <kv>",
    "Add custom frontmatter field key=value (repeatable)",
    (val: string, acc: string[]) => {
      acc.push(val);
      return acc;
    },
    [] as string[],
  )
  .option("--proxy <url>", "HTTP/HTTPS proxy URL (e.g. http://host:port)")
  .action(async (url: string, options: Record<string, unknown>) => {
    const errors: unknown[] = [];
    let config: ResolvedConfig;
    try {
      const configPath = existsSync(CONFIG_PATH) ? CONFIG_PATH : undefined;
      config = resolveConfig(
        {
          dest: options.dest as string | undefined,
          engine: options.engine as string | undefined,
          tags: options.tag as string[] | undefined,
          timeout: options.timeout as number | undefined,
          waitUntil: options.waitUntil as WaitUntilOption | undefined,
          headed: options.headed as boolean | undefined,
          selector: options.selector as string | undefined,
          title: options.title as string | undefined,
          noSession: options.skipSession as boolean | undefined,
          dryRun: options.dryRun as boolean | undefined,
          blockImages: options.blockImages as boolean | undefined,
          blockFonts: options.blockFonts as boolean | undefined,
          blockMedia: options.blockMedia as boolean | undefined,
          raw: options.raw as boolean | undefined,
          proxy: options.proxy as string | undefined,
          fields: parseFields(options.field as string[]),
        },
        configPath,
      );

      if (config.raw && config.selector) {
        throw new Error("--raw and --selector cannot be used together.");
      }

      // Validate dest directory exists
      if (!config.dryRun && !existsSync(config.dest)) {
        throw new Error(`Destination directory does not exist: ${config.dest}`);
      }
    } catch (error) {
      printErrors([error]);
      await exitWithFailure();
      return;
    }

    const at = new Date().toISOString();
    let converted: Converted | undefined;
    let outcome: Outcome | null;
    try {
      converted = await fetchAndConvert(url, config);
      outcome = { result: "ok", chars: converted.markdown.length };
    } catch (error) {
      errors.push(error);
      outcome = classifyFailure(error);
    }

    // One unit, because a signal between saving and recording would lose the record.
    await uninterrupted(() => {
      // Saving is not part of the site's result, so a failed save still records ok.
      if (converted !== undefined) {
        try {
          outputMarkdown(converted, config);
        } catch (error) {
          errors.push(error);
        }
      }

      const host = recordableHost(url);
      if (outcome !== null && host !== null) {
        try {
          appendHistory(getHistoryPath(), {
            at,
            host,
            engine: config.engine,
            waitUntil: config.waitUntil,
            ...outcome,
          });
        } catch (error) {
          errors.push(error);
        }
      }
      printErrors(errors);
    });

    if (errors.length > 0) await exitWithFailure();
  });

program
  .command("history")
  .description("Show fetch results per domain and engine")
  .argument("[domain]", "Hostname to show (exact match)")
  .action(async (domain: string | undefined) => {
    try {
      const host = domain === undefined ? undefined : parseHostArgument(domain);
      const summaries = summarizeHistory(readHistory(getHistoryPath()), host);
      if (summaries.length === 0) {
        console.error(host === undefined ? "No history recorded yet." : `No history for ${host}.`);
        return;
      }
      process.stdout.write(`${formatHistory(summaries)}\n`);
    } catch (error) {
      printErrors([error]);
      await exitWithFailure();
    }
  });

program
  .command("login")
  .description("Login to a site and save session")
  .argument("<url>", "URL to login")
  .option("--engine <name>", `Browser engine: ${ENGINE_NAMES.join(", ")} (default: cloakbrowser)`)
  .option("--timeout <seconds>", "Login timeout in seconds", parseInt)
  .option("--proxy <url>", "HTTP/HTTPS proxy URL (e.g. http://host:port)")
  .action(async (url: string, options: Record<string, unknown>) => {
    let launched: LaunchedBrowser | undefined;
    try {
      const configPath = existsSync(CONFIG_PATH) ? CONFIG_PATH : undefined;
      const engine = getEngine(
        resolveEngine(
          options.engine as string | undefined,
          process.env.VAULT_FETCH_ENGINE,
          readConfigEngine(configPath),
        ),
      );
      const sessionsDir = getSessionDir();
      ensureSessionDir(sessionsDir);

      const timeoutSec = validateTimeout((options.timeout as number | undefined) ?? 300);
      const proxyUrl = resolveProxy(
        options.proxy as string | undefined,
        process.env.VAULT_FETCH_PROXY,
      );
      launched = await launchEngine(engine, { headless: false, loadResources: true });
      const context = await launched.browser.newContext(
        proxyUrl !== null ? { proxy: toContextProxy(proxyUrl) } : {},
      );
      const page = await context.newPage();

      await page.goto(url, { waitUntil: "networkidle", timeout: timeoutSec * 1000 });

      console.error("Browser opened. Log in manually, then press Enter here to save session.");

      process.stdin.resume();
      await once(process.stdin, "data");
      process.stdin.pause();
      process.stdin.unref();

      const sessionPath = getSessionPath(url, sessionsDir);
      await context.storageState({ path: sessionPath });
      console.error(`Session saved: ${sessionPath}`);
    } catch (error) {
      printErrors([error]);
      process.exit(1);
    } finally {
      await launched?.close();
    }
  });

program.parse();
