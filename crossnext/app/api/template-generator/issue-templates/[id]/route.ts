import { NextResponse } from "next/server";
import { z } from "zod";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { apiRoute } from "@/utils/appRoute";

export const GET = apiRoute<unknown, { id: string }>(
  async (_req, _body, { id }) => {
    if (!z.uuid().safeParse(id).success) return NextResponse.json(null, { status: 404 });
    const template = await prisma.scanwordIssueTemplate.findUnique({
      where: { id },
      select: { id: true, name: true, layout: true },
    });
    return NextResponse.json(template, { status: template ? 200 : 404 });
  },
  { roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
);
