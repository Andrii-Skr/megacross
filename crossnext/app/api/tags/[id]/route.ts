import { type NextRequest, NextResponse } from "next/server";
import type { Session } from "next-auth";
import { z } from "zod";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { lockTagCatalog, normalizeTagName } from "@/lib/tagCatalog";
import { apiRoute } from "@/utils/appRoute";

const schema = z.object({ name: z.string().trim().min(1).max(255) });
type Body = z.infer<typeof schema>;

const putHandler = async (_req: NextRequest, body: Body, params: { id: string }, _user: Session["user"] | null) => {
  const id = Number(params.id);
  const updated = await prisma.$transaction(async (tx) => {
    await lockTagCatalog(tx);
    const tags = await tx.tag.findMany({ select: { id: true, name: true } });
    const current = tags.find((tag) => tag.id === id);
    const key = normalizeTagName(body.name);
    if (
      current &&
      normalizeTagName(current.name) !== key &&
      tags.some((tag) => tag.id !== id && normalizeTagName(tag.name) === key)
    ) {
      return null;
    }
    return tx.tag.update({ where: { id }, data: { name: body.name } });
  });
  if (!updated) return NextResponse.json({ success: false, errorCode: "DUPLICATE_ENTRY" }, { status: 409 });
  return NextResponse.json(updated);
};

const deleteHandler = async (
  _req: NextRequest,
  _body: unknown,
  params: { id: string },
  _user: Session["user"] | null,
) => {
  const { id } = params;
  await prisma.tag.delete({ where: { id: Number(id) } });
  return NextResponse.json({ ok: true });
};

export const PUT = apiRoute<Body, { id: string }>(putHandler, {
  schema,
  requireAuth: true,
  permissions: [Permissions.AdminAccess, Permissions.TagsAdminAccess],
});

export const DELETE = apiRoute<unknown, { id: string }>(deleteHandler, {
  requireAuth: true,
  permissions: [Permissions.AdminAccess, Permissions.TagsAdminAccess],
});
