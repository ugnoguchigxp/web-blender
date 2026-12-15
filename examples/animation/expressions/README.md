# Midnight r7 の表情付き GLB

Forma Studio の「アニメーション」から [Midnight-r7-Expressions.glb](../Midnight-r7-Expressions.glb) を開く。表情と身振りを含む 30 本のクリップを再生できる。テクスチャーと操作の対応表は GLB に含まれる。[操作方法](../../../docs/animation-mode.md#midnight-の表情と腕の動き)も参照。

「基本動作」→「挨拶」で右手を振り、「感情」→「感心」で腕を組んでうなずく。「発話を試す」で口の開閉を確認できる。

![「ネイビーの三つ揃い」の挨拶を再生した画面。右側で動作を選択し、下のタイムラインで再生位置を調整できる](../../../docs/midnight.png)

[元の Forma 原稿](../../midnight.forma) では 141 部品の形状を編集できる。画像やボーンは GLB 側に保存している。[基本のリグ](../Midnight-r7.glb) では、胸・首・頭の 3 本のボーンとまぶたの動きを 1 秒で確認できる。

## 手元での再生成

プロジェクト直下から実行する。Midnight r7 のスカルプトとリグに合わせて顔の変形・肩・肘・手首の位置を決めているため、元の GLB の SHA-256 を照合する。隣の Eumenes チェックアウトは変換時にだけ読み取る。

```sh
bun examples/animation/expressions/bake.ts \
  examples/animation/Midnight-r7.glb ../eumenes out/tailor/Expressions --presets-only
```

公開版では `--presets-only` を指定し、外部の Live2D モデルやモーションファイルを読み込まずに生成する。手元で Eumenes の設定にあるモーション曲線も使う場合は、このオプションを外す。`out/tailor/Expressions/` に GLB と外付けの `.controls.json` を出力する。

通常の再生には、見本をビルドに含める操作は不要。自分の保存版と動きを結び付ける場合は[ローカルの動きの見本](../../../docs/animation-mode.md#ローカルの動きの見本)を参照。

## 収録内容

- [performance.ts](performance.ts) が Eumenes の `face.ts` と `idle.ts`、感情と動作の対応を読み取る。ベジェ曲線は時間軸の制御点を含めて評価する。まばたきは同じ時刻に戻ったときに同じ姿勢になるよう固定した乱数列を使う。
- [geometry.ts](geometry.ts) が 13 個の顔パーツにシェイプキーを追加する。口角は `ParamMouthForm`、開閉は `ParamMouthOpenY`。開閉時は上唇・下唇・口の内側・顎が連動する。頬と口内の色の変化には頂点カラーのアニメーションに対応したビューアが必要。
- [arms.ts](arms.ts) が左右の肩・上腕・前腕・手首に袖、カフス、手を割り当てる。肩・腕・手の曲線をもとに 3D 用の角度を決め、待機、発話、挨拶などの身振りを補う。
- [hand.ts](hand.ts) が手首から指先までを一続きの面として作り、爪を指先の丸みに沿わせる。[handMesh.ts](handMesh.ts) が左右の手に展開し、部品の境界で頂点の位置・法線・ボーンの影響をそろえる。手の形を差し替えるのはアニメーション用 GLB だけ。
- [gestures.ts](gestures.ts) が腰と腕の動きを決め、[fingers.ts](fingers.ts) が片手につき 15 本のボーンで指と爪を動かす。「心配」は手のひらを額に向け、「興味」は右の親指を立ててほかの指を握る。「喜び」は親指と中指を合わせてから素早く弾く。
- [bake.ts](bake.ts) が腰の周りの変形を上着になじませ、30 fps で表情と身振りを評価する。腕の回転は各コマで補間誤差が 0.02 度以内のキーだけ省く。43 本のボーン、33 項目の操作、感情 16 種と基本動作 13 種、元の `Scene` を収録する。

Blender では glTF 2.0 として読み込む。最初の `motion_neutral` は 15 秒で 1 周する。30 fps で繰り返すときは 0〜449 フレームを使う。450 フレーム目は先頭と同じ姿勢。ほかの動きは `motion_greeting`（挨拶）、`motion_speaking`（発話）、`emotion_joy`（喜び）など。音声ファイルを使った口パクは Web Blender での確認用で、GLB の発話クリップには無音の開閉例を収録している。
