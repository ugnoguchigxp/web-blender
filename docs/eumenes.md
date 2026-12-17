# 会話をしながら同じ 3D モデルを編集する

Web Blender のブラウザ、CLI、Eumenes、MCP クライアントで、同一端末の 1 つのシーンを共有できます。保存先は Web Blender の `.web-blender/studio.sqlite` です。Eumenes は選択と視点を会話に結び付け、採用した版へのリンクを残します。両画面のカメラと選択は各自で操作できます。

## 色や質感を見比べる

色のテクスチャーを持つ作品は、Web Blender と Eumenes の両方でスタジオ照明を使って表示します。青い背景と面光源を使い、最初は正面から表示します。単体版では「表示とスナップ」の「スタジオ照明」をオフにすると通常照明に戻ります。アニメーション確認画面でも、色のテクスチャーを持つ GLB にスタジオ照明が適用されます。

Eumenes 内の Web Blender では「陰影」で質感を確認し、「稜線」で輪郭線を重ねられます。照明と背景はプレビューにだけ使います。保存版や書き出した GLB に照明は追加されません。

## Eumenes でスタンドを直す

2026 年 12 月 13 日の[通し試験](verification.md)では、Eumenes 標準の OpenAI 互換 API 接続で候補の作成から保存版の再表示まで確認しました。検証端末の LARM では最初の候補を返す前に出力上限に達しました。

同じクラウド経路を使う場合は Eumenes の「設定」→「AIと接続」で OpenAI 互換 API を登録します。ベース URL は `https://api.openai.com/v1`、認証は環境変数名 `OPEN_AI_API_KEY` または `OPENAI_API_KEY` を指定します。Chat Completions に対応するモデルを会話に割り当てて保存します。Web Blender の環境変数だけでは Eumenes の接続先は変わりません。クラウド接続では依頼文、部品の原稿や実測値などが接続先へ送られます。

