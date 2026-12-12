// Bind the document once. An SSE reconnect must never retarget an open edit.
const query = new URLSearchParams(location.search);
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
	return pin === null ? path : `${path}?sceneId=${encodeURIComponent(pin)}`;
}
