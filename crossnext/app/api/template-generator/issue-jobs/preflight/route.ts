import { validateIssueTemplate } from "@megacross/cross-format/issue-templates";
import { NextResponse } from "next/server";
import { Permissions } from "@/lib/authz";
import { issueGenerationSchema } from "@/lib/issueTemplateSchema";
import { proxyCrossTemplate } from "@/lib/templateGeneratorProxy";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

export const POST = apiRoute(
  async (_req, body, _params, user) => {
    const userId = getNumericUserId(user);
    if (!userId) return NextResponse.json(null, { status: 401 });
    const pages = validateIssueTemplate(body.layout);
    if (pages.length) return NextResponse.json({ pages, dictionaryCounts: {}, targetDistribution: {} });
    return proxyCrossTemplate("/api/template-generator/issue-jobs/preflight", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, userId }),
    });
  },
  { schema: issueGenerationSchema, roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
);
