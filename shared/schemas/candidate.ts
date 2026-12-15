import { z } from "zod";
import { type PrintOptions, printIntent, printOptions } from "./print";
import {
	edit,
	expectations,
	type GeometryChange,
	type PartDifference,
	partId,
	partRef,
	type Report,
	type RotationPivot,
} from "./scene";

export const candidateId = z.uuid();
export const candidateHash = z.string().regex(/^[0-9a-f]{64}$/);
export const proposal = edit.extend({
	id: candidateId,
	requestId: candidateId.optional(),
	selectedId: partId.nullable().optional(),
});
export const adoption = z.strictObject({ hash: candidateHash });
const cameraPoint = z.tuple([z.number(), z.number(), z.number()]);
const parent = z.strictObject({ id: candidateId, hash: candidateHash });
const view = z.strictObject({ position: cameraPoint, target: cameraPoint });
const quote = z.string().trim().min(1).max(500);
const requirement = z.strictObject({ quote, check: expectations.element });
export const intent = z.strictObject({
	print: printIntent.optional(),
	scope: z.array(partRef).min(1).max(256).optional(),
	requirements: z.array(requirement).max(32).default([]),
	amendments: z
		.array(
			z.strictObject({
				index: z.int().nonnegative(),
				quote,
				check: expectations.element.nullable(),
			}),
		)
		.max(32)
		.default([]),
	assumptions: z.array(quote).max(16).default([]),
	roles: z.record(partRef, quote).default({}),
});
export const modelingRequest = intent.extend({
	id: candidateId,
	baseRevision: z.int().positive(),
	projectId: z.int().positive().optional(),
	mode: z.enum(["new", "edit"]),
	parent: parent.optional(),
	prompt: z.string().trim().min(1).max(4000),
	view: view.optional(),
});
export type ModelingRequest = z.infer<typeof modelingRequest>;
export type Brief = Omit<ModelingRequest, "amendments" | "print"> & {
	print?:
		| NonNullable<ModelingRequest["print"]>
		| (PrintOptions & { basis: { kind: "ui" } });
	previousPrint?: Brief["print"];
	changes: Array<
		ModelingRequest["amendments"][number] & {
			previous: z.infer<typeof requirement>;
		}
	>;
};
export type EditingContext = {
	partIds: Record<string, string>;
	params: Record<string, number>;
	steps: GeometryChange[];
	pivots: Record<string, RotationPivot>;
};
export type Review = { passed: boolean; summary: string };
export const assistantRequest = z.strictObject({
	print: printOptions.optional(),
	id: candidateId,
	baseRevision: z.int().positive(),
	parent: parent.optional(),
	newProject: z.boolean().optional(),
	selectedId: z.string().max(100).nullable(),
	selectedOnly: z.boolean(),
	prompt: z.string().trim().min(1).max(4000),
	view: view.optional(),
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
	question?: string;
	newProject?: boolean;
	registered?: boolean;
	requestId?: string;
	parent?: z.infer<typeof parent>;
	project?: { id: number; title: string };
	glbHash?: string;
	brief?: Brief;
	context?: EditingContext;
	previous?: EditingContext;
	cumulativeDifferences?: PartDifference[];
	review?: Review;
	attempts?: number;
	change?: Proposal["change"];
	source?: string;
};
