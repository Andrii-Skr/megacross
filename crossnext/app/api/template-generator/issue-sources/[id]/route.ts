import { NextResponse } from "next/server";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { issueSourceId } from "@/lib/issueTemplateSources";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

export const GET = apiRoute<unknown, { id: string }>(
  async (_req, _body, { id }, user) => {
    const userId = getNumericUserId(user);
    if (!userId) return NextResponse.json(null, { status: 401 });
    if (!issueSourceId.safeParse(id).success) return NextResponse.json(null, { status: 404 });
    const record = await prisma.scanwordIssueTemplateSource.findFirst({
      where: { id, OR: [{ userId }, { shared: true }] },
      select: { id: true, name: true, typeCode: true, content: true },
    });
    if (!record) return NextResponse.json(null, { status: 404 });
    const { content, ...source } = record;
    return NextResponse.json({ ...source, bytes: Buffer.from(content).toString("base64") });
  },
  { roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
);
