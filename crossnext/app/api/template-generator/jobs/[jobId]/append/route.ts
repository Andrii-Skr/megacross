import { z } from "zod";
import { proxyCrossTemplate } from "@/lib/templateGeneratorProxy";
import { templateJobRoute } from "@/lib/templateJobRoute";

type Params = { jobId: string };
const schema = z.object({ issueId: z.string().regex(/^\d+$/u), resultIds: z.array(z.string().regex(/^\d+$/u)).min(1) });
export const POST = templateJobRoute<z.infer<typeof schema>, Params>(
  async (_req, body, { jobId }) =>
    proxyCrossTemplate(`/api/template-generator/jobs/${encodeURIComponent(jobId)}/append`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  schema,
);
