# ブラウザーエンジンの選択と取得履歴 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `fetch` と `login` でブラウザーエンジンを選べるようにし、検証画面をエラーとして扱い、取得結果をドメインとエンジンごとに記録する。

**Architecture:** ブラウザーの起動だけを `src/engines/` に分け、取得処理は 3 エンジンで共有する。ページを開いてから検証画面が消えるまでの処理は `src/navigation.ts` に置く。失敗は型のあるエラーで伝え、CLI がそれを履歴の `result` に変換する。

**Tech Stack:** TypeScript (strict, ESM), playwright-core 1.58.2, cloakbrowser 0.6.5, camoufox 0.5.9（任意）, Moli 1.1.31（外部コマンド）, jsdom, commander, vitest, tsup

**Spec:** `docs/superpowers/specs/2026-12-12-engine-selection-design.md`

## Global Constraints

- 既定のエンジンは `cloakbrowser`。必要環境 `^20.19.0 || >=22.12.0` と `cloakbrowser` の `0.6.5` 固定は変えない。
- 失敗しても別のエンジンに切り替えない。既定値や空の値で続行せず、エラーを投げて終了コード 1 で終える。
- 履歴に残すのはホスト名だけ。パス、クエリ、エラーの文面、プロキシの情報は残さない。
- 検証画面の中身を記事として保存しない。
- 既存のエラーの文面（`HTTP <status> received from <url>` など）と `login` の操作は変えない。
- CLI の文面とコードは英語。コメントは「なぜ別の方法にしないか」だけを書く。
- テストは実サイトに接続しない（既存の `tests/e2e.test.ts` の example.com を除く）。利用者の `~/.config/vault-fetch` に書き込まない。CLI を起動するテストでは `HOME` を一時ディレクトリにし、`CLOAKBROWSER_CACHE_DIR` に元の `~/.cloakbrowser` を渡す。
- ブラウザーや外部プロセスを起動するテストには、個別に 60 秒の制限時間を付ける（vitest の既定は 5 秒）。
- テストが止めてよいプロセスは、自分が起動したものだけ。`moli` は親プロセスの番号で見分ける。
- 各タスクの最後に `npm run lint && npm run typecheck && npm run build && npm test` を通してからコミットする。

## Review Focus

- 題名が「Just a moment of peace」のような普通の記事: 検証画面とみなさず保存する → Task 3
- 取得の途中で `moli` が落ちる: `--timeout` を待ち切らず、エラーで終える → Task 5
- 壊れたセッションファイル: エラーにするが、サイトの失敗としては記録しない → Task 4
- 複数の `fetch` を同時に実行する: 記録の行が混ざらず、欠けない → Task 6
- `history` に大文字のホスト名や URL を渡す: 大文字は同じホストとして扱い、URL は「ホスト名を指定する」と案内してエラーにする → Task 6

## File Map

| ファイル | 役割 |
|---|---|
| `src/engines/types.ts` | エンジン名と共通の型 |
| `src/engines/cloakbrowser.ts`、`moli.ts`、`camoufox.ts` | 各エンジンの起動と後始末 |
| `src/engines/index.ts` | 名前からエンジンを選び、画面表示の可否を調べて起動する |
| `src/browser.ts` | `toContextProxy` だけを残す |
| `src/errors.ts` | 型のあるエラー |
| `src/challenge.ts` | HTML から検証画面を判定する |
| `src/navigation.ts` | ページを開き、検証画面が消えるのを待つ |
| `src/history.ts` | 履歴の追記、読み込み、集計、表示用の整形 |
| `src/fetcher.ts`、`config.ts`、`extractor.ts`、`types.ts`、`cli.ts` | 上の部品の利用 |
| `tests/integration/engines.integration.ts`、`vitest.integration.config.ts` | 実物のエンジンを使う試験 |

---

### Task 1: エンジンの共通の形と `--engine`

この時点で選べるのは CloakBrowser だけとする。`moli` と `camoufox` は Task 2 と Task 5 で追加する。

