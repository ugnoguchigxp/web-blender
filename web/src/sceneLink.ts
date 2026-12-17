// Bind the document once. An SSE reconnect must never retarget an open edit.
const query = new URLSearchParams(location.search);
export const initialAnimation = query.get("mode") === "animation";
let pin = query.get("sceneId");
const candidate = query.get("candidate");
export const initialCandidate =
	pin &&
	candidate &&
	/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(candidate)
		? candidate
		: undefined;
export function bindScene(id: string) {
	pin ??= id;
	return pin === id;
}
export function pinned(path: string) {
	return pin === null
		? path
		: `${path}${path.includes("?") ? "&" : "?"}sceneId=${encodeURIComponent(pin)}`;
}

function pinnedNumber(key: string) {
	const value = Number(query.get(key));
	return pin && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
export const initialProject = pinnedNumber("project");
export const initialRevision = initialProject
	? pinnedNumber("revision")
	: undefined;
