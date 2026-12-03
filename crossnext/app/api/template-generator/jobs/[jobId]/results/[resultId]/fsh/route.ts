import { proxyCrossTemplate } from "@/lib/templateGeneratorProxy";
import { templateJobRoute } from "@/lib/templateJobRoute";

type Params = { jobId: string; resultId: string };
export const GET = templateJobRoute<unknown, Params>(async (_req, _body, { jobId, resultId }) =>
  proxyCrossTemplate(
    `/api/template-generator/jobs/${encodeURIComponent(jobId)}/results/${encodeURIComponent(resultId)}/fsh`,
  ),
);
