# vault-fetch

Obsidian Clipper では取得できない、JavaScript レンダリングや認証が必要な Web ページおよび PDF ファイルをブラウザエンジン（デフォルトはステルス Chromium の CloakBrowser）で取得し、Markdown に変換して Obsidian Vault に保存する CLI ツール。

## 特徴

- [CloakBrowser](https://github.com/CloakHQ/CloakBrowser)（ソースレベルのボット対策パッチ適用済みステルス Chromium）による JS レンダリング後のページ取得
- ブラウザエンジンの選択（CloakBrowser・Moli・Camoufox）
- ボット検証画面の検出（通過を待ち、通過できなければ検証画面を保存せずエラーにする）
- ドメインとエンジンごとの取得履歴
- **PDF から Markdown への変換**（Content-Type で自動判定）
- Readability.js による記事本文の抽出（広告・ナビゲーション除去）、`--raw` モードでフルページ変換も可能
- リソースブロッキング（画像・フォント・メディア）による高速フェッチ
- ボット検出回避（CDP リークパッチ、フィンガープリントランダム化、自動化シグナル除去）
- `--proxy` オプションまたは `VAULT_FETCH_PROXY` 環境変数による HTTP/HTTPS プロキシ対応
- Obsidian Clipper 互換のフロントマター（title, source, author, published, created, description, tags）
- セッション管理（`storageState`）によるログイン済みページの取得
- 設定の 3 層解決（CLI オプション > 環境変数 > 設定ファイル）

## インストール

```bash
# グローバルインストール
npm install -g vault-fetch

# CloakBrowser のステルス Chromium バイナリは初回実行時に自動ダウンロードされます（約200MB、~/.cloakbrowser/ にキャッシュ）
```

ライセンスキーやユーザー登録は不要です。vault-fetch は CloakBrowser を 0.6.5 に固定しています。0.6.5 は無料のバイナリをキーなしで使える最後のバージョンで（Linux x64・Windows x64 は Chromium v146、macOS は v145）、0.7.0 以降は起動のたびにライセンスキーが必要です。キーが必要な新しいバイナリに置き換わらないよう、vault-fetch は起動時に `CLOAKBROWSER_AUTO_UPDATE=false` を設定してバイナリの自動更新を止めます。

Node.js 22.13 以降が必要です。

### ブラウザエンジン

デフォルトは CloakBrowser で、追加の準備は不要です。Moli と Camoufox は任意で導入し、`--engine` で選びます。

| | `cloakbrowser`（デフォルト） | `moli` | `camoufox` |
|---|---|---|---|
| ブラウザ | ステルス Chromium | [Moli](https://github.com/lexmount/moli) | [Camoufox](https://github.com/daijro/camoufox)（Firefox ベース） |
| `login` と `--headed` | 可 | 不可 | 可 |
| 導入方法 | 初回実行時に自動 | `PATH` にある `moli` コマンド | npm パッケージとブラウザ本体 |
| Node.js | 22.13 以降 | `cloakbrowser` と同じ | 22.15 以降 |
| ディスク容量 | 約 700 MB | 約 110 MB | 約 2.4 GB |

**エンジンは自動では切り替わりません。** 取得に失敗すると、エラーを表示して終了コード 1 で終わります。別のエンジンを試すときは、`--engine` を指定して実行し直してください。たとえば 2026 年 12 月に 1、2 回ずつ試したとき、spglobal.com は CloakBrowser と Camoufox に 403 を返し、Moli では取得できました。

**Moli**: [Moli の README](https://github.com/lexmount/moli) に従って導入し、`moli` を `PATH` の通った場所に置きます。vault-fetch は Moli 1.1.31 でテストしています。

**Camoufox**: vault-fetch と同じ場所にパッケージを入れ、ブラウザ本体をダウンロードします。

```bash
npm install -g camoufox@0.5.9
camoufox fetch
```

`npx` では、両方のパッケージを指定します。

```bash
npx camoufox@0.5.9 fetch
npx -p vault-fetch -p camoufox@0.5.9 vault-fetch fetch https://example.com/article --engine camoufox --dry-run --dest /tmp
```

- 対応するパッケージのバージョンは 0.5.9 だけです。
- vault-fetch は、取得の途中でブラウザ本体をダウンロードしません。`camoufox fetch` を中断した場合は、初回の使用時に小さなデータファイル（約 1.5 MB）がダウンロードされることがあります。
- `CAMOUFOX_EXECUTABLE_PATH` は使えません。設定している場合は解除してください。

## 使い方

`npx` でインストールなしでも実行できます:

```bash
npx vault-fetch fetch https://example.com/article --dry-run --dest /tmp
```

### ページの取得・保存

```bash
# Obsidian Vault に保存
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings

# 標準出力に出力（保存しない）
vault-fetch fetch https://example.com/article --dry-run --dest /tmp

# headed モードで実行（デバッグ用）
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --headed

# 特定の CSS セレクタのみ抽出（Readability をスキップ）
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --selector "article"

# タグを追加
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --tag tech --tag ai

# 非記事ページをフルページ変換（Readability をスキップ）
vault-fetch fetch https://example.com/table-page --dest ~/Documents/Obsidian/Clippings --raw

# 画像を含めてフェッチ（デフォルトではブロック）
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --no-block-images

# PDF を取得して Markdown に変換（自動判定）
vault-fetch fetch https://example.com/report.pdf --dest ~/Documents/Obsidian/Clippings

# プロキシ経由でフェッチ
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --proxy http://proxy:8080

# 別のブラウザエンジンを使う
vault-fetch fetch https://example.com/article --dest ~/Documents/Obsidian/Clippings --engine moli
```

### PDF 対応

サーバーが `Content-Type: application/pdf` を返す場合、vault-fetch は自動的に PDF をダウンロードし、[pdf2md](https://github.com/opendocsg/pdf2md) で Markdown に変換します。追加のフラグは不要です。

- タイトルは優先順位に従って抽出: PDF メタデータ（`dc:title` / `info.Title`）> Markdown の最初の `#` 見出し > URL のファイル名
- 著者・公開日も PDF メタデータから抽出（存在する場合）
- 自動抽出が不正確な場合は `--title` で手動指定可能
- `--selector` および `--raw` オプションは PDF URL と併用不可
- セッション機能により認証付き PDF のダウンロードにも対応

### ログイン（セッション保存）

認証が必要なサイトの場合、事前にログインしてセッションを保存できます。

```bash
vault-fetch login https://note.com
# → ブラウザが開く → 手動でログイン → ターミナルで Enter を押す
```

以降の `fetch` でそのドメインのセッションが自動的に使用されます。セッションファイルにはログインの Cookie が入るため、Linux と macOS では、`login` は本人だけが読める権限で保存します。

`login` でも `--engine` を指定できます。Moli は画面を表示できないため、設定で `moli` を選んでいる場合は `--engine cloakbrowser` のように別のエンジンを指定してください。セッションファイルはドメインごとに 1 つで、どのエンジンでも同じファイルを使います。ただし、別のエンジンで保存したログインをサイトが受け付けるかは未確認です。

### ボット検証画面

ページの前にボット検証画面を表示するサイトがあります。vault-fetch は `--timeout` の時間まで通過を待ちます（`--timeout 0` は無期限）。通過できなければ、何も保存せずエラーで終わります。

```
Error: Bot check (cloudflare) did not clear within the timeout: https://example.com/article
```

このエラーは、ページがないという意味ではなく、サイトがブラウザを通さなかったことを示します。`--timeout` を延ばすか、別の `--engine` を試してください。

検出できるのは、Cloudflare（`cloudflare`）、Akamai（`akamai`）、stooq.com が使う JavaScript の検証（`js-verify`）です。Cloudflare の判定条件は、実際のページでは未確認です。ほかの検証画面は見逃すことがあり、その場合は検証画面が記事として保存される可能性があります。`login` では検証画面を判定しません。

### 取得履歴

`vault-fetch history` は、これまでの結果をドメインとエンジンごとに表示します。エンジンを選ぶときの参考になります。

```
$ vault-fetch history www.example.com
HOST             ENGINE        OK  FAIL  LAST        LAST RESULT
www.example.com  cloakbrowser   0     2  2026-12-12  http_error 403 (networkidle)
www.example.com  moli           1     0  2026-12-12  ok 8,412 chars (networkidle)
```

ドメインを省くと、すべてのドメインを表示します。ドメインはホスト名の完全一致で、`example.com` を指定しても `www.example.com` は含みません。

`fetch` を実行するたびに（`--dry-run` を含む）、`~/.config/vault-fetch/history.jsonl` に 1 行を追記します。

- **記録する項目**: 日時、指定した URL のホスト名、エンジン、待機条件、結果。該当する場合は HTTP のステータスコード、Markdown の文字数、検証画面の種類
- **記録しない項目**: URL のパスとクエリ、エラーの文面、プロキシ
- **記録の対象外**: `login`、Ctrl+C などで中断した `fetch`、サイトに関係のない失敗（オプションの誤り、エンジンの未導入、一致する要素のないセレクタなど）

結果は `ok`、`http_error`、`challenge`（検証画面）、`timeout`、`no_content`（本文を抽出できない）、`fetch_error`（その他の失敗）のいずれかです。プロキシに接続できない場合も、そのサイトの `fetch_error` になります。

**このファイルは、アクセスしたサイトの一覧になります。** 所有者だけが読み書きできる権限（0600）で作成し、自動では削除しません。履歴を消すには、ファイルを削除してください。

### fetch オプション

| オプション | 説明 |
|---|---|
| `--dest <path>` | 保存先ディレクトリ（必須） |
| `--engine <name>` | ブラウザエンジン: `cloakbrowser` / `moli` / `camoufox`（デフォルト: `cloakbrowser`） |
| `--title <text>` | タイトル/ファイル名を手動指定 |
| `--headed` | ブラウザを表示して実行（`moli` では不可） |
| `--selector <css>` | CSS セレクタで要素を抽出 |
| `--timeout <sec>` | タイムアウト秒数。検証画面の待ち時間を含む（デフォルト: 30、`0` は無期限） |
| `--tag <name>` | タグ追加（複数指定可） |
| `--wait-until <event>` | 待機条件: `load` / `domcontentloaded` / `networkidle`（デフォルト: `networkidle`） |
| `--skip-session` | 保存済みセッションを使わない |
| `--dry-run` | 保存せず標準出力に出力 |
| `--raw` | Readability をスキップし、フルページ HTML を直接変換 |
| `--no-block-images` | 画像リクエストのブロックを無効化 |
| `--no-block-fonts` | フォントリクエストのブロックを無効化 |
| `--no-block-media` | メディアリクエストのブロックを無効化 |
| `--proxy <url>` | HTTP/HTTPS プロキシ URL（例: `http://host:port`） |

## 設定

### 設定ファイル

`~/.config/vault-fetch/config.yaml`:

```yaml
# Obsidian Vault の保存先
dest: ~/Documents/Obsidian/Clippings

# デフォルトタグ
tags:
  - clippings

timeout: 30

# ブラウザエンジン: cloakbrowser（デフォルト）、moli、camoufox
engine: cloakbrowser
```

`login` がこのファイルから読むのは `engine` だけです。

### 環境変数

| 変数 | 説明 |
|---|---|
| `VAULT_FETCH_DEST` | 保存先ディレクトリ |
| `VAULT_FETCH_TIMEOUT` | タイムアウト秒数 |
| `VAULT_FETCH_PROXY` | HTTP/HTTPS プロキシ URL |
| `VAULT_FETCH_ENGINE` | ブラウザエンジン |

### 優先順位

CLI オプション > 環境変数 > 設定ファイル > デフォルト値

## 出力例

```yaml
---
title: ADHDの自分が毎日クッソ集中できるようになった習慣
source: https://note.com/simplearchitect/n/n8389e1b4fbde
author:
  - "[[牛尾　剛]]"
published: 2025-06-14
created: 2025-07-03
description: 自分はADHDですので、もちろん集中力は暗黒です...
tags:
  - clippings
---

記事の本文が Markdown で続きます...
```

## 開発

```bash
npm run build        # tsup でビルド
npm test             # vitest でテスト実行
npm run test:engines # 全エンジンのテスト（Moli と Camoufox の導入が必要）
npm run typecheck    # 型チェック
```

## ライセンス

MIT
