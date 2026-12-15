import type {
	EditingContext,
	Proposal,
	Review,
} from "../../../shared/schemas/candidate";
import type { PartDifference, Report } from "../../../shared/schemas/scene";
import type { Design } from "./design";

export type CandidatePayload = {
	project?: { id: number; title: string };
	source: string;
	glbHash?: string;
	previous?: EditingContext;
	cumulativeDifferences?: PartDifference[];
	review?: Review;
	attempts?: number;
	change?: Proposal["change"];
	sourceHash: string;
	engine: string;
	report: Report;
	design: Design;
	outsideScope: PartDifference[];
};
