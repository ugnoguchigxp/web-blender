// A real MCP client with a disposable studio. The model never sees the oracle,
// database, editor credentials, fixture solutions or confirmation channel.
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createApp } from "../api/app/hono";
import { createDbRuntime } from "../api/db";
import { runSqliteMigrations } from "../api/db/migrate-sqlite";
import {
	type Assistant,
	configuredAssistant,
} from "../api/modules/scene/assistant";
import { evaluate } from "../api/modules/scene/engine";
import { studio } from "../api/modules/scene/service";
import { createMcp } from "../mcp/server";
import { localAddress } from "../shared/origin";
import type {
	AssistantRequest,
	Brief,
	Candidate,
} from "../shared/schemas/candidate";
import { candidateHash } from "../shared/schemas/candidate";
import type { Change, Checks, Scene } from "../shared/schemas/scene";

const uuid = () => crypto.randomUUID();
const stand = await Bun.file("examples/stand.forma").text();
type Trial = {
	id: string;
	group: string;
	prompts: string[];
	source?: string;
	saveBefore?: number;
	fixed?: Change[];
	verify: (series: Candidate[]) => Promise<void>;
};
const conversation: Trial = {
	id: "stand",
	group: "followup",
	prompts: [
		"机に置くスマホスタンドを作って。白で手前の受けだけ青く。角は丸くして。台座、後ろに少し傾いた平らな背板、受けの3部品にして、背板と受けは台座に接するように。",
		"もう少し画面を立てて。背板の下の位置はそのまま。",
		"ちょっと立てすぎ。今の半分だけ戻して。",
	],
	async verify(series) {
		const slopes: number[] = [];
		const initial = series[0]?.report?.parts;
		assert.ok(initial);
		assert.equal(Object.keys(initial).length, 3);
		const tallest = Object.entries(initial).sort(
			(a, b) => b[1].size[2] - a[1].size[2],
		)[0];
		assert.ok(tallest?.[1].bottomCenter);
		const back = tallest[0],
			bottom = tallest[1].bottomCenter;
		for (const [index, c] of series.entries()) {
			const part = c.report?.parts[back];
			assert.ok(part && c.source);
			const low = part.bbox_min[2];
			const checks: Checks = [
				{ kind: "bottom", part: back, mm: bottom, toleranceMm: 0.05 },
				{
					kind: "slope",
					part: back,
					zMm: [low + part.size[2] * 0.25, low + part.size[2] * 0.75],
					axis: "y",
					degrees: 0,
					toleranceDeg: 90,
				},
			];
			const actual = await evaluate(c.source, checks, {
				steps: c.context?.steps,
			});
			slopes.push(Number(actual.report.checks[1]?.actual));
			assert.ok(
				actual.report.contacts.filter(
					(contact) => contact.kind === "FlushContact",
				).length >= 2,
			);
			if (index)
				assert.deepEqual(
					c.differences.map((d) => d.name),
					[back],
				);
		}
		console.log({ slopes });
		const [a, b, c] = slopes;
		assert.ok(
			a !== undefined && b !== undefined && c !== undefined && a > b && b >= 0,
		);
		assert.ok(Math.abs(c - (a + b) / 2) < 0.1);
	},
};
// Expected dimensions stay on the client. Use the same five objects across
// groups so edits, reversals and reopening can be compared independently.
type Sample = {
	id: string;
	title: string;
	prompt: string;
	part: string;
	source: string;
	param: string;
	initial: number;
	axis: 0 | 1 | 2;
	edit: string;
	checks: Checks;
};
const samples: Sample[] = [
	{
		id: "coaster",
		title: "コースター",
		prompt: "直径90 mm、厚さ6 mmで中央に直径8 mmの貫通穴がある円形のコースター",
		part: "disk",
		param: "height",
		initial: 6,
		axis: 2,
		edit: "少し厚く",
		source:
			"height = 6\ndisk = cyl(45,height,z0=0,segs=64) | cut(cyl(4,height+2,segs=64),at=(0,0,height/2))",
		checks: [
			{ kind: "size", part: "disk", mm: [90, 90, 6], toleranceMm: 0.05 },
			{
				kind: "hole",
				part: "disk",
				centerMm: [0, 0],
				diameterMm: 8,
				toleranceMm: 0.05,
			},
		],
	},
	{
		id: "stationery",
		title: "文具入れ",
		prompt:
			"幅150、奥行55、高さ32 mm、壁と底が3 mmで上が開いた長方形の文具入れ",
		part: "bin",
		param: "width",
		initial: 150,
		axis: 0,
		edit: "少し横長に",
		source: "width = 150\nbin = box(width,55,32,z0=0) | shell(3,open_top=true)",
		checks: [
			{ kind: "size", part: "bin", mm: [150, 55, 32], toleranceMm: 0.05 },
			{ kind: "tray", part: "bin", wallMm: 3, bottomMm: 3, toleranceMm: 0.05 },
		],
	},
	{
		id: "pencil",
		title: "ペン立て",
		prompt: "外寸60×60×105 mmで壁と底が4 mmの上の開いた角形ペン立て",
		part: "holder",
		param: "height",
		initial: 105,
		axis: 2,
		edit: "少し背を高く",
		source:
			"height = 105\nholder = box(60,60,height,z0=0) | shell(4,open_top=true)",
		checks: [
			{ kind: "size", part: "holder", mm: [60, 60, 105], toleranceMm: 0.05 },
			{
				kind: "tray",
				part: "holder",
				wallMm: 4,
				bottomMm: 4,
				toleranceMm: 0.05,
			},
		],
	},
	{
		id: "shelf",
		title: "卓上棚",
		prompt:
			"幅260、奥行120、厚さ12 mmの天板と、左右の側板2枚でできた卓上棚。側板は各12×120×90 mm、天板の下面に接するように。",
		part: "top",
		param: "width",
		initial: 260,
		axis: 0,
		edit: "天板だけ少し幅広に",
		source:
			"width = 260\nleft = box(12,120,90,z0=0) | move(-124,0,0)\nright = box(12,120,90,z0=0) | move(124,0,0)\ntop = box(width,120,12,z0=90)",
		checks: [
			{ kind: "size", part: "top", mm: [260, 120, 12], toleranceMm: 0.05 },
			...["left", "right"].flatMap((side) => [
				{
					kind: "size" as const,
					part: side,
					mm: [12, 120, 90] as [number, number, number],
					toleranceMm: 0.05,
				},
				{ kind: "contact" as const, a: "top", b: side },
			]),
		],
	},
	{
		id: "bench",
		title: "ベンチ",
		prompt:
			"横600、奥行250、厚さ30 mmの座板と、脚板2枚のベンチ。脚板は各30×200×300 mm。座板に接するように。",
		part: "seat",
		param: "depth",
		initial: 250,
		axis: 1,
		edit: "座板だけ少し奥行きを増やすように",
		source:
			"depth = 250\nleft = box(30,200,300,z0=0) | move(-240,0,0)\nright = box(30,200,300,z0=0) | move(240,0,0)\nseat = box(600,depth,30,z0=300)",
		checks: [
			{ kind: "size", part: "seat", mm: [600, 250, 30], toleranceMm: 0.05 },
			...["left", "right"].flatMap((side) => [
				{
					kind: "size" as const,
					part: side,
					mm: [30, 200, 300] as [number, number, number],
					toleranceMm: 0.05,
				},
				{ kind: "contact" as const, a: "seat", b: side },
			]),
		],
	},
];
function sampleTrial(
	sample: Sample,
	group: "create" | "adjust" | "followup" | "resume",
): Trial {
	const { id, title, prompt, part, param, initial, axis, edit, checks } =
		sample;
	const source = `units("mm")\n${sample.source}\n`;
	const delta = initial / 10;
	const create = group === "create";
	const adjustment = `${edit}してください。ほかの寸法と部品はそのまま。`;
	const increase = `今より${delta} mm分、${edit}してください。他はそのまま。`;
	const prompts = create
		? [
				prompt +
					"を作って。全体はXYの原点を中心に、底をZ=0に置いて。部品名は" +
					[
						...new Set(
							checks.flatMap((c) => (c.kind === "size" ? [c.part] : [])),
						),
					].join("、") +
					"。",
			]
		: group === "adjust"
			? [adjustment]
			: group === "resume"
				? [
						increase,
						"保存した作品を開き直しました。前回変えた寸法だけをさらに1 mm増やしてください。",
					]
				: [
						increase,
						`同じ場所をさらに${delta} mm増やして。`,
						"今の変更の半分だけ戻して。",
					];
	return {
		id: `${group}-${id}`,
		group,
		prompts,
		source: create ? undefined : source,
		saveBefore: group === "resume" ? 1 : undefined,
		fixed: prompts.map((_, index) =>
			create
				? { type: "createProject" as const, title, source }
				: {
						type: "params" as const,
						values: {
							[param]:
								initial +
								(group === "resume" && index
									? delta + 1
									: delta * (index === 0 ? 1 : index === 1 ? 2 : 1.5)),
						},
					},
		),
		async verify(series) {
			assert.equal(series.length, prompts.length);
			for (const [index, item] of series.entries()) {
				const expected = structuredClone(checks);
				const size = expected[0];
				assert.ok(size);
				assert.equal(size.kind, "size");
				if (!create) {
					const value = item.report?.parts[part]?.size[axis];
					assert.ok(value !== undefined);
					if (group === "adjust") {
						assert.ok(
							value > initial && value <= initial * 1.3,
							"outside small increase",
						);
						size.mm[axis] = value;
					} else
						size.mm[axis] =
							initial +
							(group === "resume" && index
								? delta + 1
								: delta * (index === 0 ? 1 : index === 1 ? 2 : 1.5));
					assert.deepEqual(
						item.differences.map((d) => d.name),
						[part],
					);
					assert.ok(!item.differences[0]?.fields.includes("material"));
				}
				assert.ok(item.source);
				const checked = await evaluate(item.source, expected, {
					steps: item.context?.steps,
				});
				assert.deepEqual(
					Object.keys(checked.report.parts).sort(),
					expected.flatMap((c) => (c.kind === "size" ? [c.part] : [])).sort(),
				);
				assert.equal(
					new Bun.CryptoHasher("sha256").update(checked.glb).digest("hex"),
					item.glbHash,
				);
			}
		},
	};
}
const cases = [
	conversation,
	...samples.flatMap((sample, i) => [
		sampleTrial(sample, "create"),
		sampleTrial(sample, "adjust"),
		sampleTrial(sample, "resume"),
		...(i < 4 ? [sampleTrial(sample, "followup")] : []),
	]),
];

