import { type NextRequest, NextResponse } from "next/server";
import type { Session } from "next-auth";
import { z } from "zod";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { findOrCreateCatalogTag, lockTagCatalog } from "@/lib/tagCatalog";
import { apiRoute } from "@/utils/appRoute";

const getHandler = async (
  req: NextRequest,
  _body: unknown,
  _params: Record<string, never>,
  _user: Session["user"] | null,
) => {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim();
  const where = q ? { name: { contains: q, mode: "insensitive" as const } } : {};
  const tags = await prisma.tag.findMany({
    where,
    orderBy: { name: "asc" },
    take: 20,
  });
  return NextResponse.json({ items: tags });
};

const schema = z.object({ name: z.string().trim().min(1).max(255) });
type Body = z.infer<typeof schema>;

const postHandler = async (
  _req: NextRequest,
  body: Body,
  _params: Record<string, never>,
  _user: Session["user"] | null,
): Promise<NextResponse> => {
  const tag = await prisma.$transaction(async (tx) => {
    await lockTagCatalog(tx);
    return findOrCreateCatalogTag(tx, body.name);
  });
  return NextResponse.json(tag);
};

export const GET = apiRoute(getHandler, { requireAuth: true });
export const POST = apiRoute<Body>(postHandler, {
  schema,
  requireAuth: true,
  permissions: [Permissions.TagsWrite],
});
