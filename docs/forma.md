# Forma を CLI で使う

## 何を任せるか

Forma は独立した Rust 製の形状エンジンです。Blender のヘッドレス実行で行う作業のうち、形状の作成・加工・計測・プレビュー・書き出しを小さなスクリプトで行えます。Blender の Python API や編集履歴をそのまま扱う互換環境ではありません。[上流の説明](https://github.com/wrong-nebula/sculta) と [Blender の機能範囲](https://docs.blender.org/manual/en/3.6/getting_started/about/introduction.html) を参照してください。

旧版の `forma-3d@0.4.5` との比較を行い、 npm の改名案内を受けて `sculta-3d@0.4.6` を固定し、`bun run forma` で起動します。表示名は `sculta`、言語の現名称は Sculta-Pipe です。従来の `.forma` ファイルを作例に使います。互換性を確認した範囲は [検証記録](verification.md) にあります。

## 最初の部品

```sh
bun run forma version
bun run forma spec
bun run forma spec --topic scene
bun run forma eval --strict --scene --json --critique - <<'PIPE'
units("mm")
t = 6
base = box(90, 70, t, z0=0) | bevel(vertical, 5, segs=4)
pin = cyl(4, 20, z0=t) | color(0.15, 0.63, 0.51)
section(pin, 12)
clearance(base, pin)
PIPE
```

`parts.base.size` は [90,70,6]、`parts.pin.bbox_min` の Z は 6 です。`lint.contacts` で `FlushContact` を確認します。`section` と `clearance` の値は `text` 内の `query:` 行に出ます。

- 座標は右手系で Z が上、寸法は X・Y・Z の順です。エンジン単体の既定単位は m です。共有編集では mm を使い、定義にも `units("mm")` を残します。正面はスタンドの作例では −Y 側にあります。
- `box(幅,奥行,高さ)` は中心基準、`cyl(半径,高さ)` の第 1 引数は半径です。`at=(x,y,z)` は位置、`z0=` は底面の高さを指定します。
- `name = 形状 | 加工 | 配置` と書きます。`_tool` のように先頭に `_` を付けた中間形状はシーンに残りません。部品名は編集後も同じ名前にします。
- `rot` の値は度です。パイプ後の `rot` は原点基準です。特定の下端まわりなら、その下端を原点に移動し、回してから戻します。直立した板の上を +Y へ倒すには X 軸に負の角度を与えます。
- 単発 CLI は毎回新しいシーンから始まります。継続作業ではソース全体または `wb` の版を使います。

## 手元の作例

| ファイル | 学べる操作 | 見る値 |
| --- | --- | --- |
| [穴あきプレート](../examples/plate.forma) | `cut` に 4 座標を一括指定。工具を板厚より長くする | 高さ 3 mm の断面は外周 1 と穴 4 で `loops=5` |
| [トレー](../examples/tray.forma) | `bevel(vertical, …)` の後に `shell(3, open_top=true)` | 高さ 12 mm の断面は内外で `loops=2` |
| [スタンド](../examples/stand.forma) | ローカル形状、開口、下端まわりの回転、分離した 3 部品、材質 | [検査条件](../examples/stand.json) と照合。台座と 2 部品の接触、傾き |

![スタンドの正面・右面・上面・斜めの四面図](stand.png)

| 目的 | 使うもの |
| --- | --- |
| 形を作る | `box`、`cyl`、`sphere`、`cone`、`torus`、`extrude2d`、`revolve`、`loft` |
| 足す、引く、重複部分を取る | `add`、`cut`、`intersect`。独立した部品は別名のままにする |
| 面や稜線を加工する | `inset`、`extrude`、`bevel`、`shell`。`top`、`vertical`、`top_rim` などの選択子を使う |
| 並べる | `move`、`rot`、`scale`、`align`、`on`、`mirror`、`array`、`radial` |
| 外観を決める | `mat`、`color`、`smooth`。`color` の RGB は 0〜1 |
| 仕様を絞って読む | `bun run forma spec --topic` に `deform`、`curves`、`uv`、`remesh`、`scene` の一つを続ける |

## ファイルに出す

```sh
mkdir -p out
bun run forma lint --json examples/stand.forma
bun run forma eval --strict --critique --scene --json --out out/stand.glb --render out/stand.png --size 768 --draw out/stand.svg examples/stand.forma
bun run forma render --scene --view right --out out/right.png examples/stand.forma
bun run forma eval --strict --scene --out out/plate.3mf examples/plate.forma
```

`--scene` を省くと出力は最後に変更した部品だけになります。上流 CLI の同名出力ファイルは上書きされます。保存した版をそのまま取り出す場合は `wb export` を使います。

| 形式 | 用途と注意点 |
| --- | --- |
| GLB | 部品名、階層、材質を含む表示・受け渡し。Y-up、m。Forma の [x,y,z] mm は [x,z,−y] / 1000 に変換される |
| PNG / SVG | PNG は CPU で描く四面図または単一視点。SVG は寸法入り三面図 |
| BLEND | 上流 CLI の `--scene --out out/stand.blend` はローカルの Blender を呼び出す機能。`BLENDER_BIN` または `PATH` 上の `blender` が必要。この形式は未検証 |
| STL / OBJ | 単位情報は持たず、数値はモデル単位。受け手の単位を確認する |
| 3MF | 単位と複数部品を扱える。製造前の寸法や強度の保証は別途必要 |
| STEP | 0.4.6 は対応する面で解析曲面を扱い、形状によって平面近似に戻る。0.4.5 では平面ファセット前提 |
| .blend | 上流 CLI がローカル Blender を呼び出し、GLB を読み込んで保存する。元のパラメータや加工履歴は `.forma` に残す。共有 API では使わない |

`--strict` は形状の整合性を検査し、`--critique` は接触や指摘を追加します。成功終了でも設計上の浮き、干渉、逆向きは残り得ます。`wb check` は共有編集と同じ検査に加え、任意の `--expect` を評価します。上流 CLI の終了値は 0 が成功、1 が評価・入出力エラー、2 が引数不正、3 が厳格な形状検査失敗です。`wb` の終了値とは異なります。

参照した [CLI リファレンス](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/cli.md) と [言語・形式リファレンス](https://github.com/wrong-nebula/sculta/blob/main/docs/reference/language-and-formats.md) は上流の更新を含みます。導入版の仕様は `bun run forma spec` と `node_modules/sculta-3d/docs/reference/` で確認できます。