**Files:**
- Create: `src/engines/types.ts`, `src/engines/cloakbrowser.ts`, `src/engines/index.ts`, `src/errors.ts`
- Modify: `src/browser.ts`, `src/fetcher.ts`, `src/config.ts`, `src/types.ts`, `src/cli.ts`
- Create: `tests/fixtures/challenge-stooq.html`, `tests/fixtures/challenge-marketscreener.html`
- Test: `tests/engines-cli.test.ts`, `tests/engines/cloakbrowser.test.ts`（`tests/browser.test.ts` の `launchBrowser` を移す）, `tests/engines/index.test.ts`, `tests/config.test.ts`

**Interfaces (Produces):**

```ts
// src/engines/types.ts
export const ENGINE_NAMES = ["cloakbrowser"] as const; // Task 2, 5 で追加
export type EngineName = (typeof ENGINE_NAMES)[number];
export interface LaunchOptions { headless: boolean; loadResources: boolean }
export interface LaunchedBrowser { browser: Browser; close(): Promise<void> }
export interface BrowserEngine {
  readonly name: EngineName;
  readonly supportsHeaded: boolean;
  readonly canReadPdfBody: boolean; // false なら PDF は context.request で取り直す
  launch(options: LaunchOptions): Promise<LaunchedBrowser>;
}
// src/engines/index.ts
export function getEngine(name: EngineName): BrowserEngine;
export function launchEngine(engine: BrowserEngine, options: LaunchOptions): Promise<LaunchedBrowser>;
// src/errors.ts
export class EngineError extends Error {} // エンジンの未導入、起動の失敗、ページを開く前の失敗
// src/config.ts
export function resolveEngine(cli: string | undefined, env: string | undefined, file: string | undefined): EngineName;
export function readConfigEngine(configPath: string | undefined): string | undefined;
// src/types.ts の ResolvedConfig に engine: EngineName を足す
```

- [ ] **Step 0: 検証画面の HTML を保存する** — `/tmp/claude-1000/s/468698440858/scratchpad/mt/out/` にしかなく、再起動で消えるため最初に行う。`stooq.cfox.html` と `marketscreener.cfox.html` を写し、stooq の `c="..."`、marketscreener の `bm-verify=` の値と `var i`・`Number(...)` の数字をダミーにする。ほかのトークンらしい値も残さない。先に `test: add bot-check page fixtures` でコミットする
- [ ] **Step 1: 失敗するテストを書く**

`tests/config.test.ts`:
- `resolveEngine(undefined, undefined, undefined)` は `"cloakbrowser"`
- CLI > 環境変数 > ファイルの順に優先する。優先順位の確認は、低い側に不正な名前を置き、高い側が使われることで見る
- 環境変数だけ、ファイルだけが `"firefox"` でもエラー（読み飛ばす実装では通らないようにするため）
- `resolveEngine("firefox", undefined, undefined)` は `Invalid engine: "firefox"` と、使える名前の一覧を含むエラー
- 設定ファイルの `engine: 1` は `Invalid engine in config file` のエラー
- `readConfigEngine` は `engine` だけを検査する。`dest` がない、`timeout: abc` のような無関係な誤りがある、中身が空、のどれでもエラーにしない。`login` は今まで設定ファイルを読んでおらず、新たに失敗させないためである。YAML の構文の誤りはエラーにする
- `resolveConfig` は `timeout` が `NaN` または負ならエラー。`0` は受け付ける

`tests/engines/index.test.ts`（偽の `BrowserEngine` を使う）:
- `supportsHeaded: false` のエンジンに `headless: false` を渡すと `EngineError`。文面に `cannot show a browser window` と `--engine cloakbrowser` を含み、`launch` は呼ばれない
- `launch` の失敗は `EngineError` に包まれ、`cause` に元のエラーが残る

`tests/engines/cloakbrowser.test.ts`: 既存の `launchBrowser` の 3 件を `cloakbrowser.launch` に書き換える。`close()` が `browser.close()` を呼ぶことも確認する。

`tests/engines-cli.test.ts`（`dist/cli.js`）: `--engine firefox` と `VAULT_FETCH_ENGINE=firefox` は、`fetch` と `login` の両方で終了コード 1。`CLOAKBROWSER_BINARY_PATH` に存在しないファイルを指定した `login` は、`Error:` を出して終了コード 1。

