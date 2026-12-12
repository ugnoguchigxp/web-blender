import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Change, Scene, Signal } from "../../shared/schemas/scene";

async function api<T>(
	path: string,
	body?: unknown,
	signal?: AbortSignal,
): Promise<T> {
	const r = await fetch(`/api/${path}`, {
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
	if (!r.ok) throw new Error(result.error ?? "通信エラー");
	return result;
}
function message(e: unknown) {
	return e instanceof Error ? e.message : "通信に失敗しました";
}
export function useScene() {
	const [snapshot, setSnapshot] = useState<Scene | null>(null);
	const [signal, setSignal] = useState<Signal | null>(null);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [readError, setReadError] = useState("");
	const [reload, setReload] = useState(0);
	const submitting = useRef(false);
	const accept = useCallback((next: Scene) => {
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
				accept(
					await api<Scene>("edit", { change, baseRevision, actor: "web" }),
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
		live: !!signal && !behind && !readError,
		busy: saving ? "web" : (signal?.busy ?? null),
		saving,
		behind,
		error: error || readError,
		setError,
		select,
		edit,
	};
}
