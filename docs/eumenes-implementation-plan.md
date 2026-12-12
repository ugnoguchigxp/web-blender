# Eumenes 共同モデリングの実装計画

2026 年 12 月 13 日。[オセロを基にした連携設計](eumenes-integration.md) を前提にする。

## 到達点

Eumenes の会話から Web Blender のシーンを開き、画面で選んだ部品の修正を既存の会話入力から頼める。候補を同じ画面で比較・採用した後は、Eumenes の数値編集と Web Blender のブラウザ・CLI から同じシーンを編集できる。採用した版は会話から開き直せる。外部エージェントは MCP 経由で、同じシーンを読み、同じ検査を通る候補を作れる。

初版は同一端末の Web Blender 1 インスタンス・1 シーンを対象とする。形状・制約・履歴・出力の正本は Web Blender の SQLite に置く。Eumenes は会話と画面の対応、型付き操作の受付、候補と保存版への参照を管理する。

## 実装順

| 段階 | 実装 | 次へ進む条件 |
| --- | --- | --- |
| 1. 版を指定できる API | Web Blender のシーン ID、保存版の読み取り、外部候補の選択 ID を追加。既存の候補 API と SSE を連携の入口にする | 再起動後も同じ版の原稿・実測・GLB を取得できる。別 DB、旧版、別部品を使った書き込みを結合試験で検出できる |
| 2. Eumenes で開いて提案 | Eumenes に登録済みの 3D 画面と `screenBound` の専門担当を追加。表示版・選択・カメラを発話時に固定し、既存のジョブ契約から候補を作成する | 「この背板を 5 度起こして」で背板だけの候補が表示される。下端・台座との接触・実測 10° を確認できる |
| 3. 採用・手動編集・成果物 | 画面で候補を採用・破棄し、位置・寸法・回転を数値で編集できるようにする。採用版を Eumenes の成果物に登録し、SSE で両画面を更新する | 採用 → 受けを 2 mm 移動 → 次の会話で移動後の版を読む、が通る。会話から開いた GLB が採用時の GLB と一致する |
| 4. MCP 公開 | Web Blender の stdio MCP エントリを追加し、読み取り・候補作成・取得・取消を公開する。Eumenes と同じ API・検査契約を使う | Eumenes と外部 MCP クライアントで、同じシーン ID、版、検査結果を読める。双方から作った候補を同じ 3D 画面で確認できる |

### 1. Web Blender の API 契約

- `api/db/schema.ts` と追加 migration で、DB に永続の `sceneId` を付ける。既存の `scene_revisions` を読み取れる形で移行し、`GET /api/scene` と SSE に識別子を載せる。連携経路の書き込みでは、対象の `sceneId` と元版を Web Blender 側で照合する。
- `api/routes/scene.ts` と `api/modules/scene/service.ts` に `GET /api/revisions/:revision` を追加する。指定版の原稿・実測・部品 ID・制約・原稿ハッシュ・GLB ハッシュを返し、既存の版指定 GLB・PNG を参照できるようにする。
- `shared/schemas/candidate.ts` の既存提案に、発話時点の `selectedId` を指定できるようにする。元版の部品 ID として検証し、`scope` は変更が許された部品に固定する。旧クライアントの省略時は現行の選択解決を使う。
- 提案と再取得は `/api/candidates`、採用は `/api/candidates/:id/adopt` を使う。連携側で割り当てた同じ候補 ID の再送は、保存された同一入力で再送する。採用時の版・候補ハッシュ照合と二重採用の防止は `api/modules/scene/candidates.ts` に置く。

### 2. Eumenes の登録と会話の往復

- `../eumenes/apps/web-blender/` に版付き bundle、`DomainAdapter`、Web adapter、登録ビューを置く。`apps/server.ts`、`apps/schemas.ts`、`apps/views.ts`、`apps/web.ts` の登録口に接続する。既存の `Parametric3dViewer` から GLB 描画・カメラ・部品選択の公開インターフェースを共用し、Web Blender の版と候補を入力できるようにする。
- オセロの画面報告を踏襲し、GLB の表示後に `contentRevision` と部品 ID を報告する。発話送信時に、会話・画面のセッション・`sceneId`・表示版・部品 ID・カメラ座標を対応付ける。表示版を現行版と照合できたら、実測・選択の事実を専門担当に渡す。相違があれば再読込し、対象を確定してから候補を作る。
- 専門担当の道具は状態の取得、候補作成、候補の検査、取消を扱う。Eumenes のモデルが利用者の依頼を解釈し、Web Blender の型付き提案を直接送る。`POST /api/assistant` は Web Blender 内の会話欄から依頼するときに使う。
- `invokeInTransaction` は操作 ID・対象・元版・入力を固定してジョブを受け付ける。`afterCommit` でキューを起こし、HTTP は writer の外で実行する。専門担当の `afterCommit` は操作 ID を受け取らない経路があるため、ジョブの検索と重複検査は保存済みの受付情報を使う。
- Eumenes バックエンドが Web Blender の SSE を購読し、版と候補の変更でアーティファクトの読み取りを更新する。GLB と四面図は Eumenes の認証済み API 経由で取得する。ジョブ受付中と候補の検査完了を画面・会話で区別し、有効な画面セッションに結果を届ける。