- [ ] **Step 2: 失敗を確認する** — `npx vitest run tests/config.test.ts tests/engines` が、未定義の import で FAIL
- [ ] **Step 3: 上の型と関数を実装する** — `launchBrowser` は削除し、`CLOAKBROWSER_AUTO_UPDATE` の処理とコメントは `cloakbrowser.ts` に移す。CloakBrowser は `supportsHeaded: true`、`canReadPdfBody: true`
- [ ] **Step 4: 呼び出し側を変える**
  - `fetchPage` は `launchEngine(getEngine(config.engine), { headless: !config.headed, loadResources })` を使う。`loadResources` は `blockImages`、`blockFonts`、`blockMedia` のどれかが `false` なら `true`。`finally` では `LaunchedBrowser.close()` を呼ぶ
  - `canReadPdfBody` が `false` なら、ページとして開いた PDF を `response.body()` を使わず `downloadPdf` で取る
  - `fetch` と `login` に `--engine <name>` を足す。`login` は `resolveEngine(cli, process.env.VAULT_FETCH_ENGINE, readConfigEngine(configPath))` で決め、起動の失敗も `Error: <message>` と終了コード 1 にする
- [ ] **Step 5: 全体の確認を通し、コミットする** — `feat: make the browser engine selectable`

---

### Task 2: Moli

**Files:**
- Create: `src/engines/moli.ts`, `tests/engines/moli.test.ts`, `tests/fixtures/fake-moli.js`
- Modify: `src/engines/types.ts`, `src/engines/index.ts`

**Interfaces:**
- Consumes: Task 1 の `BrowserEngine`, `LaunchOptions`, `EngineError`
- Produces: `export const moli: BrowserEngine`（`supportsHeaded: false`、`canReadPdfBody: false`）、`export function moliArgs(port: number, loadResources: boolean): string[]`

- [ ] **Step 1: 失敗するテストを書く**

`fake-moli.js` は `moli` の代わりに使う。テストは一時ディレクトリに `moli` という名前の起動用スクリプトを作り、`PATH` の先頭に加える。環境変数で「すぐ終了」「応答しない」「`/json/version` には応答するが CDP の接続には応答しない」を切り替える。拡張子を `.js` にするのは、ESLint の型検査の対象から外すためである。`chromium.connectOverCDP` は `vi.mock` で差し替える。

- `tests/config.test.ts` に、`moli` と `cloakbrowser` を使った優先順位のテストを足す
- `tests/engines-cli.test.ts` に、`--engine`、環境変数、設定ファイルのどれで `moli` を選んでも、`login` と `fetch --headed` が終了コード 1 になるテストを足す

- `moliArgs(9333, false)` は `["serve", "--host", "127.0.0.1", "--port", "9333", "--lazy"]`、`true` なら末尾に `"--resource"` が付く
- `PATH` に `moli` がないと `EngineError`。文面に `moli` と `https://github.com/lexmount/moli` を含む
- 起動直後に標準エラー出力へ `boom` を書いて終了すると、`boom` を含む `EngineError` になる。10 秒は待たない
- 応答しないまま 10 秒たつと `EngineError` になり、プロセスが残らない
- `close()` の後、プロセスが残らない。`browser.close()` が失敗しても残らない
- `dist/cli.js fetch --engine moli` を「CDP の接続には応答しない」偽物で起動し、`SIGTERM` を送ると、`moli` も終了する。`src` の `.ts` は別プロセスから直接読めないので、`dist` を使う

- [ ] **Step 2: 失敗を確認する** — `npx vitest run tests/engines/moli.test.ts` が FAIL
- [ ] **Step 3: `moli.ts` を実装する** — 空きポートは `net` で 0 番を開いて得る。`/json/version` が応答するまで 50 ミリ秒おきに調べ、子プロセスの終了も同時に見る。`SIGINT` と `SIGTERM` の処理は起動中だけ登録し、`moli` を止めた後に同じシグナルを自分に送り直す
- [ ] **Step 4: 実物で確認する** — ローカルのサーバーに対して `node dist/cli.js fetch http://127.0.0.1:<port>/ --engine moli --dry-run --dest /tmp` が本文を出力し、開始前と比べて `moli` のプロセスが増えていない。`--headed` を付けるとエラーになる
- [ ] **Step 5: 全体の確認を通し、コミットする** — `feat: add Moli as a browser engine`

