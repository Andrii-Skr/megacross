import { validateIssueTemplate } from "@megacross/cross-format/issue-templates";
import { NextResponse } from "next/server";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { issueGenerationSchema } from "@/lib/issueTemplateSchema";
import { persistIssuePageSources } from "@/lib/issueTemplateSources";
import { proxyCrossTemplate } from "@/lib/templateGeneratorProxy";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

export const POST = apiRoute(
  async (_req, body, _params, user) => {
    const userId = getNumericUserId(user);
    if (!userId) return NextResponse.json(null, { status: 401 });
    const problems = validateIssueTemplate(body.layout);
    if (problems.length) return NextResponse.json({ problems }, { status: 400 });
    const pages = await prisma.$transaction((tx) => persistIssuePageSources(tx, userId, body.layout.pages));
    return proxyCrossTemplate("/api/template-generator/issue-jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, layout: { ...body.layout, pages }, userId }),
    });
  },
  { schema: issueGenerationSchema, roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
);

export const GET = apiRoute(
  async (_req, _body, _params, user) => {
    const userId = getNumericUserId(user);
    if (!userId) return NextResponse.json(null, { status: 401 });
    return proxyCrossTemplate(`/api/template-generator/issue-jobs?userId=${userId}`);
  },
  { roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
);
