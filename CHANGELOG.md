# Changelog

## [0.7.1] - 2026-12-12

### Changed

- `fetch` now fails if a saved session exists but cannot be read, instead of saving the page as a visitor sees it. Use `--skip-session` to fetch without it

### Security

- `login` now saves sessions, which contain login cookies, so that only the owner can read them on Linux and macOS (file mode 0600, directory 0700). Earlier versions used the default permissions, usually readable by other users of the machine. The next `login` closes an existing directory, which protects the sessions in it, but files of other sites keep their old mode, which matters if you copy them elsewhere. To restrict everything at once, run `chmod 700 ~/.config/vault-fetch/sessions && chmod 600 ~/.config/vault-fetch/sessions/*.json`. `login` fails if the directory cannot be restricted
- A damaged session file no longer puts part of a login cookie into the error message

## [0.7.0] - 2026-12-12

### Added

- `--engine <name>` option for `fetch` and `login`, `VAULT_FETCH_ENGINE` environment variable and `engine` config key to choose the browser engine: `cloakbrowser` (default), `moli` or `camoufox`. Engines are never switched automatically on failure
- [Moli](https://github.com/lexmount/moli) engine, using the `moli` command on `PATH`. It cannot show a window, so `login` and `--headed` need another engine
- [Camoufox](https://github.com/daijro/camoufox) engine, using the optional `camoufox@0.5.9` package (Node.js 22.15 or later). vault-fetch never downloads its browser during a fetch
- Bot-check detection (Cloudflare, Akamai and the JavaScript check used by stooq.com). `fetch` waits for the check to clear until `--timeout`, and fails instead of saving the check page as an article
- `history [domain]` command, which shows fetch results per domain and engine. Every `fetch` that reaches a result for the site is recorded in `~/.config/vault-fetch/history.jsonl` (hostname only, no path, query or proxy). An interrupted `fetch` is not recorded

### Changed

- Bot checks answered with an HTTP error such as 403 or 503 are now waited for instead of failing at once
- Invalid timeout values (not a number, or negative) are now rejected by `fetch` and `login`
- A `fetch` interrupted by SIGINT, SIGTERM or SIGHUP now closes its browser and ends by that signal instead of exit code 1 or 130
- If closing the browser also fails after a failed fetch, both errors are shown
- Node.js 22.13 or later is now required. PDF conversion does not work on Node.js 20, and `jsdom` needs 22.13

### Fixed

- PDF conversion failed with `Cannot read properties of undefined (reading 'toLowerCase')` on installs made since `unpdf` 1.9.0 came out (2026-10-15), including 0.6.0. `@opendocsg/pdf2md` is now 0.4.1, which supports it
- PDF text no longer loses a hyphen followed by a space, such as the one in "2019 - 2021"

## [0.6.0] - 2026-12-02

### Changed

- Upgrade CloakBrowser from 0.3.18 to 0.6.5 (stealth Chromium binary v145 → v146 on Linux x64 / Windows x64; macOS stays on v145). Pinned to 0.6.5 because it is the last release that runs without a license key; CloakBrowser 0.7.0+ requires a key on every launch
- Browser binary auto-update is disabled (`CLOAKBROWSER_AUTO_UPDATE=false` is set at launch) so the pinned binary is not replaced by a newer build that may require a key
- `engines.node` is now `^20.19.0 || >=22.12.0`, matching CloakBrowser 0.6.5
- The proxy is now applied per browser context instead of at browser launch

### Fixed

- With an authenticated proxy, PDF downloads via `context.request` bypassed the proxy and the proxy credentials appeared in the Chrome process command line (CloakBrowser 0.6.5 passes such proxies as a `--proxy-server` flag)
- Inline PDF handling re-downloaded on any exception, hiding the original error; it now re-downloads only when the response body is not PDF data and re-throws everything else
- A config file whose top-level YAML is an array was silently accepted as an empty config; it now raises an error

## [0.5.1] - 2026-06-01

### Fixed

- `--version` reported `0.4.0` because the version string was hardcoded in `src/cli.ts`. The CLI now derives its version from `package.json` at runtime, eliminating the duplicate source of truth and preventing future drift

## [0.5.0] - 2026-06-01

### Added

- `--field <key=value>` option to inject custom frontmatter fields (repeatable); user-specified fields are appended after the fixed schema
- Reserved frontmatter key guard: keys that collide with the fixed schema, as well as `__proto__` / `constructor` / `prototype`, are rejected with an explicit error

### Changed

- Filename collisions no longer silently overwrite: when a file with the same name already exists for a different source URL, the new content is saved under a numbered alias (`Title-2.md`, `Title-3.md`, …). Re-clipping the same source still overwrites in place

### Fixed

- Source URL comparison now parses the frontmatter block with `yaml.load`, so URLs that YAML quotes (e.g. containing `": "`) match the canonical source and re-clips overwrite instead of creating a `-2` alias
- A malformed neighboring file no longer aborts an unrelated save; its frontmatter is treated as a non-matching source

## [0.4.0] - 2026-03-28

### Added

- Anti-bot detection evasion using [CloakBrowser](https://github.com/CloakHQ/CloakBrowser) (stealth Chromium with 33 source-level C++ patches for CDP leak patching, fingerprint randomization, and automation signal removal)
- `--proxy <url>` option for HTTP/HTTPS proxy support (available for both `fetch` and `login` commands)
- `VAULT_FETCH_PROXY` environment variable for proxy configuration
- Proxy URL validation with explicit error messages for unsupported schemes (SOCKS5 support planned for future release)

### Changed

- **Breaking**: Browser engine replaced from Playwright to CloakBrowser. `npx playwright install chromium` is no longer needed; CloakBrowser's stealth Chromium binary is downloaded automatically on first run (~200MB, cached at `~/.cloakbrowser/`)
- Removed hardcoded Chrome User-Agent spoofing (CloakBrowser generates realistic browser fingerprints automatically)

## [0.3.1] - 2026-03-28

### Added

- PDF metadata extraction: title from XMP `dc:title` / `info.Title`, author from `info.Author`, published date from `info.CreationDate`
- `--title <text>` option to manually override the page title for the output filename (works with both HTML and PDF URLs)
- Multiple authors in PDF `info.Author` (separated by `;`, ` and `, `&`) are now split into individual entries

### Fixed

- PDF title extraction no longer relies solely on font-size heuristics; PDF document metadata is now preferred

## [0.3.0] - 2026-03-28

### Added

- PDF to Markdown conversion: URLs returning `Content-Type: application/pdf` are automatically detected, downloaded, and converted to Markdown using [@opendocsg/pdf2md](https://github.com/opendocsg/pdf2md)
- PDF magic byte validation (`%PDF`) to ensure response body is valid PDF data
- `--selector` and `--raw` options now raise explicit errors when used with PDF URLs

### Changed

- `FetchResult` type is now a discriminated union (`HtmlFetchResult | PdfFetchResult`) to support multiple content types

## [0.2.0] - 2026-03-22

### Added

- Resource blocking: images, fonts, and media requests are blocked by default for faster page loading
- `--no-block-images`, `--no-block-fonts`, `--no-block-media` options to disable resource blocking individually
- `--raw` option to convert full page HTML without Readability extraction (useful for non-article pages)
- Chrome User-Agent spoofing to bypass bot detection
- Improved error message when Readability fails, with hints to try `--raw` or `--selector`

### Changed

- **Breaking**: Resource blocking is enabled by default. Pages that depend on image/font/media loading for correct rendering may produce different output. Use `--no-block-images`, `--no-block-fonts`, `--no-block-media` to restore previous behavior.

## [0.1.0] - 2026-03-21

### Added

- Initial release
- Playwright-based page fetching with JS rendering
- Readability.js content extraction
- Obsidian Clipper compatible frontmatter
- Session management for authenticated pages
- 3-layer configuration resolution (CLI > env > config file)
