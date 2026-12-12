# vault-fetch

A CLI tool that uses a real browser engine (CloakBrowser, a stealth Chromium, by default) to fetch web pages and PDF files — pages that Obsidian Clipper cannot handle — converts them to Markdown, and saves them to your Obsidian Vault.

## Features

- Page fetching with JS rendering via [CloakBrowser](https://github.com/CloakHQ/CloakBrowser) (stealth Chromium with source-level anti-bot patches)
- Selectable browser engine: CloakBrowser, Moli or Camoufox
- Bot-check detection: waits for the check to clear, and fails rather than saving the check page
- Fetch history per domain and engine
- **PDF to Markdown conversion** (auto-detected via Content-Type)
- Article content extraction using Readability.js (removes ads and navigation), with `--raw` mode for full-page conversion
- Resource blocking (images, fonts, media) for faster fetching
- Anti-bot detection evasion (CDP leak patching, fingerprint randomization, automation signal removal)
- HTTP/HTTPS proxy support via `--proxy` option or `VAULT_FETCH_PROXY` environment variable
- Obsidian Clipper-compatible frontmatter (title, source, author, published, created, description, tags)
- Session management (`storageState`) for fetching authenticated pages
- 3-layer configuration resolution (CLI options > environment variables > config file)

## Installation

```bash
# Global install
npm install -g vault-fetch

# CloakBrowser's stealth Chromium binary is downloaded automatically on first run (~200MB, cached at ~/.cloakbrowser/)
```

No license key or sign-up is needed. vault-fetch pins CloakBrowser to 0.6.5, the last release that runs its free binary without a key (Chromium v146 on Linux x64 / Windows x64, v145 on macOS); 0.7.0 and later require a license key on every launch. vault-fetch also sets `CLOAKBROWSER_AUTO_UPDATE=false` at launch so the binary is not replaced by a newer build that may require a key.

Requires Node.js 22.13 or later.

### Browser Engines

CloakBrowser is the default and needs no extra setup. Moli and Camoufox are optional; choose one with `--engine`.

| | `cloakbrowser` (default) | `moli` | `camoufox` |
|---|---|---|---|
| Browser | Stealth Chromium | [Moli](https://github.com/lexmount/moli) | [Camoufox](https://github.com/daijro/camoufox) (Firefox-based) |
| `login` and `--headed` | Yes | No | Yes |
| Installation | Automatic on first run | `moli` command on `PATH` | npm package and browser |
| Node.js | 22.13 or later | Same as `cloakbrowser` | 22.15 or later |
| Disk space | About 700 MB | About 110 MB | About 2.4 GB |

**Engines are never switched automatically.** If a fetch fails, vault-fetch reports the error and exits with code 1; run it again with another `--engine` if you want to try one. For example, in a December 2026 trial of one or two fetches, spglobal.com answered 403 to CloakBrowser and Camoufox but worked with Moli.

**Moli**: install it by following the [Moli README](https://github.com/lexmount/moli) and make sure `moli` is on your `PATH`. vault-fetch was tested with Moli 1.1.31.

**Camoufox**: install the package next to vault-fetch, then download its browser.

```bash
npm install -g camoufox@0.5.9
camoufox fetch
```

With `npx`, name both packages:

```bash
npx camoufox@0.5.9 fetch
npx -p vault-fetch -p camoufox@0.5.9 vault-fetch fetch https://example.com/article --engine camoufox --dry-run --dest /tmp
```

- Only version 0.5.9 of the package is supported.
- vault-fetch does not download the browser during a fetch. If `camoufox fetch` was interrupted, a small data file (about 1.5 MB) may still be downloaded on first use.
- `CAMOUFOX_EXECUTABLE_PATH` cannot be used; unset it.

## Usage

You can run it without installation using `npx`:

```bash
npx vault-fetch fetch https://example.com/article --dry-run --dest /tmp
```

### Fetching and Saving Pages

```bash
# Save to Obsidian Vault
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings

# Output to stdout (without saving)
vault-fetch fetch https://example.com/article --dry-run --dest /tmp

# Run in headed mode (for debugging)
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --headed

# Extract only a specific CSS selector (skips Readability)
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --selector "article"

# Add tags
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --tag tech --tag ai

# Full-page conversion for non-article pages (skips Readability)
vault-fetch fetch https://example.com/table-page --dest ~/Documents/Obsidian/Clippings --raw

# Fetch with images (blocked by default)
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --no-block-images

# Fetch a PDF and convert to Markdown (auto-detected)
vault-fetch fetch https://example.com/report.pdf --dest ~/Documents/Obsidian/Clippings

# Fetch via proxy
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --proxy http://proxy:8080

# Use another browser engine
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --engine moli
```

### PDF Support

When the server returns `Content-Type: application/pdf`, vault-fetch automatically downloads the PDF and converts it to Markdown using [pdf2md](https://github.com/opendocsg/pdf2md). No additional flags are needed.

- Title is extracted in priority order: PDF metadata (`dc:title` / `info.Title`) > first `#` heading in converted Markdown > URL filename
- Author and published date are also extracted from PDF metadata when available
- Use `--title` to manually override the title if automatic extraction is inaccurate
- `--selector` and `--raw` options cannot be used with PDF URLs
- Session support works with authenticated PDF downloads

### Login (Session Storage)

For sites that require authentication, you can log in and save the session beforehand.

```bash
vault-fetch login https://note.com
# → Browser opens → Log in manually → Press Enter in terminal
```

Subsequent `fetch` commands will automatically use the saved session for that domain. Session files contain login cookies, so `login` saves them readable only by you on Linux and macOS.

`login` also accepts `--engine`. Moli cannot show a window, so if `moli` is your configured engine, pass another one, e.g. `--engine cloakbrowser`. Engines share one session file per domain, but whether a site accepts a login saved by a different engine is unverified.

### Bot Checks

Some sites show a bot check before the page. vault-fetch waits for it to clear until `--timeout` (`--timeout 0` waits without limit). If it does not clear, nothing is saved and the command fails:

```
Error: Bot check (cloudflare) did not clear within the timeout: https://example.com/article
```

This means the site did not let the browser through, not that the page is missing. Try a longer `--timeout` or another `--engine`.

Recognized checks are Cloudflare (`cloudflare`), Akamai (`akamai`) and the JavaScript check used by stooq.com (`js-verify`). The Cloudflare rule has not been confirmed against a live page. Other checks may be missed, so their page may be saved as if it were the article. `login` does not look for bot checks.

### Fetch History

`vault-fetch history` shows the results so far per domain and engine, which helps you choose an engine.

```
$ vault-fetch history www.example.com
HOST             ENGINE        OK  FAIL  LAST        LAST RESULT
www.example.com  cloakbrowser   0     2  2026-12-12  http_error 403 (networkidle)
www.example.com  moli           1     0  2026-12-12  ok 8,412 chars (networkidle)
```

Omit the domain to list all of them. The domain must match the hostname exactly: `example.com` does not include `www.example.com`.

Each `fetch`, including `--dry-run`, adds one line to `~/.config/vault-fetch/history.jsonl`:

- **Stored**: time, hostname of the URL you gave, engine, wait condition, result, and where applicable the HTTP status, the length of the Markdown and the type of bot check
- **Not stored**: URL path and query, error messages, proxy
- **Not recorded**: `login`, a `fetch` you interrupt (e.g. with Ctrl+C), and failures unrelated to the site, such as invalid options, a missing engine or a selector that matches nothing

Results are `ok`, `http_error`, `challenge` (bot check), `timeout`, `no_content` (no article found) and `fetch_error` (other failures). An unreachable proxy also counts as a `fetch_error` of the site.

**The file is a list of the sites you visited.** It is created readable and writable only by you (mode 0600), and is never deleted automatically. Delete the file to clear the history.

### Fetch Options

| Option | Description |
|---|---|
| `--dest <path>` | Destination directory (required) |
| `--engine <name>` | Browser engine: `cloakbrowser` / `moli` / `camoufox` (default: `cloakbrowser`) |
| `--title <text>` | Override the page title for the output filename |
| `--headed` | Run with browser visible (not available with `moli`) |
| `--selector <css>` | Extract elements by CSS selector |
| `--timeout <sec>` | Timeout in seconds, including the wait for bot checks (default: 30, `0`: no limit) |
| `--tag <name>` | Add tags (can be specified multiple times) |
| `--wait-until <event>` | Wait condition: `load` / `domcontentloaded` / `networkidle` (default: `networkidle`) |
| `--skip-session` | Do not use saved sessions |
| `--dry-run` | Output to stdout without saving |
| `--raw` | Skip Readability and convert full-page HTML directly |
| `--no-block-images` | Disable image request blocking |
| `--no-block-fonts` | Disable font request blocking |
| `--no-block-media` | Disable media request blocking |
| `--proxy <url>` | HTTP/HTTPS proxy URL (e.g. `http://host:port`) |

## Configuration

### Config File

`~/.config/vault-fetch/config.yaml`:

```yaml
# Obsidian Vault destination
dest: ~/Documents/Obsidian/Clippings

# Default tags
tags:
  - clippings

timeout: 30

# Browser engine: cloakbrowser (default), moli or camoufox
engine: cloakbrowser
```

`login` reads only `engine` from this file.

### Environment Variables

| Variable | Description |
|---|---|
| `VAULT_FETCH_DEST` | Destination directory |
| `VAULT_FETCH_TIMEOUT` | Timeout in seconds |
| `VAULT_FETCH_PROXY` | HTTP/HTTPS proxy URL |
| `VAULT_FETCH_ENGINE` | Browser engine |

### Priority

CLI options > Environment variables > Config file > Default values

## Output Example

```yaml
---
title: "Thinking, Fast and Slow: Lessons for Software Engineers"
source: https://medium.com/@example/thinking-fast-and-slow-lessons-for-engineers-abc123
author:
  - "[[Jane Smith]]"
published: 2025-06-14
created: 2025-07-03
description: How cognitive biases from Kahneman's research apply to everyday engineering decisions...
tags:
  - clippings
---

The article body continues in Markdown...
```

## Development

```bash
npm run build        # Build with tsup
npm test             # Run tests with vitest
npm run test:engines # Test all engines (needs Moli and Camoufox installed)
npm run typecheck    # Type checking
```

## License

MIT