### 3. 画面の操作と採用版の固定

- 採用・破棄と数値編集は、画面へ登録したユーザー操作で受け付ける。採用の入力には比較した候補 ID とハッシュを使う。手動編集は「適用」を押した操作 ID を候補 ID に使い、検査を通った候補をそのユーザー操作の中で採用する。通信断で受付結果が不明でも、同じ候補 ID を照会して実際の保存結果を確定できる。
- 旧版の候補は版の差を画面に表示する。再評価を選んだ場合は、Eumenes が元の依頼と最新の実測から操作を組み立て直し、新しい候補 ID を割り当てる。相対的な依頼のために以前に算出した絶対値は、その時点の版と一緒に扱う。
- 採用後は Eumenes の `ResourceAdapter` と成果物リンクを登録する。参照先は `sceneId`・保存版・GLB ハッシュで固定する。`a<n>` から当時の 3D、四面図、原稿、実測を開けるようにし、「作業を再開」は現行版を開く。
- 取消は Web Blender が確定した状態で表示する。画面が閉じたらそのセッションで進行中の提案を取り消し、遅れた結果を閉じた画面に表示する処理を打ち切る。採用が先に確定していた場合は、保存した版の結果を受付記録から読み直す。

### 4. MCP とアーティファクトの参照

- `mcp/` に stdio の入口を追加し、`scene_read`、`candidate_create`、`candidate_read`、`candidate_cancel` の入力・出力スキーマを公開する。実行部は Hono API を呼び、モデルに実測・差分・状態と承認用画面への参照を返す。GLB と画像は版付きのリソース参照で扱う。[MCP のツール仕様](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- 連携クライアントの確認は、Eumenes の Kakudo 実装にならい、`listTools`、結果スキーマ、期限、取消を試験する。Eumenes の会話内編集画面は登録済みアーティファクトで提供する。MCP Apps 対応ホストには、同じ読み取り・候補比較を `ui://` から表示する構成を取れる。[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)

## 通し試験の合格条件

| 場面 | 合格条件 |
| --- | --- |
| 会話と選択・視点 | スタンドを会話から開き、背板を選んで 5° 起こす。候補の実測は 10° ±0.1°、下端は開始地点、台座との接触は `FlushContact`。台座・受けの形状と材質に差分がない。背面から見た「右」は送信時のカメラで解決できる |
| 採用と次の編集 | 採用で保存版が 1 つ増え、Eumenes と Web Blender が同じ版を描画する。画面で受けを +X に 2 mm 動かした後、その版と実測を次の依頼が使う |
| 競合・取消・切断 | 比較中に CLI で版を進めると、旧候補の採用が拒否される。確定した取消、閉じた画面の遅延応答、同じ操作の連続送信で意図しない保存版が増えない。再接続後に現行版と操作結果を読み直せる |
| 成果物の再現 | 別の版を編集した後に、会話の成果物を開く。ダウンロードした GLB の SHA-256 と実測が採用当時と一致する |
| 描画速度 | 穴あき板・トレー・スタンドを同じ端末で各 30 回更新し、確定から対象版の最初の描画までを測る。既存の p95 1 秒以内の基準を使い、推論時間も記録する |

## 検証の順序

1. Web Blender で `bun run verify`。既存 DB の移行、過去版 API、候補の再送・取消・採用、別シーンへの拒否を一時 SQLite で確認する。
2. Eumenes の `bun run toolchain:bundle -- check apps/web-blender/web-blender.bundle.json` と対象 domain の `bun run verify -- --domain web-blender` を実行する。登録と呼び出しに関わる `capabilities`、`tool-runtime`、`dialogue` の回帰を確認する。二重 seed と既存オセロの固定試験も通す。
3. 固定モデルと一時 DB で HTTP・ジョブの結合試験を実施してから、対象のブラウザ試験を実行する。Eumenes と Web Blender を同時に開き、版・候補・実測・GLB の一致を観測する。
4. Eumenes の設定済みモデルで自然言語の通し試験を行う。固定試験と実モデルの結果を記録し、最後に両リポジトリの差分を確認する。
