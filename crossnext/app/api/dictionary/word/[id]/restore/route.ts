import { type NextRequest, NextResponse } from "next/server";
import type { Session } from "next-auth";
import { Permissions } from "@/lib/authz";
import { restoreDictionaryWord } from "@/lib/dictionaryDeletion";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

function error(status: number, message: string, errorCode: string) {
  return NextResponse.json({ success: false, message, errorCode }, { status });
}

const postHandler = async (_req: NextRequest, _body: unknown, params: { id: string }, user: Session["user"] | null) => {
  const { id } = params;
  let wordId: bigint;
  try {
    wordId = BigInt(id);
  } catch {
    return error(400, "Invalid id", "INVALID_ID");
  }
  const updateById = getNumericUserId(user as { id?: string | number | null } | null);
  await restoreDictionaryWord(wordId, updateById);
  return NextResponse.json({ id, is_deleted: false });
};

export const POST = apiRoute(postHandler, {
  requireAuth: true,
  permissions: [Permissions.AdminAccess],
});
