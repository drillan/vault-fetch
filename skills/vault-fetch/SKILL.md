---
name: vault-fetch
description: >
  Webページをブラウザエンジン（デフォルトは CloakBrowser、Moli と Camoufox も選択可）で取得し、Readability.js で記事本文を抽出して Markdown に変換するスキル。
  以下の場面で使用すること:
  (1) WebFetch が 403 エラーや Cloudflare チャレンジを返す場合
  (2) JavaScript レンダリングが必要なサイトのコンテンツを取得したい場合
  (3) ユーザーが「この URL を Obsidian に保存して」「記事をクリップして」と依頼した場合
  (4) Web ページのクリーンな記事本文（広告・ナビゲーション除去済み）が必要な場合
  (5) PDF URL を Markdown に変換して保存したい場合
  headed-fetcher の機能を統合済み（リソースブロッキング、ステルスブラウザによるボット対策回避、--raw モード）。
  ユーザーが URL のコンテンツ取得に困っている場合や、Obsidian・Vault・クリップ・保存といった言葉を使った場合にも積極的に使用すること。
license: MIT
compatibility:
  - node
  - cloakbrowser
  - moli (optional)
  - camoufox (optional)
metadata:
  version: 0.5.1
  author: driller
---

# vault-fetch

Web ページをブラウザエンジン（デフォルトは CloakBrowser のステルス Chromium）で取得し、Readability.js で記事本文を抽出して Obsidian Clipper 互換の Markdown に変換するスキル。PDF URL にも対応。

## When to Use

- `WebFetch` ツールが 403 エラーを返す場合
- Cloudflare などのボット対策が表示される場合（通過できるとは限らない。失敗したときは「エンジンの選び方」に従う）
- JavaScript を実行しないとコンテンツが表示されないサイト
- ユーザーが Web ページを Obsidian Vault に保存したい場合
- クリーンな記事本文（広告・ナビ除去済み）が必要な場合
- 非記事ページ（一覧、SPA、テーブル等）のフルページ取得（`--raw` モード）
- PDF URL を Markdown に変換して保存したい場合

## Setup

vault-fetch がグローバルインストールされていること:

```bash
npm install -g vault-fetch
```

CloakBrowser のステルス Chromium バイナリは初回実行時に自動ダウンロードされる（約 200MB、`~/.cloakbrowser/` にキャッシュ）。`npx playwright install` は不要。

ライセンスキーは不要（CloakBrowser をキー不要の最後のバージョン 0.6.5 に固定し、起動時に `CLOAKBROWSER_AUTO_UPDATE=false` を設定してバイナリの自動更新も止めている）。`npm install cloakbrowser@latest` は実行しない（0.7.0 以降はライセンスキーがないと起動しない）。Node.js は `^20.19.0 || >=22.12.0` が必要。

Moli と Camoufox は任意。未導入のまま指定するとエラーになる。導入はユーザーに確認してから行う。

