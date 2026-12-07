import { NextResponse } from "next/server";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { issueSourceUpload, saveIssueSource } from "@/lib/issueTemplateSources";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

export const POST = apiRoute(
  async (_req, body, _params, user) => {
    const userId = getNumericUserId(user);
    if (!userId) return NextResponse.json(null, { status: 401 });
    return NextResponse.json(await saveIssueSource(prisma, userId, body), { status: 201 });
  },
  { schema: issueSourceUpload, roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
);
