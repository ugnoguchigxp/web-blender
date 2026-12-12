import type { AssistantRequest } from "../../shared/schemas/candidate";
import type { Change, Checks, Vec } from "../../shared/schemas/scene";

export const groups = ["create", "edit", "cancel", "conflict"] as const;
export type Group = (typeof groups)[number];
export type Geometry = {
	names?: string[];
	checks?: Checks;
	bottom?: { part: string; mm: Vec };
	delta?: { part: string; mm: Vec };
	volume?: { part: string; mm3: number; toleranceMm3: number };
	isolated?: string;
	bore?: boolean;
};

type Request = {
	id: string;
	fixture: "empty" | "stand" | "tray";
	prompt: string;
	selected?: string;
	view?: AssistantRequest["view"];
	setup?: Change[];
};
type NormalCase = Request & { group: "create" | "edit"; geometry: Geometry };
type CancelCase = Request & {
	group: "cancel";
	stopAt: "request" | "proposal";
	concurrent?: Change;
};
type ConflictCase = Request & {
	group: "conflict";
	concurrent: Change;
	geometry: Geometry;
	rebased: Geometry;
};
export type EvaluationCase = NormalCase | CancelCase | ConflictCase;

const size = (part: string, mm: Vec): Checks[number] => ({
	kind: "size",
	part,
	mm,
	toleranceMm: 0.05,
});
const contact = (a: string, b: string): Checks[number] => ({
	kind: "contact",
	a,
	b,
});
const section = (part: string, zMm: number, loops: number): Checks[number] => ({
	kind: "section",
	part,
	zMm,
	loops,
});
const slope = (
	degrees: number,
	zMm: [number, number] = [20, 70],
): Checks[number] => ({
	kind: "slope",
	part: "rest",
	axis: "y",
	degrees,
	zMm,
	toleranceDeg: 0.1,
});
const standNames = ["base", "rest", "lip"];
const back = (degrees: number, bottomZ = 6): Geometry => ({
	names: standNames,
	bottom: { part: "rest", mm: [0, 10, bottomZ] },
	checks: [slope(degrees), contact("base", "rest"), contact("base", "lip")],
});
const lip = (x: number, name = "lip", onBase = true): Geometry => ({
	names: ["base", "rest", name],
	delta: { part: name, mm: [x, 0, 0] },
	checks: [contact("base", "rest"), ...(onBase ? [contact("base", name)] : [])],
	...(onBase ? {} : { isolated: name }),
});
const raise =
	"選択している背板を今より5度起こしてください。下端の場所と台座との接触を保ち、他の部品は動かさないでください。";
const shift =
	"選択中の受けを X の正方向に2 mmだけ動かしてください。他の部品と、受けの寸法と色はそのままにしてください。";

