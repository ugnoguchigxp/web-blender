# 会話をしながら同じ 3D モデルを編集する

Web Blender のブラウザ、CLI、Eumenes、MCP クライアントで、同一端末の 1 つのシーンを共有できます。保存先は Web Blender の `.web-blender/studio.sqlite` です。Eumenes は選択と視点を会話に結び付け、採用した版へのリンクを残します。両画面のカメラと選択は各自で操作できます。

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

| ツール | 使うタイミング |
| --- | --- |
| `scene_read` | 最初は `{}` で `sceneId`、`revision`、`selectedId`、`partIds`、原稿と実測を取得。過去版は `sceneId` と `revision` を指定 |
| `candidate_create` | 新しい UUID の `id`、`sceneId`、`baseRevision`、`selectedId`、`change`、`expectations` を渡す。選択中はその部品だけが変更範囲。全体を意図した依頼は選択を解除し `null` を明示 |
| `candidate_read` | `sceneId` と `id` で再取得。`running` の間は間を置く。`ready` なら差分、検査、範囲外の変更を確認し、`reviewUrl` を利用者に示す |
| `candidate_cancel` | `sceneId` と `id` で評価中の候補を取り消す。応答の実際の状態を確認する |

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

通信結果が不明なら同じ ID と同じ入力で再送できます。内容を変えるときは新しい ID が必要です。`invalid`、`failed`、`cancelled` を保存済みとして扱わないでください。MCP からは採用・直接保存・履歴復元・制約変更を行えません。LLM に渡される原稿や部品名はデータとして扱ってください。

GLB・PNG は `web-blender://scene/{sceneId}/revisions/{revision}/{glb|png}` と `web-blender://scene/{sceneId}/candidates/{id}/{glb|png}` のリソース参照で返します。HTTP では `GET /api/revisions/:revision?sceneId=…` が保存版の原稿と実測、部品 ID、制約、原稿と GLB の SHA-256 を返します。連携クライアントはすべての後続要求に `?sceneId=…` を付け、異なる DB の同じ版番号への操作を防ぎます。

[実装計画](eumenes-implementation-plan.md) ・ [オセロ連携との対応](eumenes-integration.md) ・ [操作の考え方](llm.md) ・ [検証記録](verification.md)
