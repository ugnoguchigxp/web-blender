import { strict as assert } from "node:assert";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

const port = process.env.WB_TEST_PORT;
if (!port || !/^\d+$/.test(port))
	throw Error("Set WB_TEST_PORT to a disposable stand studio");
const client = new Client({ name: "integration", version: "1.0" });
const transport = new StdioClientTransport({
	command: process.execPath,
	args: ["--no-env-file", "mcp/server.ts"],
	env: { WB_PORT: port },
});
try {
	await client.connect(transport);
	const { tools } = await client.listTools();
	assert.equal(tools.length, 7);
	assert.ok(tools.some((tool) => tool.name === "request_progress"));
	const call = async (name: string, input: Record<string, unknown>) => {
		const r = await client.callTool({ name, arguments: input });
		assert.ok(!r.isError, JSON.stringify(r.content).slice(0, 250));
		return r.structuredContent;
	};
	const read = async () =>
		z
			.object({
				sceneId: z.string(),
				revision: z.number(),
				glbHash: z.string(),
				partIds: z.object({ rest: z.string() }),
			})
			.parse(await call("scene_read", {}));
	const scene = await read();
	const uri = `web-blender://scene/${scene.sceneId}/revisions/${scene.revision}/glb`;
	const { blob } = z
		.object({ blob: z.string() })
		.parse((await client.readResource({ uri })).contents[0]);
	assert.equal(
		new Bun.CryptoHasher("sha256")
			.update(Buffer.from(blob, "base64"))
			.digest("hex"),
		scene.glbHash,
	);
	const key = { sceneId: scene.sceneId, id: crypto.randomUUID() };
	const input = {
		...key,
		selectedId: scene.partIds.rest,
		baseRevision: scene.revision,
		change: { type: "params", values: { angle: 10 } },
		expectations: [
			{
				kind: "slope",
				part: scene.partIds.rest,
				axis: "y",
				degrees: 10,
				toleranceDeg: 0.1,
				zMm: [20, 70],
			},
		],
	};
	await call("candidate_create", input);
	await call("candidate_create", input);
	const schema = z.object({
		candidate: z.object({
			status: z.string(),
			report: z
				.object({ checks: z.array(z.object({ passed: z.boolean() })) })
				.nullable(),
		}),
	});
	let result = schema.parse(await call("candidate_read", key));
	for (let n = 0; n < 60 && result.candidate.status === "running"; n++) {
		await Bun.sleep(100);
		result = schema.parse(await call("candidate_read", key));
	}
	assert.equal(result.candidate.status, "ready");
	assert.equal(result.candidate.report?.checks[0]?.passed, true);
	assert.deepEqual(await read(), scene);
	console.log(
		JSON.stringify({
			tools: tools.map((t) => t.name),
			revision: scene.revision,
			candidate: key.id,
			status: result.candidate.status,
		}),
	);
} finally {
	await client.close();
}

