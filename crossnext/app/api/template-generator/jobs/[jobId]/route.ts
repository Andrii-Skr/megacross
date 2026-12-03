import { proxyCrossTemplate } from "@/lib/templateGeneratorProxy";
import { templateJobRoute } from "@/lib/templateJobRoute";

type Params = { jobId: string };
export const GET = templateJobRoute<unknown, Params>(async (_req, _body, { jobId }) =>
  proxyCrossTemplate(`/api/template-generator/jobs/${encodeURIComponent(jobId)}`),
);
export const DELETE = templateJobRoute<unknown, Params>(async (_req, _body, { jobId }) =>
  proxyCrossTemplate(`/api/template-generator/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" }),
);