---

### Task 3: 検証画面の判定

**Files:**
- Create: `src/challenge.ts`, `tests/challenge.test.ts`, `tests/fixtures/challenge-cloudflare.html`

**Interfaces (Produces):**

```ts
export type ChallengeKind = "cloudflare" | "akamai" | "js-verify";
export function detectChallenge(html: string): ChallengeKind | null;
```

- [ ] **Step 1: Cloudflare の例を自作する** — `<title>Just a moment...</title>` と `<script>(function(){window._cf_chl_opt = {};})()</script>` を含める。ほかの 2 つは Task 1 で保存したファイルを使う
- [ ] **Step 2: 失敗するテストを書く**
  - 3 つの HTML は順に `"js-verify"`、`"akamai"`、`"cloudflare"`
  - `window._cf_chl_opt=` の代入だけ、題名 `Just a moment...` だけ、題名 `Attention Required! | Cloudflare` だけでも `"cloudflare"`
  - 次はどれも `null`: `tests/fixtures/article.html`、題名が `Just a moment of peace` の記事、本文の `<pre>` に `_cf_chl_opt`・`/__verify`・`bm-verify=` を書いた記事、`self.__next_f.push([1,"... window._cf_chl_opt = {} ..."])` のように本文をスクリプトに埋め込んだ記事、JSON-LD の `articleBody` に同じ文字列がある記事、`script` の `src` が `/cdn-cgi/challenge-platform/scripts/jsd/main.js` の記事、`cf-turnstile` を含むログイン画面、空文字列
  - `akamai` と `js-verify` は、2 つの条件の片方だけなら `null`
- [ ] **Step 3: 失敗を確認する** — `npx vitest run tests/challenge.test.ts` が FAIL
- [ ] **Step 4: `detectChallenge` を実装する** — 設計書の表の条件を、JSDOM で解析した要素に当てる。スクリプトは実行しない。`noscript` は `textContent` で調べる。JSDOM では `head` に置いた `noscript` の文が外に出るので、自作の例では `body` に置く
- [ ] **Step 5: 全体の確認を通し、コミットする** — `feat: detect bot-check interstitial pages`

---

### Task 4: 通過待ちと型のあるエラー

**Files:**
- Create: `src/navigation.ts`, `tests/navigation.test.ts`
- Modify: `src/errors.ts`, `src/fetcher.ts`, `src/extractor.ts`, `src/pdf-converter.ts`, `tests/fetcher.test.ts`, `tests/extractor.test.ts`, `tests/pdf-converter.test.ts`

**Interfaces:**
- Consumes: `detectChallenge`, `ChallengeKind`, `EngineError`
- Produces:

```ts
// src/errors.ts
export class HttpStatusError extends Error { constructor(message: string, readonly status: number) }
export class ChallengeError extends Error { constructor(url: string, readonly kind: ChallengeKind, readonly status: number | null) }
export class SelectorError extends Error {} // 合う要素がない、または構文の誤り
export class NoContentError extends Error {}
// src/navigation.ts
export type OpenedPage =
  | { kind: "download"; url: string; afterChallenge: boolean }
  | { kind: "page"; response: Response; afterChallenge: boolean };
export function openPage(
  page: Page, url: string,
  options: { waitUntil: WaitUntilOption; timeoutMs: number },
): Promise<OpenedPage>;
```

