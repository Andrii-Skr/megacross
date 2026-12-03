import { type NextRequest, NextResponse } from "next/server";
import type { Session } from "next-auth";
import { Permissions } from "@/lib/authz";
import { setDictionaryDefinitionDeleted } from "@/lib/dictionaryDeletion";
import { getNumericUserId } from "@/lib/user";
import { apiRoute } from "@/utils/appRoute";

function error(status: number, message: string, errorCode: string) {
  return NextResponse.json({ success: false, message, errorCode }, { status });
}

const postHandler = async (_req: NextRequest, _body: unknown, params: { id: string }, user: Session["user"] | null) => {
  const updateById = getNumericUserId(user as { id?: string | number | null } | null);
  let opredId: bigint;
  try {
    opredId = BigInt(params.id);
  } catch {
    return error(400, "Invalid id", "INVALID_ID");
  }
  const updated = await setDictionaryDefinitionDeleted(opredId, false, updateById);
  return NextResponse.json({ id: String(updated.id), is_deleted: false });
};

export const POST = apiRoute(postHandler, {
  requireAuth: true,
  permissions: [Permissions.AdminAccess],
});