1. このリポジトリで `bun install --frozen-lockfile --ignore-scripts` の後、`bun run dev` で Web Blender を起動します。[Web Blender](http://127.0.0.1:4318) にスタンドが表示されます。既存 DB なら作業中のシーンが開きます。
2. `apps/web-blender` を含む Eumenes を起動します。開発環境に変更を反映する場合は Eumenes 側で `bun run dev:apply` を使います。ポートを変更した場合は両バックエンドの `WB_PORT` を揃えます。接続先は `127.0.0.1` に限定しています。
3. Eumenes の会話画面から **Web Blender** を開き、背板 `rest` を選びます。会話には Eumenes の推論設定を使います。Web Blender の AI 欄を直接使うときだけ [別途設定](../README.md#llm-の候補を比較する) が必要です。
4. 初期傾斜 15° のスタンドなら「この背板を 5 度起こして。下端はそのままで台座との接触も保ち、傾斜を実測して」と頼みます。送信したときの表示版、部品、視点を使います。**候補を比較** で差分・実測 10°・接触を確認してから **採用** します。採用前は両画面の保存版が変わりません。
5. 受け `lip` を選び、移動量 X に 2 を入れ **適用** を押すと、検査を通った変更が保存されます。位置と回転は相対値、寸法は変更後の外形寸法です。背面を表示して「この受けを画面の右へ 1 mm 動かして」と頼むと、画面の右は世界座標の −X です。
6. 会話の `Web Blender r…` リンクまたは保存版一覧から採用時の 3D を開けます。GLB・四面図・原稿・実測 JSON を取得できます。**作業を再開** で現行版へ戻ります。リンクは保存した DB が必要です。異なる DB やハッシュの一致しないデータは表示しません。

CLI などの操作で版が進んだ場合は、現在の版を確認し、元の依頼を会話で再評価してください。旧候補の採用はできません。処理中は取消、比較後は破棄を選べます。接続が切れたら同じ DB の Web Blender に再接続して、候補と保存版を確認してください。

## 外部エージェントから MCP で提案する

印刷を希望する場合は [FDM の操作手順](llm.md#fdm-印刷を希望する場合) に従います。Web Blender の MCP では保存版に対して `print_check`、`print_read`、`print_cancel` を使えます。`saved.verified` は GLB の照合結果です。印刷ファイルは `print_read` の `run.selections[].files[]` にある版付き URL、バイト数、SHA-256 を使って確認します。配置は `reviewUrl` で選べます。接続先の画面がこれらに未対応の場合は Web Blender の作品ライブラリを使ってください。

Web Blender 起動中に、stdio 対応クライアントの MCP サーバー設定へ登録します。パスは自分のチェックアウトの絶対パスに置き換えます。Web Blender のルートから直接起動する場合は `bun run mcp` です。Eumenes の登録アプリは同じ HTTP API を直接使うため、この設定は不要です。

```json
{
  "mcpServers": {
    "web-blender": {
      "command": "bun",
      "args": ["--no-env-file", "/absolute/path/to/web-blender/mcp/server.ts"],
      "env": { "WB_PORT": "4318" }
    }
  }
}
```

接続後は「別の作品として、白いスタンドを作って。保存する前に画像を見せて」のように依頼します。会話アプリ側の AI が解釈と画像確認を担当し、Web Blender 側では追加の AI を呼びません。使えるツールは通常 7 個で、ホストがフォーム確認に対応しているときは 8 個です。ツールが更新されない場合は MCP クライアントで接続し直してください。

| ツール | 使うタイミング |
| --- | --- |
| `project_list` | 作品名の一部を `query` に指定。縮小画像と `resumeUrl` を返す。閲覧では切り替わらない。他の作品なら利用者がリンクから「最新版で編集を再開」を押した後に読み直す |
| `scene_read` | 最初は `{"summary":true}` で作品・部品・寸法値と操作を確認。全原稿と手順は `{}`、過去版は `sceneId` と `revision` を指定。編集元には現行版を使う |
| `request_prepare` | 1 回の依頼につき 1 件。新規なら `mode: "new"`、修正なら `mode: "edit"`。保存前の案から続ける場合は `parent` に案の `id` と `hash` を指定 |
| `request_progress` | 外部での長い原稿作成・再試行の節目に、`sceneId`、`baseRevision`、`requestId`、`message` を指定。公開する作業内容を 160 文字以内の 1 行で伝える。ローカル DB に残り、試行回数や版は変わらない |
| `candidate_create` | 依頼 ID、元版、対象と変更を指定。新規は `createProject`。ひとつの案に複数操作を含めるときは `batch`。選択なしなら `selectedId: null` |
| `candidate_read` | `running` の間は間を置き、同じ ID で照会。`image: true` で四面図、`source: true` で編集用の原稿と操作も取得。差分と未達を確認し、`reviewUrl` を示す |
| `candidate_cancel` | 実行中の候補を取り消す。比較可能な案の破棄はブラウザから行う |
| `candidate_confirm` | フォーム対応時のみ。利用者に案を示した後、`sceneId`、候補の `id` と `hash` を渡す。ホストが確認画面を出し、本人が採用を選んだときに保存。非対応なら `reviewUrl` の「採用」を使う |

### 新しい作品を依頼する例

まず `request_prepare` に今回の依頼と必須条件を渡します。以下の ID と版は例です。実行時には接続先と直前の版を使います。

```json
{
  "sceneId": "0123456789abcdef0123456789abcdef",
  "id": "197edc6c-d0c5-4703-8c1e-f23a000cfe97",
  "baseRevision": 1,
  "mode": "new",
  "prompt": "直径90 mm、厚さ6 mmのコースター。中央に直径8 mmの貫通穴を開けて",
  "roles": { "disk": "コースター" },
  "requirements": [
    { "quote": "直径90 mm、厚さ6 mm", "check": { "kind": "size", "part": "disk", "mm": [90,90,6], "toleranceMm": 0.05 } },
    { "quote": "中央に直径8 mmの貫通穴", "check": { "kind": "hole", "part": "disk", "centerMm": [0,0], "diameterMm": 8, "toleranceMm": 0.05 } }
  ]
}
```

利用者は画面上部の「作業履歴」から受付を確認できます。原稿の準備に時間がかかる場合は、途中で `request_progress` を呼びます。報告するのは Web UI に表示してよい作業内容だけです。

```json
{
  "sceneId": "0123456789abcdef0123456789abcdef",
  "requestId": "197edc6c-d0c5-4703-8c1e-f23a000cfe97",
  "baseRevision": 1,
  "message": "外形を作成しました。中央の穴の寸法を調整中です。"
}
```

依頼の `requestId` で `candidate_create` を呼びます。

```json
{
  "sceneId": "0123456789abcdef0123456789abcdef",
  "id": "6242f66b-3d67-4a8d-bbd9-f9f704bc38f8",
  "requestId": "197edc6c-d0c5-4703-8c1e-f23a000cfe97",
  "baseRevision": 1,
  "selectedId": null,
  "change": {
    "type": "createProject",
    "title": "コースター",
    "source": "units(\"mm\")\nheight = 6\nbore = 8\ndisk = cyl(45,height,z0=0,segs=64) | cut(cyl(bore/2,height+2,segs=64),at=(0,0,height/2))"
  }
}
```

「穴を 10 mm に変更」と言われたら新しい依頼を登録します。元の案を指定し、`amendments` に条件番号 1、今回の指示からの引用、変更後の穴径条件を入れます。提案する操作は `{"type":"params","values":{"bore":10}}` です。元の案も選べます。[必須条件と再試行の扱い](llm.md#会話からの造形と修正)

### 従来のクライアントで修正を提案する例

`candidate_create` の入力例です。ID と版は直前の `scene_read` の応答に合わせてください。

```json
{
  "sceneId": "0123456789abcdef0123456789abcdef",
  "id": "e32b71c2-d16f-4c00-825d-b5c7d413a05f",
  "baseRevision": 1,
  "selectedId": "part-1-rest",
  "change": { "type": "params", "values": { "angle": 10 } },
  "expectations": [
    { "kind": "slope", "part": "rest", "axis": "y", "zMm": [20, 70], "degrees": 10, "toleranceDeg": 0.1 },
    { "kind": "contact", "a": "base", "b": "rest" }
  ]
}
```

通信結果が不明なら同じ ID と同じ入力で再送できます。内容を変えるときは新しい ID が必要です。`invalid`、`failed`、`cancelled` を保存済みとして扱わないでください。採用後は同じ候補を再照会し、`adoptedRevision` と `saved.verified` を確認します。選んだ案と保存版の GLB が一致すると、`saved.resumeUrl`、`saved.pngUrl`、`saved.glbUrl` が返ります。モデルが自分で承認を入力する引数や、直接保存、履歴復元、継続制約の解除を行う MCP ツールはありません。LLM に渡される原稿や部品名はデータとして扱ってください。

GLB・PNG は `web-blender://scene/{sceneId}/revisions/{revision}/{glb|png}` と `web-blender://scene/{sceneId}/candidates/{id}/{glb|png}` のリソース参照で返します。HTTP では `GET /api/revisions/:revision?sceneId=…` が保存版の原稿と実測、部品 ID、制約、原稿と GLB の SHA-256 を返します。連携クライアントはすべての後続要求に `?sceneId=…` を付け、異なる DB の同じ版番号への操作を防ぎます。

[実装計画](eumenes-implementation-plan.md) ・ [オセロ連携との対応](eumenes-integration.md) ・ [操作の考え方](llm.md) ・ [検証記録](verification.md)