- [ ] **Step 1: 失敗するテストを書く** — `tests/navigation.test.ts` は実物の CloakBrowser とローカルの HTTP サーバーを使う
  - 通常のページ: 応答は 200、`afterChallenge` は `false`
  - 403 の検証画面が 500 ミリ秒後に別の URL の 200 のページへ移る: 応答は 200 で、URL は移動先。`networkidle` と `domcontentloaded` の両方で確認する
  - 検証画面が消えた先が 404: 応答の状態は 404
  - 200 の検証画面が、`networkidle` を待つ間（100 ミリ秒後）に 404 へ移る: 応答の状態は 404。ページ内表示の PDF へ移る: 応答は PDF で、`afterChallenge` は `true`
  - 検証画面ではない 403 と 200 のページが、自分で別の 200 のページへ移る: 今と同じく最初の応答を返す
  - 検証画面が消えた先が添付の PDF: `kind` は `"download"`、`url` は PDF の URL
  - 検証画面は消えるが、移動先が通信を続けて `networkidle` に達しない: `name` が `"TimeoutError"` のエラー
  - `timeoutMs: 0`: 500 ミリ秒後に消える検証画面を通過できる
  - 消えない検証画面（200、`domcontentloaded`、2 秒）: `ChallengeError`、`kind` は `"js-verify"`、`status` は 200。かかる時間は 2〜4 秒
  - 100 ミリ秒ごとに通信を続ける検証画面（`networkidle`、2 秒）: `ChallengeError`
  - 通信を続ける普通のページ（`networkidle`、2 秒）と応答しないサーバー: `name` が `"TimeoutError"` の元のエラー
  - 検証画面ではない 403: 待たずに応答の状態 403 を返す
  - `Content-Disposition: attachment` の PDF: `kind` は `"download"`、`url` は指定した URL

`tests/fetcher.test.ts`（ローカルのサーバー、`engine: "cloakbrowser"`）:
  - 404 は `HttpStatusError`、`status` は 404、文面は `HTTP 404 received from <url>`
  - 添付 PDF の取り直しが 404 なら `HttpStatusError`。文面は今と同じ
  - 合う要素のない `selector` と、構文が誤った `selector`（`div[`）は `SelectorError`
  - `not a url` は、ブラウザーを起動する前に `EngineError`
  - 中身が JSON ではないセッションファイルは `EngineError`
  - 検証画面の後に PDF が表示される場合と、添付 PDF が始まる場合の両方で、PDF の中身がバイト単位で一致する

`tests/extractor.test.ts`: 本文を抽出できない HTML は `NoContentError`。文面は今と同じ

`tests/pdf-converter.test.ts`: 本文を取り出せない PDF は `NoContentError`。文面は今と同じ

- [ ] **Step 2: 失敗を確認する** — 上の 4 ファイルを `npx vitest run` で実行し、FAIL
- [ ] **Step 3: `openPage` を実装する**
  1. `goto` の前に `page.on("response")` を登録し、メインフレームのページ移動の応答のうち、3xx でない最初と最新の応答を覚える。最初の応答が HTML なら、届いた時点で `response.text()` を読み始める。読み取りの失敗は、結果が必要になるまで保持する。`page.on("download")` も登録する
  2. `goto` は今と同じ引数で呼ぶ。`Download is starting` は、指定した URL を持つ `kind: "download"` にする
  3. `goto` が `TimeoutError` なら、`page.content()` を 2 秒まで待って 1 回判定する。検証画面なら `ChallengeError`、それ以外と読み取りの失敗では元のエラーを投げる
  4. Content-Type が PDF なら、判定せずに返す
  5. 表示中の HTML を判定する。移動中で読めなければ、期限まで読み直す。`page.content()` は応答しないページでは返らないので、毎回、残り時間を上限にする。検証画面でなければ、次のとおり応答を選ぶ
     - 新しい応答が届いていなければ `goto` の応答を返す
     - 届いていれば、最初の応答の本文を判定する。検証画面なら最新の応答を `afterChallenge: true` で返し、違えば `goto` の応答を返す。最初の本文を読めなければエラーにする（Moli では数 MB の本文を後から読めない）
  6. 検証画面なら、`goto` を始めてから `timeoutMs` の期限まで 250 ミリ秒おきに判定する。移動中で `page.content()` が失敗したら、次の回に読み直す。`download` が来たら、`download.url()` と `afterChallenge: true` を付けて返す。ダウンロードが始まっても表示中のページは検証画面のままなので、判定より先に調べる。消えたら残り時間で `waitForLoadState(waitUntil)` を待ち、もう一度判定する。この待機の時間切れは、そのまま投げる。残り時間が 0 以下なら待機を呼ばない（Playwright では 0 が無期限を表す）。期限が来たら `ChallengeError`。`timeoutMs` が 0 なら期限を設けない
  7. 登録した処理は最後に外す
