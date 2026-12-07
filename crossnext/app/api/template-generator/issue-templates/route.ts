import { validateIssueTemplate } from "@megacross/cross-format/issue-templates";
import { NextResponse } from "next/server";
import { z } from "zod";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { issueTemplateSchema } from "@/lib/issueTemplateSchema";
import { persistIssuePageSources } from "@/lib/issueTemplateSources";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

const schema = z.object({ name: z.string().trim().min(1).max(120), layout: issueTemplateSchema });

export const GET = apiRoute(
  async () => {
    const records = await prisma.scanwordIssueTemplate.findMany({
      select: { id: true, name: true, updatedAt: true, layout: true },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    });
    const items = records.flatMap(({ layout, ...record }) => {
      const parsed = issueTemplateSchema.safeParse(layout);
      return parsed.success ? [{ ...record, pageCount: parsed.data.pageCount }] : [];
    });
    return NextResponse.json({ items });
  },
  { roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
);

export const POST = apiRoute(
  async (_req, { name, layout }, _params, user) => {
    const userId = getNumericUserId(user);
    if (!userId) return NextResponse.json(null, { status: 401 });
    const problems = validateIssueTemplate(layout);
    if (problems.length) return NextResponse.json({ problems }, { status: 400 });
    const saved = await prisma.$transaction(async (tx) => {
      const pages = await persistIssuePageSources(tx, userId, layout.pages, true);
      return tx.scanwordIssueTemplate.create({
        data: { name, createdBy: userId, layout: { ...layout, pages } },
        select: { id: true, name: true, layout: true },
      });
    });
    return NextResponse.json(saved, { status: 201 });
  },
  { schema, roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
);
