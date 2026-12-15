import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcp } from "../mcp/server";
import { localAddress } from "../shared/origin";

test("MCP validates tool outputs, pins scope, reads bytes, forwards cancel and enforces deadlines", async () => {
	const pin = "a".repeat(32),
		id = crypto.randomUUID(),
		selectedId = "part-1-rest";
	const requests: Request[] = [];
	const server = createMcp(async (url, init) => {
		const req = new Request(url, init);
		requests.push(req);
		const path = new URL(url).pathname;
		expect(new URL(url).origin).toBe(localAddress().origin);
		if (path === "/api/scene")
			return Response.json({ sceneId: pin, revision: 1, selected: "rest" });
		expect(new URL(url).searchParams.get("sceneId")).toBe(pin);
		if (path.endsWith("/glb")) return new Response("mesh");
		if (path.endsWith("/1"))
			return Response.json({
				sceneId: pin,
				revision: 1,
				partIds: { rest: selectedId },
				report: { parts: {}, checks: [], contacts: [] },
				source: "s",
				sourceHash: "1".repeat(64),
				glbHash: "2".repeat(64),
				params: {},
				constraints: [],
			});
		if (path.endsWith("/2")) return Response.json({});
		if (path.endsWith("/3"))
			return new Promise((_, reject) =>
				init.signal?.addEventListener("abort", () =>
					reject(new Error("timeout")),
				),
			);
		return Response.json({
			id,
			status: path.endsWith("cancel") ? "cancelled" : "running",
			baseRevision: 1,
			selectedId,
			hash: null,
			report: null,
			differences: [],
			outsideScope: [],
			error: null,
			adoptedRevision: null,
		});
	}, 80);
	const client = new Client({ name: "test", version: "1" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	await server.connect(a);
	await client.connect(b);
	try {
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name).sort()).toEqual([
			"candidate_cancel",
			"candidate_create",
			"candidate_read",
			"print_cancel",
			"print_check",
			"print_read",
			"project_list",
			"request_prepare",
			"request_progress",
			"scene_read",
		]);
		expect(tools.every((t) => t.outputSchema)).toBe(true);
		const head = await client.callTool({ name: "scene_read", arguments: {} });
		expect(head.structuredContent).toMatchObject({ sceneId: pin });
		const uri = `web-blender://scene/${pin}/revisions/1/glb`;
		expect(head.content).toContainEqual(expect.objectContaining({ uri }));
		expect((await client.readResource({ uri })).contents[0]).toMatchObject({
			blob: Buffer.from("mesh").toString("base64"),
		});
		const key = { sceneId: pin, id };
		const create = {
			...key,
			baseRevision: 1,
			selectedId,
			change: { type: "params", values: { angle: 10 } },
		};
		expect(
			(await client.callTool({ name: "candidate_create", arguments: create }))
				.isError,
		).toBeFalsy();
		expect((await requests.at(-1)?.json())?.scope).toEqual([selectedId]);
		const before = requests.length;
		for (const change of [
			{ type: "undo" },
			{ type: "restore", revision: 1 },
			{ type: "constraints", checks: [] },
		]) {
			expect(
				(
					await client.callTool({
						name: "candidate_create",
						arguments: { ...create, change },
					})
				).isError,
			).toBe(true);
		}
		expect(requests).toHaveLength(before);
		expect(
			(
				await client.callTool({
					name: "scene_read",
					arguments: { sceneId: "b".repeat(32) },
				})
			).isError,
		).toBe(true);
		expect(
			(await client.callTool({ name: "candidate_read", arguments: key }))
				.structuredContent,
		).toMatchObject({
			candidate: { status: "running" },
			reviewUrl: `${localAddress().origin}/?sceneId=${pin}&candidate=${id}`,
		});
		expect(
			(await client.callTool({ name: "candidate_cancel", arguments: key }))
				.structuredContent,
		).toMatchObject({ candidate: { status: "cancelled" } });
		expect(requests.at(-1)?.method).toBe("POST");
		for (const revision of [2, 3])
			expect(
				(await client.callTool({ name: "scene_read", arguments: { revision } }))
					.isError,
			).toBe(true);
	} finally {
		await client.close();
		await server.close();
	}
});