async function run(spec: Trial, live: boolean) {
	const dir = await mkdtemp(join(tmpdir(), "wb-model-eval-"));
	const env = { databaseUrl: join(dir, "db.sqlite") };
	await runSqliteMigrations(env);
	const db = createDbRuntime(env);
	const studioInstance = await studio(db.client, spec.source ?? stand);
	const app = createApp(studioInstance, localAddress().origin);
	const server = createMcp(async (url, init) =>
		app.request(new Request(url, init)),
	);
	const client = new Client(
		{ name: "synthetic-eval", version: "1" },
		{ capabilities: { elicitation: { form: {} } } },
	);
	client.setRequestHandler(ElicitRequestSchema, async () => ({
		action: "accept",
		content: { approve: true },
	}));
	const [a, b] = InMemoryTransport.createLinkedPair();
	const started = performance.now();
	let firstMs = 0;
	let calls = 0,
		repairs = 0;
	const liveModel = live
		? configuredAssistant(process.env, fetch, () => {
				calls++;
				console.log("model call", calls);
			})
		: undefined;
	try {
		if (live && !liveModel) throw Error("Configure WB_LLM_MODEL and API key");
		await server.connect(a);
		await client.connect(b);
		const pin = studioInstance.sceneId;
		const call = async (name: string, input: Record<string, unknown> = {}) => {
			const r = await client.callTool({
				name,
				arguments: { sceneId: pin, ...input },
			});
			assert.ok(!r.isError, JSON.stringify(r.content).slice(0, 300));
			return r.structuredContent as {
				candidate: Candidate;
				brief: Brief;
				saved?: { verified: boolean; glbHash: string };
			} & Scene;
		};
		let current = await call("scene_read");
		const series: Candidate[] = [];
		let parent: Candidate | undefined;
		const save = async (item: Candidate) => {
			const saved = await call("candidate_confirm", {
				id: item.id,
				hash: item.hash,
			});
			assert.ok(saved.saved?.verified);
			assert.equal(saved.saved.glbHash, item.glbHash);
			current = await call("scene_read");
			assert.equal(current.revision, item.baseRevision + 1);
			parent = undefined;
		};
		for (const [index, prompt] of spec.prompts.entries()) {
			if (index === spec.saveBefore) {
				assert.ok(parent);
				await save(parent);
			}
			const fresh = !spec.source && !parent && index === 0;
			const request: AssistantRequest = {
				actor: "assistant",
				id: uuid(),
				newProject: fresh,
				prompt,
				selectedId: null,
				selectedOnly: false,
				baseRevision: current.revision,
				parent: parent
					? { id: parent.id, hash: candidateHash.parse(parent.hash) }
					: undefined,
			};
			const scene = fresh
				? {}
				: parent
					? {
							source: parent.source,
							...parent.context,
							previous: parent.previous,
							priorBrief: parent.brief,
							report: parent.report,
						}
					: { ...current, priorBrief: current.brief };
			const signal = AbortSignal.timeout(360000);
			const assistant = liveModel ?? fixture(spec, index);
			const plan = await assistant.plan?.({ scene, request }, signal);
			if (plan?.question) throw Error(plan.question);
			const { brief } = await call("request_prepare", {
				id: request.id,
				prompt,
				baseRevision: current.revision,
				mode: fresh ? "new" : "edit",
				parent: request.parent,
				...plan,
			});
			let feedback: unknown, image: string | undefined;
			for (let attempt = 1; attempt <= 3; attempt++) {
				if (attempt > 1) repairs++;
				const suggestion = await assistant.suggest(
					{ scene: { ...scene, brief }, request, feedback, image },
					signal,
				);
				const id = uuid();
				await call("candidate_create", {
					id,
					requestId: request.id,
					selectedId: null,
					baseRevision: current.revision,
					...suggestion,
				});
				let item: Candidate;
				do {
					await Bun.sleep(50);
					signal.throwIfAborted();
					item = (await call("candidate_read", { id, source: true })).candidate;
				} while (item.status === "running");
				assert.equal(studioInstance.read().revision, current.revision);
				if (item.hash) {
					const resource = await client.readResource({
						uri: `web-blender://scene/${pin}/candidates/${id}/png`,
					});
					const png = resource.contents[0];
					assert.ok(png && "blob" in png);
					image = `data:image/png;base64,${png.blob}`;
					if (process.env.WB_EVAL_OUTPUT)
						await Bun.write(
							join(
								process.env.WB_EVAL_OUTPUT,
								`${spec.id}-${index}-${attempt}.png`,
							),
							Buffer.from(String(png.blob), "base64"),
						);
				}
				const review =
					item.status === "ready"
						? await assistant.review?.(
								{
									scene: {
										brief,
										report: item.report,
										differences: item.differences,
									},
									image,
									request,
								},
								signal,
							)
						: undefined;
				if (live)
					console.log(
						spec.id,
						index,
						attempt,
						item.status,
						item.error,
						review?.summary ?? "",
						item.context?.params ?? {},
					);
				if (item.status === "ready" && review?.passed !== false) {
					if (!firstMs) firstMs = Math.round(performance.now() - started);
					series.push(item);
					parent = item;
					break;
				}
				feedback = {
					change: suggestion.change,
					failed: item.report?.checks.filter((c) => !c.passed),
					outsideScope: item.outsideScope,
					review,
					error: item.error,
				};
				if (attempt === 3) throw Error(JSON.stringify(feedback).slice(0, 800));
			}
		}
		await spec.verify(series);
		assert.ok(parent);
		await save(parent);
		return {
			passed: true,
			calls,
			repairs,
			firstMs,
			ms: Math.round(performance.now() - started),
		};
	} finally {
		await client.close();
		await server.close();
		await studioInstance.candidates.close();
		await db.close();
		await rm(dir, { recursive: true, force: true });
	}
}

