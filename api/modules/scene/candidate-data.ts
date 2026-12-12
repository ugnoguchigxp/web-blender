import type { PartDifference, Report } from "../../../shared/schemas/scene";
import type { Design } from "./design";

export type CandidatePayload = {
	source: string;
	sourceHash: string;
	engine: string;
	report: Report;
	design: Design;
	outsideScope: PartDifference[];
};