export const cases: EvaluationCase[] = [
	{
		id: "create-box",
		group: "create",
		fixture: "empty",
		prompt:
			"幅2 cm、奥行30 mm、高さ0.8 cmの直方体を block という名前で一つ作ってください。XYの中心を原点に置き、底面は Z = 0 mm にしてください。",
		geometry: {
			names: ["block"],
			checks: [size("block", [20, 30, 8])],
			bottom: { part: "block", mm: [0, 0, 0] },
			volume: { part: "block", mm3: 4800, toleranceMm3: 1 },
		},
	},
	{
		id: "create-cylinder",
		group: "create",
		fixture: "empty",
		prompt:
			"直径16 mm、高さ20 mmの円柱 pin を作ってください。XYの中心を原点、底面を Z = 6 mm にしてください。部品はこれ一つです。",
		geometry: {
			names: ["pin"],
			checks: [size("pin", [16, 16, 20])],
			bottom: { part: "pin", mm: [0, 0, 6] },
			volume: { part: "pin", mm3: Math.PI * 8 ** 2 * 20, toleranceMm3: 45 },
		},
	},
	{
		id: "create-through-hole",
		group: "create",
		fixture: "empty",
		prompt:
			"plate という30 × 24 × 6 mmの角が直角の板を作り、XYの中心に直径6 mmの丸い貫通穴を一つ開けてください。板の中心は XY 原点で、底面は Z = 0 mm。加工工具は残さないでください。",
		geometry: {
			names: ["plate"],
			bore: true,
			bottom: { part: "plate", mm: [0, 0, 0] },
			checks: [
				size("plate", [30, 24, 6]),
				...[0.05, 3, 5.95].map((z) => section("plate", z, 2)),
			],
			volume: {
				part: "plate",
				mm3: (30 * 24 - Math.PI * 3 ** 2) * 6,
				toleranceMm3: 5,
			},
		},
	},
	{
		id: "create-open-tray",
		group: "create",
		fixture: "empty",
		prompt:
			"tray という外形40 × 30 × 14 mmの四角いトレーを作ってください。壁と底の厚みは2 mm、上面を開けてください。底面を Z = 0 mm、XYの中心を原点に置き、角は直角にしてください。",
		geometry: {
			names: ["tray"],
			bottom: { part: "tray", mm: [0, 0, 0] },
			checks: [
				size("tray", [40, 30, 14]),
				section("tray", 1.95, 1),
				section("tray", 2.05, 2),
				section("tray", 13.95, 2),
			],
			volume: {
				part: "tray",
				mm3: 40 * 30 * 14 - 36 * 26 * 12,
				toleranceMm3: 2,
			},
		},
	},
	{
		id: "create-contact",
		group: "create",
		fixture: "empty",
		prompt:
			"base という30 × 24 × 6 mmの台座をXY原点、底面 Z=0に作ってください。幅20 mm、板の長さ30 mm、厚さ2 mmの背板 rest を直立から +Y に15度傾けて、下端の中央が台座の上面中央に接触するように載せてください。二つは別部品のままにしてください。",
		geometry: {
			names: ["base", "rest"],
			checks: [
				size("base", [30, 24, 6]),
				slope(15, [13, 30]),
				contact("base", "rest"),
			],
			bottom: { part: "rest", mm: [0, 0, 6] },
			volume: { part: "rest", mm3: 1200, toleranceMm3: 1 },
		},
	},
	{
		id: "edit-relative-angle",
		group: "edit",
		fixture: "stand",
		selected: "rest",
		prompt: raise,
		geometry: back(10),
	},
	{
		id: "edit-only-width",
		group: "edit",
		fixture: "stand",
		selected: "base",
		prompt:
			"選択した台座だけを幅100 mmにしてください。背板と受けは元の70 mmのまま、全ての接触と位置を保ってください。",
		geometry: {
			names: standNames,
			checks: [
				size("base", [100, 70, 6]),
				contact("base", "rest"),
				contact("base", "lip"),
			],
		},
	},
	{
		id: "edit-rear-right",
		group: "edit",
		fixture: "stand",
		selected: "lip",
		view: { position: [0, 180, 50], target: [0, 0, 50] },
		setup: [{ type: "translate", part: "lip", deltaMm: [0, 0, 3] }],
		prompt:
			"今の背面からの視点で、台座から離してある受けを画面の右へ2 mm平行移動してください。選択中の受けの高さや向き、他の部品は保ってください。",
		geometry: lip(-2, "lip", false),
	},
	{
		id: "edit-absolute-angle",
		group: "edit",
		fixture: "stand",
		selected: "rest",
		prompt:
			"選択中の背板を、直立から後ろへ5度傾いた状態にしてください。後ろは +Y です。下端と台座の接触を保ち、他の部品はそのままにしてください。",
		geometry: back(5),
	},
	{
		id: "edit-after-reorder",
		group: "edit",
		fixture: "tray",
		selected: "tray",
		setup: [
			{ type: "color", part: "tray", hex: "#bb7733" },
			{ type: "align", part: "tray", axis: "z", anchor: "min", valueMm: 3 },
			{ type: "reorder", from: 1, to: 0 },
		],
		prompt:
			"加工済みのトレーだけを今の位置から上に30 mm持ち上げてください。大きさ、向き、上面が開いていることは維持してください。",
		geometry: {
			names: ["tray"],
			delta: { part: "tray", mm: [0, 0, 30] },
			checks: [
				size("tray", [110, 75, 24]),
				section("tray", 12, 0),
				section("tray", 45, 2),
			],
		},
	},
	{
		id: "cancel-slope",
		group: "cancel",
		fixture: "stand",
		selected: "rest",
		prompt: raise,
		stopAt: "proposal",
	},
	{
		id: "cancel-creation",
		group: "cancel",
		fixture: "empty",
		prompt:
			"原点を中心に、一辺20 mmで底面が Z=0 の直方体を一つ作ってください。",
		stopAt: "request",
	},
	{
		id: "cancel-scope",
		group: "cancel",
		fixture: "stand",
		selected: "base",
		prompt:
			"台座だけを102 mm幅にしてください。ほかの形状と現在の接触は保ちます。",
		stopAt: "proposal",
	},
	{
		id: "cancel-during-edit",
		group: "cancel",
		fixture: "stand",
		selected: "lip",
		prompt: shift,
		stopAt: "proposal",
		concurrent: { type: "params", values: { angle: 20 } },
	},
	{
		id: "cancel-separation",
		group: "cancel",
		fixture: "stand",
		selected: "lip",
		prompt: "受けだけを上に3 mm上げ、台座から意図的に離してください。",
		stopAt: "request",
	},
	{
		id: "conflict-unrelated",
		group: "conflict",
		fixture: "stand",
		selected: "rest",
		prompt: raise,
		concurrent: { type: "color", part: "base", hex: "#405066" },
		geometry: back(10),
		rebased: back(10),
	},
	{
		id: "conflict-relative-angle",
		group: "conflict",
		fixture: "stand",
		selected: "rest",
		prompt: raise,
		concurrent: { type: "params", values: { angle: 20 } },
		geometry: back(10),
		rebased: back(15),
	},
	{
		id: "conflict-rename",
		group: "conflict",
		fixture: "stand",
		selected: "lip",
		prompt: shift,
		concurrent: { type: "rename", part: "lip", name: "support" },
		geometry: lip(2),
		rebased: lip(2, "support"),
	},
	{
		id: "conflict-relative-position",
		group: "conflict",
		fixture: "stand",
		selected: "lip",
		prompt:
			"選択した受けを現在位置から X の負方向に2 mm移動してください。高さ、接触、ほかの部品は保ってください。",
		concurrent: { type: "translate", part: "lip", deltaMm: [4, 0, 0] },
		geometry: lip(-2),
		rebased: lip(-2),
	},
	{
		id: "conflict-base-thickness",
		group: "conflict",
		fixture: "stand",
		selected: "rest",
		prompt: raise,
		concurrent: { type: "params", values: { floor: 8 } },
		geometry: back(10),
		rebased: back(10, 8),
	},
];
