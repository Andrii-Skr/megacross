import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { issueTemplatePageSchema } from "@/lib/issueTemplateSchema";
import { persistIssuePageSources } from "@/lib/issueTemplateSources";
import { proxyCrossTemplate } from "@/lib/templateGeneratorProxy";
import { templateJobRoute } from "@/lib/templateJobRoute";
import { getNumericUserId } from "@/lib/user";

const schema = z.object({
  pageKeys: z
    .array(z.string().regex(/^\d+(?:-\d+)?$/u))
    .min(1)
    .optional(),
  pages: z.array(issueTemplatePageSchema).min(1).optional(),
});

export const POST = templateJobRoute<z.infer<typeof schema>, { jobId: string }>(async (_req, body, { jobId }, user) => {
  const userId = getNumericUserId(user);
  if (!userId) return NextResponse.json(null, { status: 401 });
  const pages =
    body.pages && (await prisma.$transaction((tx) => persistIssuePageSources(tx, userId, body.pages ?? [])));
  return proxyCrossTemplate(`/api/template-generator/jobs/${jobId}/retry`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, pages }),
  });
}, schema);