- [ ] **Step 4: `fetchPage`、`extract`、PDF の変換を変える** — `downloadPdf` は `kind: "download"` の `url` を使い、400 以上を `HttpStatusError` にする。`fetchPage` は `openPage` を使い、`newContext`、`newPage`、`route` の失敗を `EngineError` に包む。`afterChallenge` が `true` の PDF は `downloadPdf` で取る
- [ ] **Step 5: 全体の確認を通し、コミットする** — `feat: wait for bot checks and fail when they do not clear`

---

### Task 5: Camoufox と、実物のエンジンを使う試験

**Files:**
- Create: `src/engines/camoufox.ts`, `tests/engines/camoufox.test.ts`, `tests/integration/engines.integration.ts`, `vitest.integration.config.ts`
- Modify: `src/engines/types.ts`, `src/engines/index.ts`, `package.json`, `package-lock.json`, `tsconfig.eslint.json`（必要な場合）

**Interfaces:**
- Consumes: `BrowserEngine`, `EngineError`, `fetchPage`, `getEngine`, `launchEngine`
- Produces: `export const camoufox: BrowserEngine`（`supportsHeaded: true`、`canReadPdfBody: true`）、`npm run test:engines`

- [ ] **Step 1: 依存関係を足す** — `npm install --save-dev --save-exact --ignore-scripts camoufox@0.5.9`。`package.json` に `"peerDependencies": { "camoufox": "0.5.9" }` と `"peerDependenciesMeta": { "camoufox": { "optional": true } }` を足し、スクリプト `"test:engines": "vitest run --config vitest.integration.config.ts"` を足す。`npm ls playwright-core` で 1.58.2 のままであることを確認する
- [ ] **Step 2: 失敗するテストを書く** — `createCamoufox(load: () => Promise<typeof import("camoufox")>): BrowserEngine` を公開し、テストから `load` を渡す。`vi.mock` は、投げたエラーを包んで `code` を変えてしまうので使わない
  - 起動の引数は `{ headless, os, exclude_addons: ["UBO"] }`。`os` は `process.platform` の `linux`・`darwin`・`win32` に対して `"linux"`・`"macos"`・`"windows"`。ほかの OS は `EngineError`
  - Node.js が `22.14.0` なら、`22.15` を含む `EngineError` になり、パッケージは読み込まれない
  - パッケージがない（`ERR_MODULE_NOT_FOUND`）と、`npm install -g camoufox@0.5.9` を含む `EngineError`。それ以外の読み込みの失敗は、元のエラーを `cause` に残す
  - `installedVerStr()` が失敗すると、`camoufox fetch` を含む `EngineError` になり、`Camoufox()` は呼ばれない。`Camoufox()` は本体がないと自動でダウンロードするためである
- [ ] **Step 3: 失敗を確認し、`camoufox.ts` を実装する** — `npx vitest run tests/engines/camoufox.test.ts` が FAIL から PASS になる
- [ ] **Step 4: 実物を使う試験を書く** — `VAULT_FETCH_TEST_ENGINES`（カンマ区切り、既定は 3 つすべて）のエンジンごとに、同じ試験を実行する。未導入なら飛ばさずに失敗させる。ローカルの HTTP サーバーと、認証つきプロキシ（CONNECT に対応、パスワードに `@` を含む）を使う
  - `domcontentloaded`、`load`、`networkidle`。`networkidle` では遅れて入る `LATE-日本語` が取れる
  - 既定では画像のリクエストが届かず、`blockImages: false` では届く。このとき、フォントは遮断されたまま
  - `selector`、リダイレクト後の `finalUrl`、404、2 秒の時間切れ
  - 添付、ページ内表示、3 MB のページ内表示の PDF が、どれもバイト単位で一致する
  - セッションの Cookie と localStorage の読み込み、`storageState` での保存
  - プロキシ経由のページと PDF
  - 検証画面の通過（移動先は HTML、404、ページ内表示の PDF、添付 PDF）と、消えない検証画面の `ChallengeError`
  - `dist/cli.js --dry-run` の標準出力が `---` で始まる
  - 取得後、エンジンのプロセスが残らない
  - Moli だけ: 応答しないページの取得中に、親が試験のプロセスである `moli` だけを `SIGKILL` すると、`--timeout` 30 秒を待たず 5 秒以内にエラーになる
