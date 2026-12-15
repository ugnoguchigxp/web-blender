import { z } from "zod";
import type { CandidateState } from "./candidate";
import type { Change } from "./scene";

// Only explicitly public checkpoints. No prompts, source text, images or model responses.
export const progressReport = z.strictObject({
	baseRevision: z.int().positive(),
	requestId: z.uuid().optional(),
	message: z
		.string()
		.trim()
		.min(1)
		.max(160)
		.regex(/^[^\p{Cc}]+$/u),
});
export type ProgressReport = z.infer<typeof progressReport>;

export type Progress = {
	phase:
		| Exclude<CandidateState, "running" | "adopted">
		| "registered"
		| "reported"
		| "received"
		| "planning"
		| "designing"
		| "building"
		| "checking"
		| "printingCheck"
		| "printChecked"
		| "measured"
		| "reviewing"
		| "retrying"
		| "question"
		| "saved";
	attempt?: number;
	operation?: Change["type"];
	detail?: string;
	parts?: number;
	checks?: number;
	failed?: number;
	outside?: number;
	revision?: number;
};

export type Activity = Progress & {
	source: "assistant" | "external" | "cli" | "web";
	candidateId?: string;
};
export type ActivityEntry = {
	seq: number;
	run: string;
	at: number;
	baseRevision: number;
	event: Activity;
};
export type ActivityFeed = {
	projectId: number;
	revision: number;
	events: ActivityEntry[];
	active: string[];
};
