import { proxyCrossTemplate } from "@/lib/templateGeneratorProxy";
import { templateJobRoute } from "@/lib/templateJobRoute";

type Params = { jobId: string };
export const GET = templateJobRoute<unknown, Params>(async (req, _body, { jobId }) => {
  const query = req.nextUrl.searchParams;
  return proxyCrossTemplate(
    `/api/template-generator/jobs/${encodeURIComponent(jobId)}/results?page=${encodeURIComponent(query.get("page") ?? "1")}&pageSize=${encodeURIComponent(query.get("pageSize") ?? "24")}`,
  );
});