- [ ] **Step 5: 実物で実行する** — 検証で入れたブラウザー本体を使う

Run: `XDG_CACHE_HOME=/tmp/claude-1000/s/468698440858/scratchpad/cf/cache npm run test:engines`
Expected: 3 エンジンとも全件 PASS。エンジンの違いで失敗したら、試験を弱めずに原因を直す。直せない違いは利用者に報告する

- [ ] **Step 6: 全体の確認を通し、コミットする** — `feat: add Camoufox as an optional browser engine`

---

### Task 6: 取得履歴と `history`

**Files:**
- Create: `src/history.ts`, `tests/history.test.ts`, `tests/history-cli.test.ts`
- Modify: `src/cli.ts`, `src/session.ts`（設定ディレクトリの場所を共有する場合）, `tests/e2e.test.ts`（`HOME` を分ける）

**Interfaces:**
- Consumes: Task 1 と Task 4 のエラー、`EngineName`, `ChallengeKind`, `WaitUntilOption`
- Produces:

```ts
export type HistoryResult = "ok" | "http_error" | "challenge" | "timeout" | "no_content" | "fetch_error";
export interface HistoryEntry {
  at: string; host: string; engine: EngineName; waitUntil: WaitUntilOption;
  result: HistoryResult; status?: number; chars?: number; challenge?: ChallengeKind;
}
export type Outcome = Pick<HistoryEntry, "result" | "status" | "chars" | "challenge">;
export interface HistorySummary { host: string; engine: EngineName; ok: number; fail: number; last: HistoryEntry }
export function getHistoryPath(): string; // ~/.config/vault-fetch/history.jsonl
export function classifyFailure(error: unknown): Outcome | null; // null は記録しない
export function appendHistory(path: string, entry: HistoryEntry): void;
export function readHistory(path: string): HistoryEntry[];
export function summarizeHistory(entries: HistoryEntry[], host?: string): HistorySummary[];
export function formatHistory(summaries: HistorySummary[]): string;
export function parseHostArgument(value: string): string;
```

- [ ] **Step 1: 失敗するテストを書く**

`tests/history.test.ts`:
  - `classifyFailure`: 状態 403 の `HttpStatusError` → `{ result: "http_error", status: 403 }`、`akamai`・200 の `ChallengeError` → `{ result: "challenge", status: 200, challenge: "akamai" }`、`name` が `TimeoutError` → `timeout`、`NoContentError` → `no_content`、ほかの `Error` → `fetch_error`。`EngineError` と `SelectorError` → `null`
  - `appendHistory`: ディレクトリがなければ作る。新しいファイルの権限は `0o600`。1 回で 1 行を足す。書けない場所ならエラー
  - `appendHistory` を 10 個のプロセスから 100 回ずつ同時に呼ぶと、1,000 行すべてを JSON として読める。`src/history.ts` は、テストの準備で esbuild を使って一時ディレクトリへまとめておく
  - `readHistory`: ファイルがなければ空の配列。2 行目が壊れていれば `line 2` を含むエラー。JSON でも、必須の項目がない行や知らない `result` の行はエラー
  - `summarizeHistory`: ホスト名は完全一致で、`spglobal.com` は `www.spglobal.com` を含まない。ホスト、エンジンの順に並べる。`last` は `at` が最も新しい記録
  - `formatHistory`: 設計書の表示例と、列の見出し・値が一致する。`challenge` は `challenge akamai 200 (networkidle)`、`timeout` は `timeout (networkidle)` と表示する。`TZ=Asia/Tokyo` で `2026-12-11T15:30:00Z` の日付は `2026-12-12`
  - `parseHostArgument`: `WWW.Example.COM` → `www.example.com`、`例え.テスト` → `xn--r8jz45g.xn--zckzah`（記録と同じ形）。`https://example.com/a` と `example.com/a` は `Specify a hostname, not a URL` のエラー

