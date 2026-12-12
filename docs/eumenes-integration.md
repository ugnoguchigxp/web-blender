# Eumenes と Web Blender の共同モデリングの設計案

Eumenes の会話の横で、Web Blender と同じシーンを操作できるようにします。同じ端末に両方のバックエンドがある構成から始めます。Eumenes のアーティファクトとツールチェーンを使い、MCP からも同じ操作契約を呼べるようにします。

## Eumenes のオセロから再利用する箇所

| 確認した経路 | オセロの実装 | 3D への適用 |
| --- | --- | --- |
| 会話から画面を開く | `apps/othello/othello.bundle.json` が `artifact:othello.board@2`、読み取り元、盤面の操作を登録。`apps/othello/web/view.tsx` は共通の `useAction` で表示版付きの操作を送る | 同じ登録機構で 3D の作業画面を開き、部品選択・比較・採用を登録する |
| 画面から会話に状態を渡す | `apps/othello/web/toolchain-adapter.ts` が `contentRevision` を報告し、`apps/othello/domain/service/conversation.ts` が送信時の画面と保存版が揃う場合に盤面を会話に渡す | 表示が完了したシーンの版と選択中の部品 ID を渡す。方向に関する依頼には送信時のカメラも使う |
| 会話から盤面を操作する | `apps/othello/application/othello-adapter.ts` の `othello_board`・`othello_play` が、開いている画面の権限を読み取り・着手直前に再確認する。着手と画面の操作は同じ保存を使う | エージェントに読み取りと候補作成を渡し、画面操作と同じ版・形状検査を使う |
| 結果と更新を届ける | 画面からの着手は保存後にその会話へ通知。会話による着手では `apps/web.ts` の query root を通して盤面を読み直す。対戦モードは `othello-opponent.ts` のジョブで推論し、画面を閉じた後や古い版の手を処理対象から外す | 候補が比較可能になった時、採用時、競合時に画面を更新する。会話への通知は結果を伝える単位にまとめる |

現在の Eumenes には `parametric3d_studio`、`artifact:parametric3d.workspace@2`、部品を選べる `Parametric3dViewer`、保存済みモデルを会話から開く `parametric3d.model` がある。画面に結び付く専門担当、選択中の部品の引き渡し、保存結果の参照に使える。参照先は Eumenes の `docs/parametric3d.md`、`api/application/media/parametric3d-adapter.ts`、`web/src/domains/parametric3d/toolchain-adapter.tsx`。

オセロの domain、アプリケーション、画面の開閉を含む結合試験を、ローカルのチェックアウトで実行し 29 件が通った。実行対象は `apps/othello/domain/test/othello.test.ts`、`apps/othello/application/othello.test.ts`、`apps/othello/application/othello-conversation-scope.test.ts`。

## 編集と保存の責務