- **Moli**: [Moli の README](https://github.com/lexmount/moli) に従って導入し、`moli` を `PATH` の通った場所に置く
- **Camoufox**: `npm install -g camoufox@0.5.9` のあと `camoufox fetch` を実行する。Node.js 22.15 以降と約 2.4 GB の空き容量が必要。`CAMOUFOX_EXECUTABLE_PATH` は使えない

## Usage

### Mode 1: コンテンツ取得（会話内で使用）

ページの内容を取得して会話に返す場合は `--dry-run` を使う:

```bash
vault-fetch fetch <URL> --dry-run --dest /tmp
```

`--dry-run` は標準出力に Markdown を出力し、ファイル保存しない。`--dest` は必須引数だが `--dry-run` 時は実際には使われないので `/tmp` を指定する。

### Mode 2: Obsidian Vault に保存

ユーザーが「保存して」「クリップして」と言った場合:

```bash
vault-fetch fetch <URL> --dest ~/Documents/Obsidian/Clippings
```

保存先はユーザーに確認すること。設定ファイル (`~/.config/vault-fetch/config.yaml`) に `dest` が設定済みの場合は `--dest` を省略できる:

```bash
vault-fetch fetch <URL>
```

### Mode 3: 認証が必要なページ

ログインが必要なサイトの場合、まずセッションを保存する:

```bash
vault-fetch login <URL>
```

ブラウザが開くので手動でログイン後、ターミナルで Enter を押す。以降の `fetch` でそのドメインのセッションが自動的に使用される。

Moli は画面を表示できない。設定で `moli` を選んでいる場合は `vault-fetch login <URL> --engine cloakbrowser` のように別のエンジンを指定する。セッションはエンジン間で共有されるが、別のエンジンで保存したログインをサイトが受け付けるかは未確認。

### Mode 4: PDF URL の取得

PDF URL を指定すると自動的に PDF モードで処理される（Content-Type で判定）:

```bash
vault-fetch fetch https://example.com/paper.pdf
```

PDF モードでは:
- PDF の内部テキストレイヤーから Markdown を生成する（画像ベースのスキャン PDF は非対応）
- タイトルは以下の優先順位で決定: PDF メタデータの Title > Markdown の H1 見出し > URL のファイル名
- Author と CreationDate も PDF メタデータから抽出される
- `--selector` と `--raw` は PDF URL では使用不可

タイトルが正しく抽出されない場合は `--title` で手動指定できる:

```bash
vault-fetch fetch https://example.com/paper.pdf --title "Volatility-managed commodity futures portfolios"
```

## エンジンの選び方

エンジンは `--engine` > 環境変数 `VAULT_FETCH_ENGINE` > 設定ファイルの `engine` > `cloakbrowser` の順で決まる。失敗しても自動では切り替わらない。

| エンジン | `login`・`--headed` | 使う場面 |
|---|---|---|
| `cloakbrowser` | 可 | 通常はこれを使う |
| `moli` | 不可 | デフォルトのエンジンが 403 か検証画面のエラーになったとき |
| `camoufox` | 可 | 導入済みで、上の 2 つで取得できないとき |

1. 取得に失敗したサイトや、ボット対策のあるサイトでは、先に `vault-fetch history <host>` で過去の結果を確認する。`<host>` は URL ではなくホスト名で、完全一致（`example.com` に `www.example.com` は含まれない）
2. `LAST RESULT` が `ok` のエンジンがあれば、それを使う。過去に `ok` があっても、最後の結果が失敗なら選ぶ根拠にしない。該当するエンジンがなければデフォルトのまま取得する
3. `HTTP 403` か `Bot check (...) did not clear` のエラーになったら、`--engine moli` を 1 回試す

   ```bash
   vault-fetch fetch <URL> --engine moli --dry-run --dest /tmp
   ```

4. `moli` でも取得できず、Camoufox が導入済みなら、`--engine camoufox` を 1 回試す。未導入なら試さない
5. 各エンジンで試すのは 1 回までとする。どれも失敗したら繰り返さず、結果をユーザーに報告する

実サイトで差を確認できたのは spglobal.com だけ（2026 年 12 月に 1、2 回ずつ試し、CloakBrowser と Camoufox は 403、Moli は成功）。ほかのサイトでも Moli が通るとは限らない。

### 取得履歴

`fetch` の結果は `--dry-run` でも `~/.config/vault-fetch/history.jsonl` に記録される。ホスト名は残り、URL のパスとクエリ、エラーの文面、プロキシは残らない。アクセスしたサイトの一覧になるため、ユーザーが消したいときはファイルを削除するよう案内する。プロキシに接続できない場合も、そのサイトの `fetch_error` になる。途中で中断した `fetch` は記録されない。

## Options

| Option | Description |
|--------|-------------|
| `--dry-run` | ファイル保存せず標準出力に出力 |
| `--dest <path>` | 保存先ディレクトリ |
| `--engine <name>` | ブラウザエンジン: `cloakbrowser` / `moli` / `camoufox`（デフォルト: `cloakbrowser`、`fetch`/`login` 両方で有効） |
| `--title <text>` | タイトル/ファイル名を手動指定（HTML/PDF 両方で有効） |
| `--selector <css>` | CSS セレクタで要素を抽出 |
| `--headed` | headed モードで実行（`moli` では不可） |
| `--timeout <sec>` | タイムアウト秒数。検証画面の待ち時間を含む（デフォルト: 30、`0` は無期限） |
| `--tag <name>` | タグ追加（複数指定可） |
| `--field <key=value>` | カスタム frontmatter フィールドを追加（複数指定可、固定スキーマの後ろに追記） |
| `--proxy <url>` | HTTP/HTTPS プロキシ URL（例: `http://host:port`、`fetch`/`login` 両方で有効） |
| `--wait-until <event>` | 待機条件（デフォルト: networkidle） |
| `--skip-session` | 保存済みセッションを使わない |
| `--raw` | Readability をスキップし、フルページ HTML を直接変換 |
| `--no-block-images` | 画像リクエストのブロックを無効化 |
| `--no-block-fonts` | フォントリクエストのブロックを無効化 |
| `--no-block-media` | メディアリクエストのブロックを無効化 |

## Output Format

```yaml
---
title: Page Title
source: https://example.com/article
author:
  - "[[Author Name]]"
published: 2025-06-14
created: 2025-07-03
description: Article description...
tags:
  - clippings
---

Article content in Markdown...
```

## Error Handling

| Error | Cause | Action |
|-------|-------|--------|
| `HTTP 403` | ボット対策による拒否など | 「エンジンの選び方」に従い `--engine moli` を 1 回試す |
| その他の `HTTP 4xx/5xx` | サーバーエラー | URL を確認、`--headed` で再試行 |
| `Bot check (...) did not clear within the timeout` | ボット検証画面を通過できなかった。検出できるのは Cloudflare・Akamai・stooq.com の検証で、ほかは見逃すことがある（Cloudflare の判定は実際のページでは未確認） | `--engine moli` を 1 回試す。検証画面は保存されない |
| `The moli engine cannot show a browser window` | `moli` で `login` か `--headed` を実行した | `--engine cloakbrowser` を指定 |
| `The moli command was not found on PATH`、`The camoufox package is not installed`、`Camoufox's browser is not ready` | エンジンが未導入 | Setup の手順で導入するか、別のエンジンを使う |
| `Selector not found` | CSS セレクタが見つからない | セレクタを確認 |
| `Timeout` | ページ読み込みが遅い | `--timeout` を増やす |
| `dest is required` | 保存先未設定 | `--dest` を指定するか config.yaml を設定 |
| `Readability failed` | 非記事ページ等 | `--raw` または `--selector <css>` で再試行 |
| 認証エラー・ログインページ表示 | セッション切れ | `vault-fetch login <URL>` でセッション更新 |
| `pdf2md returned empty content` | スキャン PDF（画像のみ）等 | OCR 対応の別ツールが必要 |
| PDF のタイトルが不正確 | pdf2md のフォントサイズヒューリスティックの限界 | `--title` で手動指定 |

## Tips

- 取得した本文が検証画面の文章になっていないか確認する（検出できない検証画面がある）
- `--dry-run` は常に `--dest /tmp` と組み合わせる（`dest` は必須引数のため）
- `--selector "article"` や `--selector ".post-content"` でメインコンテンツだけを抽出できる
- `--raw` は非記事ページ（一覧、SPA、テーブル等）で Readability が失敗する場合に有効
- `--headed` はデバッグやボット対策回避に有効
- 画像・フォント・メディアはデフォルトでブロックされる（高速化）。`--no-block-images` 等で個別に解除可能
- PDF のタイトルが正しく抽出されない場合は `--title` オプションで手動指定する
- `--title` は HTML ページでも使用可能（Readability のタイトルを上書き）
- `--field type=clipping --field sentiment=bullish` のように繰り返し指定でき、値は YAML として解釈される（配列・wikilink も可。例: `--field 'ticker=["[[AAPL]]"]'`）
- プロキシは `--proxy` のほか環境変数 `VAULT_FETCH_PROXY` でも指定できる（SOCKS5 は未対応）
- 同名ファイルが既存で source URL が異なる場合は上書きせず連番エイリアス（`Title-2.md` 等）で保存される。同一 source の再クリップは上書き
