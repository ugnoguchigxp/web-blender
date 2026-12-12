# Forma Studio · Web Blender

ブラウザで部品を作り、LLM の変更案を同じ画面で比較・採用できるローカル 3D エディタです。ブラウザと CLI は同じ部品 ID、実測値、版履歴を使います。

Three.js で表示し、Sculta で形状を計算し、Hono と SQLite で版を管理します。Blender 本体やそのフォークではありません。Blender で作業を続ける場合は GLB を取り込めます。

![スタンドの背板を選び、移動ハンドル、履歴、寸法、接触と傾きの実測を表示している編集画面](docs/editor.png)

[Forma の使い方](docs/forma.md) ・ [LLM の操作手順と調査](docs/llm.md) ・ [開発ロードマップと達成条件](docs/roadmap.md) ・ [共同編集の技術設計](docs/plan.md) ・ [評価手順](docs/evaluation.md) ・ [検証記録](docs/verification.md)

## 試す

[Bun](https://bun.sh/) 1.4.4 と Chromium で確認しました。3D 操作には WebGL 2 が必要です。エンジンのグローバルインストール、Blender 本体、LLM の API キーは不要です。

```sh
git clone https://github.com/ugnoguchigxp/web-blender.git
cd web-blender
bun install --frozen-lockfile --ignore-scripts
bun run wb check examples/stand.forma --expect examples/stand.json
```

この検査はサーバー不要です。台座 90 × 70 × 6 mm、背板と受けの台座への接触、背板の +Y 方向 15° を確認します。[四面図](docs/stand.png) と [GLB](docs/stand.glb) は同じ例の実出力です。

### ブラウザで作る

利用者が次のコマンドでローカルサーバーを起動し、[127.0.0.1:4318](http://127.0.0.1:4318) を開きます。作業終了時は起動したターミナルで Ctrl+C を押します。

```sh
bun run dev
```

1. 初回は [スタンド](examples/stand.forma) が開きます。背板をクリックすると `rest` が選ばれます。右の `angle` を 20 に変えて Enter を押すと、下端を基準に傾きます。左の履歴には操作ごとに版が増えます。
2. ドラッグで視点回転、右ドラッグで平行移動、ホイールでズームします。V で選択、G で移動、R で回転、S で拡縮、F で全体表示。軸をドラッグ中は手元でプレビューし、離すと検査して共有します。
3. 「追加」から立方体・円柱・球を作成できます。「寸法を指定して追加」では寸法と位置を入力できます。「加工」から面取り、ブーリアン、中空化、配列、整列、断面計測を選べます。「空のシーンを作成」で始めた場合も、前の作品は履歴から復元できます。
4. 「回転支点」の「下端」で底の位置を基準に回転できます。「接触を保持」をオンにすると、以後の編集で指定した接触を検査します。履歴からは元に戻す、やり直す、任意の版を復元する操作ができます。復元の確認中に別の版が保存された場合は、履歴を選び直してください。画面では直近 30 版を表示します。「GLB」と「四面図」は現在の版の出力です。

未保存のスクリプトは、編集画面を閉じても同じタブ内に残ります。再読み込みやタブの終了で消えます。編集中に別の版が保存された場合は必要な箇所をコピーし、「下書きを破棄」で最新版を読み込んでから変更を適用してください。

### LLM の候補を比較する

外部エージェントは `wb propose` で候補を作れます。ブラウザの「AI と変更候補」は現行版の候補を優先して表示します。緑の輪郭、四面図、寸法と接触の実測を確認して採用します。過去の候補は一覧から開き、最新版で再評価できます。

ブラウザから依頼するときは、サーバー側に `OPENAI_API_KEY` または `OPEN_AI_API_KEY` と、`WB_LLM_MODEL` を設定して起動します。画像入力と関数呼び出しに対応する利用可能なモデルを指定します。設定後は「AI と変更候補」の依頼欄を使えます。送信時に依頼、原稿と実測値、選択と視点、表示の縮小画像を OpenAI に渡します。ブラウザと CLI での手動編集にはこの設定は不要です。[LLM の操作ガイド](docs/llm.md) ・ [Responses API の関数呼び出し](https://developers.openai.com/api/docs/guides/function-calling)

### Eumenes と MCP から共同編集する

Eumenes の会話画面で Web Blender を開き、部品を選んで「この背板を 5 度起こして」と頼めます。候補を比較して採用すると、両画面が更新され、会話に保存版へのリンクが残ります。外部の MCP クライアントからも同じシーンに変更を提案できます。[接続、操作例、MCP 設定](docs/eumenes.md)

### CLI から同じシーンを編集する

同じディレクトリで別のターミナルを開きます。最初に `scene` で `revision`、`selected`、`params` を読みます。以下は、スタンドの `angle` をブラウザで 20 に変えた直後に `revision` が 2 だった場合です。版番号が異なる場合は確認した版を指定します。

```sh
bun run wb scene
echo '{"type":"params","values":{"angle":15}}' | bun run wb edit - --base 2 --expect examples/stand.json
bun run wb export stand-r3 --revision 3
```

成功するとブラウザにも r3 が表示され、`stand-r3/` にその版の `scene.glb` と `scene.png` が出ます。出力先は新しいディレクトリを指定します。古い版を元にした編集は拒否されます。競合したら現状を読み直して変更内容を再検討します。

## 現在の範囲

| 利用場面 | 入口 |
| --- | --- |
| 形状言語、単発の生成、形式別の出力 | `bun run forma spec`、`bun run forma --help`。上流で改名された [Sculta](https://github.com/wrong-nebula/sculta) の CLI を `sculta-3d@0.4.6` に固定 |
| 条件付きの検査 | `bun run wb check`。SQLite への保存なし |
| ブラウザとの共同編集 | `bun run wb help`。ローカルの同じ Hono API を利用。接続ポートは両方で `WB_PORT` を指定可能 |
| LLM | CLI・MCP または Eumenes から候補作成。ブラウザで比較・採用。OpenAI を設定すると Web Blender 画面からも依頼可能 |

一つのローカル環境で一つのシーンを共有します。サーバーは `127.0.0.1` で待ち受けます。信頼できる端末で使用し、外部へのポート転送を避けてください。SQLite は作業ディレクトリの `.web-blender/studio.sqlite` です。編集のたびに形状定義・検査結果・GLB・PNG を保存します。選択は実行中のブラウザと CLI で共有します。確定版にはその時点の選択と回転支点も記録します。視点はタブごとに維持します。アカウント認証、外部公開、履歴の自動整理は実装していません。

`bun run verify` で型・静的検査、実エンジン、CLI と SQLite の試験、Web ビルドを実行できます。GitHub Actions でも `main` への push とプルリクエストで実行します。サーバー起動を伴う手順は [検証記録](docs/verification.md) に分けました。

## ライセンス

本プロジェクトのコードと作例は [MIT License](LICENSE) で公開しています。[SQLite 層](api/db/) は `hono-standard` の `variant/sqlite` を基に、このアプリ向けに変更しました。[元の MIT ライセンスと著作権表示](docs/hono-standard-LICENSE.md) も同梱しています。

形状計算には [Sculta](https://github.com/wrong-nebula/sculta)（`sculta-3d@0.4.6`、GPL-3.0-or-later）を別プロセスで呼び出します。エンジン本体は依存パッケージとしてインストールします。各依存パッケージにはそれぞれのライセンスが適用されます。