Web Blender に接続する作品は、Web Blender の Hono API と SQLite を正本にする。原稿、部品 ID、制約、候補、採用版、GLB は同じ編集処理で管理する。Eumenes の会話はユーザーの意図を解釈して型付きの候補作成を呼び、アーティファクトは作品への参照、表示した版、選択とカメラ、操作の受付結果を扱う。既存の `parametric3d` のビューアと会話接続を、Web Blender に接続する画面の土台にする。Eumenes の Forma と Web Blender の Sculta は採用版が異なるため、作品の形状・検査・出力を正本側のエンジンに揃える。[互換性を確認した範囲](verification.md#エンジンを選んだ根拠)

```mermaid
flowchart LR
    C[会話エージェント] -->|状態を読む・変更を提案| A[Eumenes の登録アダプター]
    U[人が操作する 3D 画面] -->|選択・寸法入力・採用| A
    A --> H[Web Blender の Hono API]
    M[外部エージェントの MCP ツール] --> H
    W[Web Blender のブラウザと CLI] --> H
    H --> S[(SQLite のシーン・候補・版)]
    H -->|版と候補の更新| U
```

1. Eumenes で「スタンドを開いて」と頼む。右側に 3D が開き、利用者が背板をクリックする。「これを 5 度起こして」と送った時点の版・部品 ID・視点で依頼を確定する。既存の画面報告の `contentRevision` と `focus` を使い、カメラ座標は送信時の状態として追加する。表示版を照合できない場合は、画面を更新してから対象を確認する。
2. Eumenes のエージェントが `GET /api/scene` と実測を読み、`POST /api/candidates` に編集操作と検査条件を送る。形状の計算、範囲外の変更検出、採用できるかの判定は Web Blender が行う。
3. アーティファクトで変更前と候補を重ね、実測角度、下端の座標、接触と変更した部品を確認する。採用は画面の操作に登録し、候補 ID と比較した時点のハッシュを持って `POST /api/candidates/:id/adopt` を呼ぶ。別の編集で版が進んだ場合は最新版を表示し、ユーザーが再評価を選べるようにする。
4. Eumenes の画面で人が寸法や位置を更新すると、Web Blender に版が増える。双方の画面は保存版と候補の更新を読み直し、次の会話はその版を参照する。カメラ操作は画面で処理し、発話の送信時に視点を記録する。

Eumenes の `sourceInTransaction` と `invokeInTransaction` は同期の SQLite 操作なので、Web Blender への HTTP 呼び出しは writer の外で行う。読み取りは `instant.run` のような既存の非同期経路、長い評価や確定操作は版・候補・操作 ID を保持する既存のジョブ契約を使う。Web Blender の結果を照合してから Eumenes の操作結果に反映する。通信結果が不明なら同じ候補 ID で照会し、保存済みの結果を回収する。同じ候補ハッシュの再採用が 1 版に収まる規則は既存の [候補採用処理](../api/modules/scene/candidates.ts) を使う。

## アーティファクトで表示するもの

作業中の画面は、3D ビューア、部品選択、数値による位置・寸法の編集、候補の重ね表示、実測、採用・破棄を持つ。3D の読み込みが完了した版を画面から報告し、更新通知には [既存の SSE](../api/routes/scene.ts) を使う。Eumenes の Web からは認証済みの同一オリジン経路で GLB と画像を取得する。[現行の Web Blender](../api/app/hono.ts) は同一オリジンとフレーム埋め込みの制限を持つため、Eumenes の登録ビューアが形状を描画する方式にする。

採用済みの作品は、シーン ID・版番号・GLB のハッシュを固定した成果物として、会話から `a<n>` で開けるよう登録する。その版の GLB、四面図、原稿、実測を参照できる。ロード時に最新の編集を表示する入口は「作業を再開」に置く。表示した版の成果物は、後で別の版を採用してから開いても同じ GLB を返す。

## MCP を使う範囲

MCP として公開すれば、外部エージェントでも同じ引数と結果を使える。Eumenes にも Kakudo 用の **stdio MCP クライアント**があり、`listTools` の照合、期限・取消、`structuredContent` の型検証を再利用できる。Eumenes の組み込み表示は既存の artifact 登録を使う。まず Hono API への型付き接続を通し、その契約を stdio MCP に公開する順を推奨する。MCP でのリモート接続を扱う段階では Streamable HTTP とホストの認可を設計する。[MCP のトランスポート仕様](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

| 操作 | 入出力 |
| --- | --- |
| シーンを読む | 対象の参照、保存版、部品 ID、単位、実測、継続制約。必要なら確認用画像へのリンク |
| 候補を出す | `baseRevision`、対象部品 ID、型付き編集、検査条件。操作 ID に対応した候補 ID と処理状態を返す |
| 候補を確認する | 候補 ID から差分、検査結果、元版、候補ハッシュ、GLB と四面図の参照を読む |
| 生成中の候補を取り消す | 対象候補に対する取消の確定状態を返す |

採用は、画面の認証済みユーザー操作に割り当てる。MCP のモデル向けツールは候補の生成と検査までを担う。GLB や画像はバイナリへの参照を返し、モデルには検査値と差分を渡す。[MCP のツールとリソース参照](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

対応する他の会話ホストで表示する場合は、同じ候補比較ビューを `ui://` リソースとして MCP Apps から提供できる。ホストごとの UI 対応と WebGL の動作を確認して導入する。[MCP Apps の仕様概要](https://modelcontextprotocol.io/extensions/apps/overview)

## 実装順と受入条件

変更ファイルと段階ごとの合格条件は、[共同モデリングの実装計画](eumenes-implementation-plan.md) に記載する。

1. 同じ端末の一時 SQLite で、Eumenes の 3D 画面から Web Blender のシーンを開く。会話が選択した部品と表示版を受け取り、候補を画面に表示できることを確認する。
2. 採用・破棄・手動編集と版の再読込をつなぐ。「背板を 5 度起こす → 実測と接触を確認して採用 → 人が受けを 2 mm 動かす → 次の依頼がその版を使う」を Eumenes と Web Blender の両画面で検証する。
3. 競合、取消、接続断、二重採用、画面を閉じた後の遅延応答を試す。採用済み成果物を後の会話から開いて、当時の版の GLB とハッシュが一致することを照合する。
4. 同じ操作を stdio MCP で提供し、既存 Eumenes adapter と外部 MCP クライアントから共に同じ作品を開いて編集候補を作る。双方のプレビュー・検査・版が一致することを確認する。
