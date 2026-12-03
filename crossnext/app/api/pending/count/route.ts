import { type NextRequest, NextResponse } from "next/server";
import type { Session } from "next-auth";
import { prisma } from "@/lib/db";
import { getPendingAccess } from "@/lib/pendingAccess";
import { isScanwordist } from "@/lib/roles";
import { apiRoute } from "@/utils/appRoute";

const getHandler = async (
  _req: NextRequest,
  _body: unknown,
  _params: Record<string, never>,
  user: Session["user"] | null,
): Promise<NextResponse> => {
  const access = await getPendingAccess(user);
  if (!access) {
    return NextResponse.json(
      { total: 0, words: 0, descriptions: 0 },
      { status: isScanwordist(user?.role) ? 403 : 401 },
    );
  }

  const pendingWord = {
    status: "PENDING" as const,
    ...(access.scope === "own" ? { createBy: access.userId } : {}),
  };
  const [words, descriptions] = await Promise.all([
    prisma.pendingWords.count({ where: pendingWord }),
    prisma.pendingDescriptions.count({ where: { status: "PENDING", pendingWord } }),
  ]);

  return NextResponse.json({ total: words, words, descriptions });
};

export const GET = apiRoute(getHandler, { requireAuth: true });
