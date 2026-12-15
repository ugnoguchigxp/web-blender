import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	Change,
	PartDifference,
	Scene,
	Signal,
} from "../../shared/schemas/scene";

import { bindScene, pinned } from "./sceneLink";

export async function api<T>(
	path: string,
	body?: unknown,
	signal?: AbortSignal,
): Promise<T> {
	const r = await fetch(pinned(`/api/${path}`), {
		signal: signal ?? AbortSignal.timeout(45000),
		...(body === undefined
			? {}
			: {
					method: "POST",
					body: JSON.stringify(body),
					headers: { "Content-Type": "application/json" },
				}),
	});
	const result = await r.json();
	if (!r.ok) {
		const detail = result.detail as
			| { outsideScope?: PartDifference[] }
			| undefined;
		const outside = detail?.outsideScope?.map((part) => part.name).join("、");
		throw new Error(
			outside
				? `${result.error}（${outside}）`
				: (result.error ?? "通信エラー"),
		);
	}
	return result;
}
function message(e: unknown) {
	return e instanceof Error ? e.message : "通信に失敗しました";
}
export function useScene() {
	const [snapshot, setSnapshot] = useState<Scene | null>(null);
	const [signal, setSignal] = useState<Signal | null>(null);
	const [saving, setSaving] = useState(false);
	// A default selection restored by the server is not the user's choice of AI scope.
	const [focusedPart, setFocusedPart] = useState<string | null>(null);
	const [error, setError] = useState("");
	const [readError, setReadError] = useState("");
	const [reload, setReload] = useState(0);
	const submitting = useRef(false);
	const accept = useCallback((next: Scene) => {
		if (!bindScene(next.sceneId)) {
			setReadError(
				"接続先のシーンが変わりました。作業を確認して再読み込みしてください。",
			);
			return;
		}
		setSnapshot((prev) =>
			prev && prev.revision > next.revision ? prev : next,
		);
		setReadError("");
	}, []);
	const refresh = useCallback(() => setReload((n) => n + 1), []);

	useEffect(() => {
		let events: EventSource;
		let retry: number | undefined;
		function connect() {
			events = new EventSource("/api/events");
			events.onmessage = (e) => {
				const next = JSON.parse(e.data) as Signal;
				if (!bindScene(next.sceneId)) {
					setSignal(null);
					setReadError(
						"接続先のシーンが変わりました。作業を確認して再読み込みしてください。",
					);
					return;
				}
				setSignal(next);
				// Keep the last known selection if the stream disconnects.
				setSnapshot((prev) =>
					prev &&
					prev.revision === next.revision &&
					prev.selected !== next.selected
						? { ...prev, selected: next.selected }
						: prev,
				);
				if (next.error) setError(next.error);
				else if (next.busy) setError("");
			};
			events.onerror = () => {
				events.close();
				setSignal(null);
				retry = window.setTimeout(connect, 2000);
			};
		}
		connect();
		return () => {
			window.clearTimeout(retry);
			events.close();
		};
	}, []);

	// The stream owns transient selection and busy state. Only a new revision
	// needs the full document. A failed read retries even if no one edits again.
	const revision = snapshot?.revision ?? 0;
	const target = signal?.revision ?? 0;
	const libraryVersion = signal?.libraryVersion;
	const previousLibrary = useRef<number | undefined>(undefined);
	useEffect(() => {
		if (
			libraryVersion !== undefined &&
			previousLibrary.current !== undefined &&
			previousLibrary.current !== libraryVersion
		)
			refresh();
		previousLibrary.current = libraryVersion;
	}, [libraryVersion, refresh]);
	const behind = target > revision;
	const refreshed = useRef(0);
	useEffect(() => {
		if (target && !behind && refreshed.current === reload) {
			setReadError("");
			return;
		}
		if (target && saving) return;
		const controller = new AbortController();
		let timer: number | undefined;
		async function fetchScene() {
			try {
				const next = await api<Scene>(
					"scene",
					undefined,
					AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
				);
				if (controller.signal.aborted) return;
				accept(next);
				refreshed.current = reload;
				if (target && next.revision >= target) return;
			} catch (e) {
				if (controller.signal.aborted) return;
				setReadError(message(e));
			}
			timer = window.setTimeout(fetchScene, 2000);
		}
		if (!target && !reload) timer = window.setTimeout(fetchScene, 500);
		else void fetchScene();
		return () => {
			controller.abort();
			window.clearTimeout(timer);
		};
	}, [accept, behind, target, reload, saving]);

	const select = useCallback(
		async (part: string | null, baseRevision: number) => {
			try {
				const state = await api<Signal>("select", { part, baseRevision });
				setFocusedPart(state.selectedId ?? null);
				setSnapshot((prev) =>
					prev?.revision === state.revision
						? { ...prev, selected: state.selected }
						: prev,
				);
			} catch (e) {
				setError(message(e));
				refresh();
			}
		},
		[refresh],
	);
	const edit = useCallback(
		async (change: Change, baseRevision: number) => {
			if (submitting.current) return false;
			submitting.current = true;
			setSaving(true);
			setError("");
			try {
				const updated = await api<Scene>("edit", {
					change,
					baseRevision,
					actor: "web",
					scope:
						change.type === "texture"
							? change.bindings.map((b) => b.part)
							: change.type === "boolean"
								? [change.part, change.tool]
								: "part" in change
									? [change.part]
									: undefined,
				});
				accept(updated);
				if ("part" in change || change.type === "add")
					setFocusedPart(
						updated.selected
							? (updated.partIds[updated.selected] ?? null)
							: null,
					);
				return true;
			} catch (e) {
				setError(message(e));
				refresh();
				return false;
			} finally {
				submitting.current = false;
				setSaving(false);
			}
		},
		[accept, refresh],
	);

	const selected =
		signal && signal.revision === revision
			? signal.selected
			: (snapshot?.selected ?? null);
	const scene = useMemo(
		() =>
			snapshot && snapshot.selected !== selected
				? { ...snapshot, selected }
				: snapshot,
		[snapshot, selected],
	);
	return {
		scene,
		focused: !!selected && focusedPart === scene?.partIds[selected],
		live: !!signal && !behind && !readError,
		busy: saving ? "web" : (signal?.busy ?? null),
		saving,
		behind,
		candidateVersion: signal?.candidateVersion,
		activityVersion: signal?.activityVersion,
		libraryVersion,
		refresh,
		accept,
		error: error || readError,
		setError,
		select,
		edit,
	};
}