function fixture(spec: Trial, index: number): Assistant {
	return {
		model: "fixed",
		async suggest() {
			return {
				change:
					spec.fixed?.[index] ??
					(index
						? { type: "params", values: { angle: index === 1 ? 11 : 13 } }
						: {
								type: "createProject",
								title: "スタンド",
								source: stand
									.replace("0.21, 0.31, 0.43", "1, 1, 1")
									.replace("0.14, 0.65, 0.61", "1, 1, 1")
									.replace("0.95, 0.55, 0.16", "0, 0, 1"),
							}),
				expectations: [],
			};
		},
	};
}

const { values } = parseArgs({
	options: {
		live: { type: "boolean" },
		fixed: { type: "boolean" },
		case: { type: "string" },
		repeats: { type: "string" },
	},
});
if (!!values.live === !!values.fixed) throw Error("Select --fixed or --live");
const selected = cases.filter((c) => !values.case || values.case === c.id);
const repeats = Number(values.repeats ?? 1);
assert.ok(selected.length && [1, 2, 3].includes(repeats));
const results: Array<{ group: string; passed: boolean; firstTry: boolean }> =
	[];
for (let round = 1; round <= repeats; round++)
	for (const spec of selected) {
		try {
			const r = await run(spec, !!values.live);
			results.push({
				group: spec.group,
				passed: true,
				firstTry: r.repairs === 0,
			});
			console.log(spec.id, round, JSON.stringify(r));
		} catch (error) {
			results.push({ group: spec.group, passed: false, firstTry: false });
			console.error(spec.id, round, error);
			process.exitCode = 1;
		}
	}

for (const group of [...new Set(results.map((r) => r.group)), "total"]) {
	const subset = results.filter((r) => group === "total" || r.group === group);
	console.log(group, {
		trials: subset.length,
		firstTry: subset.filter((r) => r.firstTry).length,
		passed: subset.filter((r) => r.passed).length,
	});
}