// Saving is opt-in and restricted to a new disposable studio.
if (process.argv.includes("--disposable")) {
	const { ElicitRequestSchema } = await import(
		"@modelcontextprotocol/sdk/types.js"
	);
	const connect = async () => {
		const host = new Client(
			{ name: "approval-fixture", version: "1" },
			{ capabilities: { elicitation: { form: {} } } },
		);
		let allowed: string | undefined;
		host.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
			assert.ok(allowed && params.message.includes(allowed.slice(0, 8)));
			return { action: "accept", content: { approve: true } };
		});
		await host.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: ["--no-env-file", "mcp/server.ts"],
				env: { WB_PORT: String(port) },
			}),
		);
		const call = async (name: string, args: Record<string, unknown> = {}) => {
			const response = await host.callTool({ name, arguments: args });
			assert.ok(
				!response.isError,
				JSON.stringify(response.content).slice(0, 350),
			);
			return response.structuredContent;
		};
		return {
			host,
			call,
			allow: (id: string) => {
				allowed = id;
			},
		};
	};
	const sceneSchema = z.object({
		sceneId: z.string(),
		revision: z.number(),
		projectId: z.number(),
		glbHash: z.string(),
		params: z.object({ angle: z.number() }),
	});
	const draft = z.object({
		candidate: z.object({
			id: z.string(),
			hash: z.string().nullable(),
			glbHash: z.string().optional(),
			status: z.string(),
			report: z
				.object({ checks: z.array(z.object({ passed: z.boolean() })) })
				.nullable(),
		}),
	});
	const uuid = () => crypto.randomUUID();
	let session = await connect();
	try {
		const base = sceneSchema.parse(await session.call("scene_read"));
		assert.equal(base.revision, 1);
		const sceneId = base.sceneId;
		const source = (await Bun.file("examples/stand.forma").text()).replace(
			"0.95, 0.55, 0.16",
			"0, 0, 1",
		);
		let parent: { id: string; hash: string } | undefined;
		let selected: string | undefined;
		for (const [index, degrees] of [15, 11, 13].entries()) {
			const requestId = uuid();
			await session.call("request_prepare", {
				sceneId,
				id: requestId,
				mode: index ? "edit" : "new",
				baseRevision: 1,
				parent,
				scope: index ? ["rest"] : undefined,
				prompt: ["卓上スタンドを作って", "少し起こして", "半分戻して"][index],
			});
			const update = await session.call("request_progress", {
				sceneId,
				requestId,
				baseRevision: 1,
				message: "スタンドの角度を調整中",
			});
			assert.equal(
				z.object({ recorded: z.boolean() }).parse(update).recorded,
				true,
			);
			const id = uuid();
			await session.call("candidate_create", {
				id,
				requestId,
				sceneId,
				baseRevision: 1,
				selectedId: null,
				change: index
					? { type: "params", values: { angle: degrees } }
					: { type: "createProject", title: "会話からのスタンド", source },
				expectations: [
					{
						kind: "slope",
						axis: "y",
						zMm: [20, 70],
						degrees,
						toleranceDeg: 0.1,
						part: "rest",
					},
					{ kind: "bottom", part: "rest", mm: [0, 10, 6], toleranceMm: 0.05 },
					{ kind: "contact", a: "base", b: "rest" },
				],
			});
			let c = draft.parse(
				await session.call("candidate_read", { sceneId, id }),
			).candidate;
			for (let i = 0; i < 120 && c.status === "running"; i++) {
				await Bun.sleep(50);
				c = draft.parse(
					await session.call("candidate_read", { sceneId, id }),
				).candidate;
			}
			assert.equal(c.status, "ready");
			assert.ok(
				c.hash &&
					c.glbHash &&
					c.report?.checks.length === 3 &&
					c.report.checks.every((check) => check.passed),
			);
			const image = await session.host.callTool({
				name: "candidate_read",
				arguments: { id, sceneId, image: true },
			});
			assert.ok(
				z
					.array(z.object({ type: z.string() }))
					.parse(image.content)
					.some((item) => item.type === "image"),
			);
			parent = { id, hash: c.hash };
			selected = c.glbHash;
			assert.deepEqual(
				sceneSchema.parse(await session.call("scene_read", { sceneId })),
				base,
			);
		}
		assert.ok(parent && selected);
		session.allow(parent.id);
		await session.call("candidate_confirm", { sceneId, ...parent });
		await session.host.close();
		session = await connect();
		const receipt = z.object({
			saved: z.object({
				verified: z.literal(true),
				revision: z.literal(2),
				glbHash: z.string(),
			}),
		});
		for (const name of ["candidate_read", "candidate_confirm"]) {
			const result = receipt.parse(
				await session.call(name, {
					sceneId,
					id: parent.id,
					...(name === "candidate_confirm" ? { hash: parent.hash } : {}),
				}),
			);
			assert.equal(result.saved.glbHash, selected);
		}
		const saved = sceneSchema.parse(
			await session.call("scene_read", { sceneId }),
		);
		assert.equal(saved.params.angle, 13);
		assert.equal(saved.revision, 2);
		const requestId = uuid(),
			id = uuid();
		await session.call("request_prepare", {
			id: requestId,
			sceneId,
			mode: "edit",
			prompt: "受けを黒く",
			baseRevision: 2,
			projectId: saved.projectId,
			scope: ["lip"],
		});
		await session.call("candidate_create", {
			id,
			requestId,
			sceneId,
			baseRevision: 2,
			selectedId: null,
			change: { type: "color", part: "lip", hex: "#000000" },
		});
		for (let i = 0; i < 120; i++) {
			const result = draft.parse(
				await session.call("candidate_read", { sceneId, id }),
			);
			if (result.candidate.status !== "running") {
				assert.equal(result.candidate.status, "ready");
				break;
			}
			await Bun.sleep(50);
		}
		assert.equal(
			draft.parse(await session.call("candidate_read", { sceneId, id }))
				.candidate.status,
			"ready",
		);
		assert.deepEqual(
			sceneSchema.parse(await session.call("scene_read", { sceneId })),
			saved,
		);
		console.log(
			"MCP stdio passed: 15 → 11 → 13, saved once, reconnected and edited",
			selected,
		);
	} finally {
		await session.host.close();
	}
}
