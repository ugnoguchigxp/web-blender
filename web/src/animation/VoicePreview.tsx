import { AudioLines, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { Playback } from "./playback";
import { voiceTrack } from "./speech";

type VoiceProps = { player: Playback; refresh: () => void };

function Track({
	file,
	player,
	refresh,
	remove,
}: VoiceProps & { file: File; remove: () => void }) {
	const audio = useRef<HTMLAudioElement>(null);
	const [error, fail] = useState(false);
	useLayoutEffect(() => {
		const el = audio.current;
		if (!el) return;
		const url = URL.createObjectURL(file);
		el.src = url;
		const track = voiceTrack(el);
		player.speech = track;
		const pause = () => {
			if (document.hidden) track.pause();
		};
		document.addEventListener("visibilitychange", pause);
		refresh();
		return () => {
			document.removeEventListener("visibilitychange", pause);
			player.speech = undefined;
			track.dispose();
			el.removeAttribute("src");
			URL.revokeObjectURL(url);
			refresh();
		};
	}, [file, player, refresh]);
	return (
		<div className="voiceTrack">
			<div className="motionRow">
				<span>{file.name}</span>
				<button type="button" aria-label="音声を外す" onClick={remove}>
					<X size={15} />
				</button>
			</div>
			{/* biome-ignore lint/a11y/useMediaCaption: Local user-selected sound for checking lip sync. */}
			<audio
				ref={audio}
				controls
				aria-label="口パク用の音声"
				onPlay={async () => {
					try {
						await player.speech?.start();
						refresh();
					} catch {
						player.speech?.pause();
						fail(true);
					}
				}}
				onPause={refresh}
				onEnded={refresh}
				onError={() => fail(true)}
			/>
			<div className="motionRow">
				口の開き
				<meter
					aria-label="音声による口の開き"
					min={0}
					max={0.7}
					value={player.speech?.aperture ?? 0}
				/>
				<span className="motionValue">
					{(player.speech?.aperture ?? 0).toFixed(2)}
				</span>
			</div>
			{error ? (
				<p role="alert">音声を再生できません。別のファイルを選んでください。</p>
			) : (
				<p>
					{player.controls.some((c) => c.id === "VowelA")
						? "音量で口を開き、声の響きから母音の口形を推定します。"
						: "音量に合わせて口が動きます。"}
					停止中は口を閉じます。
				</p>
			)}
		</div>
	);
}

export function VoicePreview({
	player,
	refresh,
	preview,
}: VoiceProps & { preview?: () => void }) {
	const input = useRef<HTMLInputElement>(null);
	const [file, setFile] = useState<File>();
	return file ? (
		<Track
			player={player}
			refresh={refresh}
			file={file}
			remove={() => setFile(undefined)}
		/>
	) : (
		<div className="motionRow voiceOptions">
			<input
				ref={input}
				hidden
				type="file"
				accept="audio/*"
				aria-label="口パク用の音声ファイル"
				onChange={(e) => setFile(e.target.files?.[0])}
			/>
			<button
				className="codeBtn"
				type="button"
				onClick={() => input.current?.click()}
			>
				<AudioLines size={15} />
				音声で口パク
			</button>
			{preview && (
				<button
					type="button"
					className="codeBtn"
					title="音声なしで発話の動きを確認"
					onClick={preview}
				>
					発話を試す
				</button>
			)}
		</div>
	);
}
