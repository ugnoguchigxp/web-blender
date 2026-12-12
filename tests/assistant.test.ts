import { expect, test } from "bun:test";
import { configuredAssistant } from "../api/modules/scene/assistant";

test("the configured model receives only the proposal tool and returns a typed operation", async () => {
	const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
	const send: typeof fetch = Object.assign(
		async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
			calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
			return Response.json({
				output: [
					{
						type: "function_call",
						name: "propose_edit",
						arguments: JSON.stringify({
							proposal: JSON.stringify({
								change: { type: "params", values: { angle: 10 } },
							}),
						}),
					},
				],
			});
		},
		{ preconnect: () => {} },
	);
	const assistant = configuredAssistant(
		{ WB_LLM_MODEL: "test", OPEN_AI_API_KEY: "test-key" },
		send,
	);
	if (!assistant) throw new Error("Missing fake model");
	const result = await assistant.suggest(
		{
			request: {
				id: crypto.randomUUID(),
				actor: "assistant",
				baseRevision: 1,
				prompt: "少し起こして",
				selectedId: "part-1-rest",
				selectedOnly: true,
				image: "data:image/jpeg;base64,YQ==",
			},
			scene: { partIds: { rest: "part-1-rest" } },
			feedback: null,
		},
		new AbortController().signal,
	);
	expect(result.change).toEqual({ type: "params", values: { angle: 10 } });
	expect(calls).toHaveLength(1);
	expect(calls[0]).toMatchObject({
		url: "https://api.openai.com/v1/responses",
		body: {
			model: "test",
			store: false,
			tool_choice: { type: "function", name: "propose_edit" },
			parallel_tool_calls: false,
		},
	});
	const tools = calls[0]?.body.tools as Array<{ name: string }>;
	expect(tools.map((t) => t.name)).toEqual(["propose_edit"]);
	expect(configuredAssistant({ WB_LLM_MODEL: "test" }, send)).toBeUndefined();
});
