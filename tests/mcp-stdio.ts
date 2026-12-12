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
	assert.equal(tools.length, 4);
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
