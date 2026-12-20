# Forma Studio · Web Blender

Forma Studio は、手元の PC で動くパラメトリック 3D エディタです。ブラウザと CLI で同じモデルを編集し、幅や角度を変えながら部品の寸法や接触を検査できます。AI エージェントに作成や修正を依頼したときは、候補の四面図と実測値を比較し、採用した案だけを履歴に残せます。

[クイックスタート](#クイックスタート) · [基本操作](#基本操作) · [CLI](#cli) · [AI 連携](#ai-連携) · [サンプル](#サンプル) · [開発と貢献](#開発と貢献) · [ライセンス](#ライセンス)

## クイックスタート

[Git](https://git-scm.com/)、[Bun](https://bun.sh/)、WebGL 2 対応のブラウザを用意します。Bun 1.4.4 と Chromium で動作を確認しています。手動での編集に Blender 本体や API キーは不要です。

```sh
git clone https://github.com/ugnoguchigxp/web-blender.git
cd web-blender
bun install --frozen-lockfile --ignore-scripts
bun run dev
```

[http://127.0.0.1:4318](http://127.0.0.1:4318) を開くと、初回はスマホスタンドが表示されます。

1. 左の部品一覧で背板 `rest` を選びます。
2. 右の「シーン全体のパラメータ」で `angle` を `15` から `20` に変え、Enter を押します。
3. 背板が下端を支点に傾き、左の「変更履歴」に新しい版が追加されます。

続けて [CLI で同じモデルを編集する](#ブラウザと同じモデルを編集する)場合は、サーバーを起動したままにします。終了するときは起動したターミナルで Ctrl+C を押します。

![Forma Studio の編集画面。中央にスタンド、左にブラウザと CLI の変更履歴、右にパラメータと寸法・接触・傾きの検査結果](docs/editor-history.png)

左の「変更履歴」に、ブラウザで 20° に変更した版と、CLI で 15° に戻した版が並んでいます。

## 基本操作

| やりたいこと | 操作 |
| --- | --- |
| 視点を変える | ドラッグで回転、右ドラッグで平行移動、ホイールでズーム。`F` で全体表示 |
| 形を作る | 「追加」で立方体・円柱・球を配置し、「加工」で面取り、中空化、ブーリアン演算などを適用 |
| 部品を動かす | `V` で選択、`G` で移動、`R` で回転、`S` で拡縮 |
| 質感を変える | 部品を選び「テクスチャー」で色、凹凸、粗さの PNG を指定 |
| 版を復元・出力する | 上部の作品名から「作品ライブラリ」を開き、保存版を選択。GLB、PNG、STL、3MF、OBJ、STEP に対応 |
| 3D プリントに備える | 保存版の「3D プリント · 姿勢を検査」で向きごとの指摘を比較し、3MF や STL を出力 |
| 動きを確認する | 「アニメーション」で手元の GLB を開き、クリップを再生。試した姿勢は作品に保存されません |

[ブラウザ操作ガイド](docs/usage.md) · [FDM 向けの検査と出力](docs/3d-printing-spec.md#実装済みの操作) · [アニメーションの操作と対応形式](docs/animation-mode.md)

## CLI

### ファイルを検査する

インストール後、次のコマンドはサーバーを起動せずに実行できます。作品の履歴には影響しません。

```sh
bun run wb check examples/stand.forma --expect examples/stand.json
```

台座が 90 × 70 × 6 mm か、背板と受けがそれぞれ台座に接触しているか、背板が 15° 傾いているかを調べます。[4 件の検査条件](examples/stand.json)に対する結果は JSON の `report.checks` に出ます。

### Blender のモデルを配布用 GLB にする

Blender で保存した `.blend` または未圧縮の `.glb` から、meshopt と非可逆 WebP 品質70を使った配布用 GLB を作れます。

```sh
bun run glb:pack avatar.blend --out out/avatar.glb --preview
```

`.blend` を入力するときは Blender を用意します。コマンドは形状・骨格・モーション・画像を照合してから出力します。`--preview` を付けると Chromium で前後を描画し、`out/avatar-preview.png` に並べます。初回は `bun x playwright install chromium` でプレビュー用の Chromium を用意します。サーバーの起動は不要です。[対応表・AO 焼き込みなどのオプション](docs/animation-mode.md#blender-の原本から配布用-glb-を作る)

### ブラウザと同じモデルを編集する

`bun run dev` の実行中に別のターミナルを開き、リポジトリのルートで作品名、現在の版番号 `revision`、パラメータ `params` を確認します。

```sh
bun run wb scene
```

クイックスタートで角度を 20° に変えた直後の版が `2` なら、以下で 15° に戻し、検査に合格した版を出力できます。

```sh
echo '{"type":"params","values":{"angle":15}}' | bun run wb edit - --base 2 --expect examples/stand.json
bun run wb export stand-r3 --revision 3
```

成功するとブラウザにも `r3` が表示され、新しいディレクトリ `stand-r3/` に `scene.glb` と `scene.png` が出力されます。版番号が異なる場合は、`--base` に編集前の版、`--revision` に保存後の版を指定してください。ほかの操作で版が進んだ場合は、`wb scene` で変更内容を確認してから編集し直します。

コマンド一覧は `bun run wb help`、形状を定義するスクリプトの書き方は [Forma ガイド](docs/forma.md) を参照してください。

## AI 連携

### MCP 対応の AI から使う

Forma Studio を起動し、[MCP の設定例](docs/eumenes.md#外部エージェントから-mcp-で提案する)に沿ってクライアントに `web-blender` を登録します。この方法では Forma Studio 側に API キーを設定する必要はありません。

例えば「背板をあと 5 度立てて。台座の寸法と接触は維持して」と依頼できます。候補の作成や検査の進み具合は「作業履歴」で確認できます。[エージェントの操作手順](docs/llm.md) · [Eumenes との連携](docs/eumenes.md)

### LLM の候補を比較する

ブラウザの「AI と変更候補」から直接依頼するには、起動前にサーバーの環境変数を設定します。

| 環境変数 | 設定する値 |
| --- | --- |
| `OPENAI_API_KEY` または `OPEN_AI_API_KEY` | OpenAI の API キー |
| `WB_LLM_MODEL` | 画像入力と関数呼び出しに対応する利用可能なモデル名 |

候補の四面図と実測値を確認し、「この案を調整」で修正を依頼するか、「採用」で保存します。新しいモデルを別作品として作る場合は「新しい作品」を選びます。

この機能は依頼文、対象の設計情報、実測値、視点や画像を OpenAI に送信します。1 件の依頼で複数回の API 呼び出しが発生します。

## サンプル

形を編集するには、新しい作品を作り、[スクリプト画面](docs/usage.md#forma-原稿を編集する)に `.forma` ファイルの内容を貼り付けます。動きを見るには「アニメーション」から GLB を開きます。

| 作例 | 試せること | 関連ファイル |
| --- | --- | --- |
| [スマホスタンド](examples/stand.forma) | パラメータの変更、部品間の接触と角度の検査 | [検査条件](examples/stand.json) · [四面図](docs/stand.png) · [GLB](docs/stand.glb) |
| [穴あきプレート](examples/plate.forma) | 4 か所の穴あけと断面の確認 | [Forma の加工例](docs/forma.md#手元の作例) |
| [トレー](examples/tray.forma) | 角の面取り、肉厚を指定した中空化 | [FDM 検査設定](examples/fdm.json) |
| [AI Maid-san r55](examples/animation/AI-Maid-san.glb) | 歩きと走り、服や髪の揺れ、会話の身振りと表情 | [アニメーションの操作](docs/animation-mode.md#ai-maid-san-と-midnight-の動き) · [ライセンス](examples/animation/Eumenes-LICENSE.txt) |
| [ネイビーの三つ揃い・全身](examples/midnight-r28.forma) | スーツと革靴の造形、立ち姿での表情と身振り | [全身版 r46 GLB](examples/animation/Midnight-r46-Idle.glb) · [アニメーションの操作](docs/animation-mode.md#ai-maid-san-と-midnight-の動き) |
| [ネイビーの三つ揃い・上半身](examples/midnight.forma) | 上着や顔の部品の造形 | [制作記録](examples/animation/expressions/README.md) |

## 保存先と接続範囲

作品と履歴は `.web-blender/studio.sqlite` に保存します。ブラウザと CLI は編集中の作品と部品の選択を共有し、視点はタブごとに保持します。履歴は自動削除されません。

サーバーは `127.0.0.1` で待ち受けます。認証機能はないため、外部へのポート転送は避けてください。ポートを変える場合はサーバー、CLI、MCP の `WB_PORT` をそろえます。

## 開発と貢献

画面は [React と Three.js](web/src/)、API と保存処理は [Hono と SQLite](api/) で構成しています。[CLI](cli/) と [MCP](mcp/) はブラウザと同じ API を使い、[共有スキーマ](shared/schemas/) で入出力を検証します。

```sh
bun run verify
```

型検査、静的検査、実際の形状エンジンを使ったテスト、Web ビルドを実行します。[GitHub Actions](https://github.com/ugnoguchigxp/web-blender/actions/workflows/verify.yml) でも `main` へのプッシュとプルリクエストで同じ検証を行います。

不具合は [Issues](https://github.com/ugnoguchigxp/web-blender/issues) に、再現手順、期待した結果、実際の結果、使用環境を添えて報告してください。プルリクエストには変更の目的と確認方法を添えてください。

[技術設計](docs/plan.md) · [開発計画](docs/ai-modeling-plan.md) · [検証手順と記録](docs/verification.md) · [AI モデリングの評価](docs/evaluation.md)

## ライセンス

コードと作例は [MIT License](LICENSE) で公開しています。[SQLite 層](api/db/) は `hono-standard` の `variant/sqlite` を基に変更し、[元の MIT ライセンスと著作権表示](docs/hono-standard-LICENSE.md) を同梱しています。

形状計算には [Sculta](https://github.com/wrong-nebula/sculta)（`sculta-3d@0.4.6`、GPL-3.0-or-later）を別プロセスで呼び出します。各依存パッケージにはそれぞれのライセンスが適用されます。
