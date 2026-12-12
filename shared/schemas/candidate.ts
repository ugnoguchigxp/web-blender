import { z } from "zod";
import { edit, type PartDifference, partId, type Report } from "./scene";

export const candidateId = z.uuid();
export const candidateHash = z.string().regex(/^[0-9a-f]{64}$/);
export const proposal = edit.extend({
	id: candidateId,
	selectedId: partId.nullable().optional(),
});
export const adoption = z.strictObject({ hash: candidateHash });
const cameraPoint = z.tuple([z.number(), z.number(), z.number()]);
export const assistantRequest = z.strictObject({
	id: candidateId,
	baseRevision: z.int().positive(),
	selectedId: z.string().max(100).nullable(),
	selectedOnly: z.boolean(),
	prompt: z.string().trim().min(1).max(4000),
	view: z
		.strictObject({ position: cameraPoint, target: cameraPoint })
		.optional(),
	image: z
		.string()
		.max(120000)
		.regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/)
		.optional(),
});
export const candidateStates = [
	"running",
	"ready",
	"invalid",
	"failed",
	"cancelled",
	"discarded",
	"adopted",
] as const;
export type Proposal = z.infer<typeof proposal>;
export type AssistantRequest = z.infer<typeof assistantRequest> & {
	actor: "assistant";
};
export type CandidateRequest = Proposal | AssistantRequest;
export type CandidateState = (typeof candidateStates)[number];

export type CandidateSummary = {
	id: string;
	baseRevision: number;
	selectedId: string | null;
	actor: string;
	status: CandidateState;
	createdAt: string;
	label: string | null;
	error: string | null;
	adoptedRevision: number | null;
};

export type Candidate = CandidateSummary & {
	hash: string | null;
	report: Report | null;
	differences: PartDifference[];
	outsideScope: PartDifference[];
	prompt?: string;
};
