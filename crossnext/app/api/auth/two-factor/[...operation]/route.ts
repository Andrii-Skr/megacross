import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/auth";
import { hasPermissionAsync, Permissions } from "@/lib/authz";
import {
  cancelChallenge,
  confirmEnrollment,
  getChallenge,
  manageAdminSecurity,
  manageOwnSecurity,
  startEnrollment,
} from "@/lib/two-factor";
import {
  clearChallengeCookie,
  ENROLLMENT_EXCHANGE_TTL,
  hasAuthOrigin,
  readChallengeCookie,
  readSecurityJson,
  securityContext,
  securityError,
  securityJson,
  writeChallengeCookie,
} from "@/lib/two-factor/http";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ operation: string[] }> };
const password = z.string().min(1).max(1024);
const code = z.string().min(1).max(128);
const startInput = z.object({ password: password.optional(), activationCode: code.optional() });
const confirmInput = z.object({ code });
const profileInput = z.object({ operation: z.enum(["regenerate", "disable"]), password, code });
const adminInput = z.discriminatedUnion("operation", [
  z.object({
    operation: z.enum(["reset", "revoke", "issue"]),
    targetId: z.number().int().positive(),
    password,
    code,
    confirm: z.literal(true),
  }),
  z.object({
    operation: z.literal("policy"),
    mode: z.enum(["DISABLED", "OPTIONAL", "REQUIRED"]),
    password,
    code,
    confirm: z.literal(true),
  }),
]);

async function authorizedAccount() {
  const session = await getServerSession(authOptions);
  const id = Number(session?.user?.id);
  return Number.isSafeInteger(id) && id > 0 ? { id, role: session?.user?.role } : null;
}

export async function GET(_request: Request, { params }: RouteContext) {
  if ((await params).operation.join("/") !== "challenge") return securityError("NOT_FOUND");
  try {
    const challenge = await getChallenge(await readChallengeCookie());
    if (challenge && challenge.purpose !== "exchange") return securityJson(challenge);
    return securityJson({ purpose: null, requiresActivation: false, expiresAt: null });
  } catch {
    return securityError("UNAVAILABLE");
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  if (!hasAuthOrigin(request)) return securityError("FORBIDDEN");
  const operation = (await params).operation.join("/");
  const context = securityContext(request.headers);
  const body = await readSecurityJson(request);
  if (body === null) return securityError("INVALID_PAYLOAD");

  try {
    switch (operation) {
      case "enrollment/start": {
        const input = startInput.safeParse(body);
        if (!input.success) return securityError("INVALID_PAYLOAD");
        const token = await readChallengeCookie();
        const userId = (await authorizedAccount())?.id;
        const result = await startEnrollment({ token, userId, ...input.data, context });
        if (result.type === "error") return securityError(result.code);
        const remaining = Math.max(1, Math.ceil((result.expiresAt.getTime() - Date.now()) / 1000));
        await writeChallengeCookie(result.token, remaining);
        return securityJson({ secret: result.secret, qrDataUrl: result.qrDataUrl, expiresAt: result.expiresAt });
      }
      case "enrollment/confirm": {
        const input = confirmInput.safeParse(body);
        if (!input.success) return securityError("INVALID_PAYLOAD");
        const token = await readChallengeCookie();
        if (!token) return securityError("CHALLENGE_EXPIRED");
        const result = await confirmEnrollment(token, input.data.code, context, (await authorizedAccount())?.id);
        if (result.type === "error") return securityError(result.code);
        if (result.completeToken) await writeChallengeCookie(result.completeToken, ENROLLMENT_EXCHANGE_TTL);
        return securityJson({ recoveryCodes: result.codes });
      }
      case "cancel":
        await cancelChallenge(await readChallengeCookie());
        await clearChallengeCookie();
        return securityJson({});
      case "profile": {
        const input = profileInput.safeParse(body);
        if (!input.success) return securityError("INVALID_PAYLOAD");
        const userId = (await authorizedAccount())?.id;
        if (!userId) return securityError("FORBIDDEN");
        const result = await manageOwnSecurity({ userId, ...input.data, context });
        if (result.type === "error") return securityError(result.code);
        return securityJson({ recoveryCodes: result.codes });
      }
      case "admin": {
        const input = adminInput.safeParse(body);
        if (!input.success) return securityError("INVALID_PAYLOAD");
        const actor = await authorizedAccount();
        if (!actor || !(await hasPermissionAsync(actor.role, Permissions.AdminAccess)))
          return securityError("FORBIDDEN");
        const { confirm: _confirm, ...details } = input.data;
        const result = await manageAdminSecurity({ actorId: actor.id, ...details, context });
        if (result.type === "error") return securityError(result.code);
        return securityJson("activationCode" in result ? { activationCode: result.activationCode } : {});
      }
      default:
        return securityError("NOT_FOUND");
    }
  } catch {
    console.error("Two-factor operation unavailable", operation === "admin" ? "admin" : "account");
    return securityError("UNAVAILABLE");
  }
}
