// Run locally with the shared server stopped. Do not accept remote paths via HTTP.
import { localEnv } from "../api/app/env";
import { createDbRuntime, schema } from "../api/db";
import { studio } from "../api/modules/scene/service";

const [sceneId, id, revision, model, preview, label] = process.argv.slice(2);
if (
	!sceneId ||
	!id ||
	!revision ||
	!model ||
	!preview ||
	!label?.trim() ||
	label.length > 100
)
	throw Error(
		"bun cli/import-animated.ts SCENE_ID PROJECT_ID BASE MODEL.glb VIEWS.png LABEL",
	);
const db = createDbRuntime(localEnv());
try {
	await db.checkReady();
	if (
		db.client.read.select().from(schema.identity).get()?.sceneId !== sceneId ||
		!db.client.read
			.select({ r: schema.revisions.revision })
			.from(schema.revisions)
			.limit(1)
			.get()
	)
		throw Error("シーンを確認してください");
	const app = await studio(db.client, "");
	const result = await app.saveAnimation(
		Number(revision),
		Number(id),
		Buffer.from(await Bun.file(model).arrayBuffer()),
		Buffer.from(await Bun.file(preview).arrayBuffer()),
		label,
	);
	console.log(
		JSON.stringify({
			sceneId,
			project: result.project,
			revision: result.revision,
			parts: Object.keys(result.report.parts).length,
		}),
	);
} finally {
	await db.close();
}
