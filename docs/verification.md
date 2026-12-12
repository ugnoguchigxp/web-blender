# 検証記録　2026-12-12

macOS / Bun 1.4.4 / Node.js 24.11.1 / Playwright 1.65.1（Chromium、消音、ソフトウェア描画）。Web 確認にはローカルホスト上の一時サーバーと空の専用 DB を使用しました。確認後に終了コード 0 で停止し、待ち受けが残っていないことを確認しました。既存アプリの DB・設定と実会話は使用していません。

## 結果

| 段階 | 確認内容 | 結果 |
| --- | --- | --- |
| 部分 | [実エンジンと原稿](../tests/engine.test.ts)。単純代入と関数引数の識別、指数表記、寸法・接触・傾き、方向違い、直立、断面の欠落・分解能、浮き、単位、空の形、穴あき板、トレー | 9 件合格 |
| 部分 | [CLI](../tests/cli.test.ts)。オフライン動作、不正なポート・引数、標準入力の上限、検査失敗時の JSON と終了値 | 3 件合格 |
| 結合 | [Hono と SQLite](../tests/studio.test.ts)。空 DB の初期化競合、独立した接続からの同時保存、選択、条件不成立、復元、全変形、色、削除、不正入力、出力の不変性、通知の失敗と切断 | 9 件合格 |
| 通し | [実ブラウザと実 CLI](../tests/browser.e2e.ts)。メッシュ選択 → CLI で角度変更 → 原稿の競合 → 条件未達 → 画面で再編集 → 部品追加 → 復元 → 版を指定した出力。ハンドル移動と中断、下書き保持、復元中の競合、通信障害からの復帰、同名グループの部品選択と色変更も確認 | 6 件合格 |
| 表示 | 1440 × 900 の [編集画面](editor.png) と、390 × 844 へ縮めた際の全体表示・プロパティ | Chromium で確認。スマホ実機でのタッチ操作は未実施 |
| その他 | `bun install --frozen-lockfile --ignore-scripts`、`bun run verify`、`bun audit --audit-level=high` | 依存固定、型・静的検査、21 件 119 アサーション、ビルド成功。公開対象のみを複製した環境でも再確認。監査の該当報告 0 |

CLI 起動直前から、既に開いたページで対象版の GLB を読み込み、最初の描画処理後に版番号を確認するまでを計測しました。3 部品、632 三角形の作例で 429 / 3,493 / 668 ms でした。確認中に実装と端末負荷が変わっており、性能保証や p95 の根拠には使いません。モニター表示までの遅延や LLM の推論時間は含みません。

## エンジンを選んだ根拠

比較元は旧版の `forma-3d@0.4.5` です。上流は [Sculta](https://github.com/wrong-nebula/sculta) に改名されました。`npm view forma-3d@0.4.6 deprecated` も `sculta-3d` を案内しています。[0.4.6 のリリース記録](https://github.com/wrong-nebula/sculta/releases/tag/v0.4.6) には GLB、接合、STEP、CLI 診断に関する修正があります。

[最終のスタンド](../examples/stand.forma) に `section(rest, 20)`、`section(rest, 70)` と `clearance(rest, base)` を追記し、各パッケージの CLI で `eval --strict --critique --scene --json` を実行しました。

| 出力 | Forma 0.4.5 | Forma 0.4.6 | Sculta 0.4.6 |
| --- | --- | --- | --- |
| 台座・受け・背板 | 3 部品すべて水密 | 同じ | 同じ |
| 台座の外形 | 90 × 70 × 6 mm | 同じ | 同じ |
| 断面の Y 範囲、20 mm | 7.540 〜 13.751 | 同じ | 同じ |
| 断面の Y 範囲、70 mm | 20.937 〜 27.149 | 同じ | 同じ |
| `clearance(rest, base)` | `INTERSECTING` | `CONTACT` | `CONTACT` |
| `lint.contacts` | 台座との 2 組が `FlushContact` | 同じ | 同じ |

二つの 0.4.6 では、時間と説明文を除く JSON、GLB の `asset` を除く JSON と形状バイナリ、768 px の PNG が一致しました。GLB の生成者名や付帯情報、WASM 本体のハッシュは異なります。確認はこの作例に限られます。全モデルの互換性は未検証です。

Sculta ではスタンドの GLB、OBJ、STL、3MF、STEP、PNG、SVG を生成しました。OBJ には 3 オブジェクト、STEP には `CYLINDRICAL_SURFACE` と `PLANE` があり、3MF は ZIP 整合性検査に合格しました。保存版の [GLB](stand.glb) と [PNG](stand.png) は同じ定義から再出力したファイルとバイト単位で一致しました。外部 CAD への再取込、製造可否、Blender ブリッジ、MCP、推論モデルによる自律作業は未検証です。

## 再実行

```sh
bun install --frozen-lockfile --ignore-scripts
bun test tests/engine.test.ts tests/cli.test.ts
bun test tests/studio.test.ts
bun run verify
```

通し試験ではシーンを書き換えます。利用者がテスト用に起動する場合は、リポジトリ直下から次のように一時ディレクトリを使います。Playwright 用 Chromium が必要です。未導入なら `bunx playwright install chromium` を実行してください。サーバーの起動・停止は作業者の許可範囲で行います。

```sh
root="$PWD"
work=$(mktemp -d)
cd "$work"
bun "$root/api/db/migrate.ts"
WB_PORT=49318 bun "$root/api/app/server.ts"
```

別のターミナルでリポジトリ直下から `WB_TEST_PORT=49318 bun run test:browser` を実行します。終了後は最初のターミナルで Ctrl+C を押します。試験はサーバーを自動起動しません。