`tests/history-cli.test.ts`（`dist/cli.js` とローカルのサーバー）:
  - `--dry-run` の成功で 1 行増え、`result` は `ok`。`chars` は frontmatter を除く Markdown の文字数
  - `/secret-path?token=abc` の 404 で、終了コード 1、`http_error`、`status` 404。ファイルに `secret-path` と `abc` が含まれない
  - 合う要素のない `--selector`、構文が誤った `--selector`、誤った URL、存在しない `--dest`、`--engine moli --headed`、PDF への `--raw` では、行が増えない
  - 保存先に書けない場合: 終了コード 1 だが、`ok` と記録される
  - 履歴に書けない場合: Markdown は保存され、終了コード 1 で履歴のエラーが出る。取得も失敗していれば、両方のエラーが標準エラー出力に出る
  - `history` は表を標準出力に出し、ファイルを変えない。記録がなければ標準エラー出力に `No history` を出し、終了コード 0

- [ ] **Step 2: 失敗を確認する** — `npx vitest run tests/history.test.ts` が FAIL
- [ ] **Step 3: `history.ts` を実装する** — 追記は 1 行分の文字列を `appendFileSync` の 1 回の呼び出しで書く
- [ ] **Step 4: `cli.ts` を変える** — 取得と変換、出力、記録の順に進める。出力が失敗しても記録してから、エラーで終える。PDF への `--selector`・`--raw` の誤りは記録しない。`at` は取得を始めた日時、`host` は `new URL(url).hostname`。`http` と `https` 以外の URL は取得するが記録しない。`history [domain]` を足す
- [ ] **Step 5: 全体の確認を通し、コミットする** — `feat: record fetch results per domain and engine`

---

### Task 7: 文書と、配布した形での確認

**Files:**
- Modify: `README.md`, `README.ja.md`, `skills/vault-fetch/SKILL.md`, `CHANGELOG.md`, `package.json`（`description` だけ）

- [ ] **Step 1: 配布した形で試す** — 一時ディレクトリで `npm pack` し、`npm install -g --prefix <tmp> <tgz>` の後、次を確認する。文書には、ここで動いた手順だけを書く
  - `camoufox` がない状態で既定のエンジンが動き、`--engine camoufox` は導入方法を示してエラーになる
  - 同じ `--prefix` に `camoufox@0.5.9` を入れると、`vault-fetch` から見つかる。本体は Task 5 の `XDG_CACHE_HOME` を使い、ダウンロードし直さない
  - 入った `playwright-core` のバージョンを記録し、3 エンジンで、ローカルのページと PDF を取得する。依存の指定が `^1.58.2` なので、利用者には試験より新しいバージョンが入ることがある。失敗したら、バージョンを固定するかを利用者に確認する
  - `npx -p vault-fetch -p camoufox@0.5.9` に当たる、同じ `node_modules` に並べた場合も動く
- [ ] **Step 2: 文書を書く** — 次を含める。日本語は natural-writing スキルに従う
  - `--engine`、`VAULT_FETCH_ENGINE`、設定ファイルの `engine` と優先順位
  - 3 エンジンの比較（画面表示、導入方法、必要な Node.js、容量）。失敗しても自動では切り替わらないこと
  - Moli と Camoufox の導入手順。別のエンジンで保存したログインが通るかは未確認であること
  - 検証画面のエラーと、対応する 3 種類。見逃す種類もあること
  - `history` の使い方、記録の場所と項目。取得先のホスト名が残ることと、消し方（ファイルの削除）
  - `CHANGELOG.md` は `## [Unreleased]` に書く。403 や 503 で返る検証画面も待つようになった変更と、`--timeout` の誤った値をエラーにする変更は `Changed` に書く
- [ ] **Step 3: 実サイトで 1 回だけ確認する** — spglobal の、検証で使ったページを `--engine moli --dry-run` で取り、本文が出て `history` に `ok` と残ることを確かめる。403 なら繰り返さず、結果をそのまま報告する
- [ ] **Step 4: 全体の確認を通し、コミットする** — `docs: describe engines, bot checks and fetch history`
