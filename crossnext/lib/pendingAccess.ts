import { hasPermissionAsync, Permissions } from "@/lib/authz";
import { isScanwordist } from "@/lib/roles";
import { getNumericUserId } from "@/lib/user";

type PendingUser = { id?: string | number | null; role?: string | null };

export async function getPendingAccess(user: PendingUser | null | undefined) {
  const userId = getNumericUserId(user);
  if (userId == null || isScanwordist(user?.role)) return null;

  const role = user?.role;
  if (await hasPermissionAsync(role, Permissions.PendingReview)) {
    return { scope: "all" as const, userId, canEdit: true };
  }
  return { scope: "own" as const, userId, canEdit: role === "EDITOR" };
}
