import type { Role } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { getServerSession, type Session } from "next-auth";
//import { logApiRequest } from "@/lib/logs/logApiRequest";
import type { ZodSchema } from "zod";
import { authOptions } from "@/auth";
import { legacySessionCookieNames, sessionCookieName } from "@/lib/authCookies";
import {
  SessionValidationUnavailableError,
  sessionUnavailableResponse,
  withSessionValidation,
} from "@/lib/authSession";
import { hasPermissionAsync, hasRole, type PermissionCode } from "@/lib/authz";

const authDebug = process.env.AUTH_DEBUG === "1";

const parseCookieKeys = (cookieHeader: string): string[] =>
  cookieHeader
    .split(";")
    .map((part) => part.split("=")[0]?.trim())
    .filter((key): key is string => Boolean(key));

const hasSessionCookie = (cookieKeys: string[], cookieName: string) =>
  cookieKeys.some((key) => key === cookieName || key.startsWith(`${cookieName}.`));

const hasLegacySessionCookie = (cookieKeys: string[]) =>
  legacySessionCookieNames.some((name) => hasSessionCookie(cookieKeys, name));

const getAuthDebugInfo = (req: NextRequest) => {
  const cookie = req.headers.get("cookie") ?? "";
  const cookieKeys = parseCookieKeys(cookie);
  const hasSessionToken = hasSessionCookie(cookieKeys, sessionCookieName);
  const hasLegacySessionToken = hasLegacySessionCookie(cookieKeys);
  const hasNextAuthCookie = cookieKeys.some(
    (key) =>
      key.startsWith("next-auth.") ||
      key.startsWith("__Secure-next-auth.") ||
      key.startsWith("crossnext.") ||
      key.startsWith("__Secure-crossnext."),
  );
  return {
    method: req.method,
    path: req.nextUrl.pathname,
    host: req.headers.get("host"),
    forwardedHost: req.headers.get("x-forwarded-host"),
    forwardedProto: req.headers.get("x-forwarded-proto"),
    forwardedFor: req.headers.get("x-forwarded-for"),
    origin: req.headers.get("origin"),
    referer: req.headers.get("referer"),
    userAgent: req.headers.get("user-agent"),
    secFetchSite: req.headers.get("sec-fetch-site"),
    secFetchMode: req.headers.get("sec-fetch-mode"),
    secFetchDest: req.headers.get("sec-fetch-dest"),
    hasCookie: cookie.length > 0,
    hasNextAuthCookie,
    hasSessionToken,
    hasLegacySessionToken,
    sessionCookieName,
    cookieKeys,
  };
};

/* ---------- Типы ---------- */
export type RouteContext<T extends Record<string, string> = Record<string, never>> = {
  params: Promise<T>;
};

export type ApiHandler<TBody = unknown, TParams extends Record<string, string> = Record<string, never>> = (
  req: NextRequest,
  body: TBody,
  params: TParams,
  user: Session["user"] | null,
) => Promise<NextResponse>;

export type ApiRouteOptions<TBody = unknown> = {
  requireAuth?: boolean;
  roles?: Role[];
  permissions?: PermissionCode[];
  schema?: ZodSchema<TBody>;
};

type ApiErrorWithMeta = Error & {
  status?: unknown;
  code?: unknown;
};

function errorJson(status: number, message: string, errorCode: string, extra?: Record<string, unknown>): NextResponse {
  return NextResponse.json(
    {
      success: false,
      message,
      errorCode,
      ...(extra ?? {}),
    },
    { status },
  );
}

function defaultMessageForStatus(status: number): string {
  switch (status) {
    case 400:
      return "Bad request";
    case 401:
      return "Unauthorized";
    case 403:
      return "Forbidden";
    case 404:
      return "Not found";
    case 409:
      return "Conflict";
    default:
      return "Internal server error.";
  }
}

function defaultCodeForStatus(status: number): string {
  switch (status) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    default:
      return "INTERNAL_SERVER_ERROR";
  }
}

function getErrorMeta(err: unknown): { status: number; errorCode: string | null; message: string | null } | null {
  if (!(err instanceof Error)) return null;
  const withMeta = err as ApiErrorWithMeta;
  const rawStatus = withMeta.status;
  if (!Number.isFinite(rawStatus as number)) return null;
  const status = Math.trunc(rawStatus as number);
  if (status < 400 || status > 599) return null;
  const errorCode =
    typeof withMeta.code === "string" && withMeta.code.trim().length > 0 ? String(withMeta.code).trim() : null;
  const message = typeof withMeta.message === "string" && withMeta.message.trim().length > 0 ? withMeta.message : null;
  return { status, errorCode, message };
}

/* ---------- Обёртка ---------- */
export function apiRoute<TBody = unknown, TParams extends Record<string, string> = Record<string, never>>(
  handler: ApiHandler<TBody, TParams>,
  options: ApiRouteOptions<TBody> = {},
) {
  return async function route(req: NextRequest, { params }: RouteContext<TParams>): Promise<NextResponse> {
    let status = 200;
    let user: Session["user"] | null = null;
    let bodyRaw: unknown | undefined;

    try {
      const resolvedParams = await params;

      /* ---------- Чтение тела ---------- */
      const needsBody = !["GET", "HEAD", "OPTIONS", "DELETE"].includes(req.method);

      if (needsBody) {
        try {
          bodyRaw = await req.json();
        } catch {
          status = 400;
          return errorJson(status, "Invalid JSON body", "INVALID_JSON_BODY");
        }

        /* ---------- Валидация ---------- */
        if (options.schema) {
          const parsed = options.schema.safeParse(bodyRaw);
          if (!parsed.success) {
            status = 400;
            return errorJson(status, "Validation error", "VALIDATION_ERROR", {
              errors: parsed.error.format(),
            });
          }
          bodyRaw = parsed.data;
        }
      }

      /* ---------- Аутентификация ---------- */
      const session = await withSessionValidation(() => getServerSession(authOptions));
      user = (session?.user ?? null) as Session["user"] | null;

      const requiresAuth = options.requireAuth || Boolean(options.roles?.length || options.permissions?.length);

      if (requiresAuth && !user) {
        if (authDebug) {
          // Debug only: avoid logging full cookie values.
          // eslint-disable-next-line no-console
          console.warn("AUTH_DEBUG missing session for", getAuthDebugInfo(req));
        }
        status = 401;
        return errorJson(status, "Unauthorized", "UNAUTHORIZED");
      }

      const roleRaw = user ? (user as { role?: Role | string | null }).role : null;
      const userRole = (typeof roleRaw === "string" ? (roleRaw as Role) : roleRaw) ?? null;

      if (options.roles && user) {
        const ok = hasRole(userRole, options.roles);
        if (!ok) {
          status = 403;
          return errorJson(status, "Forbidden", "FORBIDDEN");
        }
      }

      if (options.permissions && user) {
        const ok = await hasPermissionAsync(userRole, options.permissions);
        if (!ok) {
          status = 403;
          return errorJson(status, "Forbidden", "FORBIDDEN");
        }
      }

      /* ---------- Выполняем основной хендлер ---------- */
      const res = await handler(req, bodyRaw as TBody, resolvedParams, user);
      status = res.status;
      if (authDebug && requiresAuth && user) {
        const u = user as { id?: string | number | null; role?: Role | string | null } | null;
        const userId = u?.id != null ? String(u.id) : null;
        const role = u?.role != null ? String(u.role) : null;
        // Debug only: avoid logging full cookie values.
        // eslint-disable-next-line no-console
        console.info("AUTH_DEBUG session ok for", {
          ...getAuthDebugInfo(req),
          status,
          userId,
          role,
        });
      }
      return res;
    } catch (err: unknown) {
      if (err instanceof SessionValidationUnavailableError) {
        status = 503;
        return sessionUnavailableResponse();
      }
      // Expose error during tests (vitest setup ignores only lines starting with "API Error:")
      // eslint-disable-next-line no-console
      console.error("API ERROR CAUGHT:", err);
      console.error("API Error:", err);

      if (err instanceof Prisma.PrismaClientKnownRequestError) {
        if (err.code === "P2002") {
          status = 409;
          return errorJson(status, "Duplicate entry. Resource already exists.", "DUPLICATE_ENTRY", {
            meta: err.meta,
          });
        }

        if (err.code === "P2025") {
          status = 404;
          return errorJson(status, "Record not found.", "RECORD_NOT_FOUND", {
            meta: err.meta,
          });
        }
      }

      const meta = getErrorMeta(err);
      if (meta) {
        status = meta.status;
        const errorCode = meta.errorCode ?? defaultCodeForStatus(status);
        const message =
          status >= 500 ? defaultMessageForStatus(status) : (meta.message ?? defaultMessageForStatus(status));
        return errorJson(status, message, errorCode);
      }

      status = 500;
      return errorJson(status, "Internal server error.", "INTERNAL_SERVER_ERROR");
    } finally {
      //void logApiRequest(req, user, status, started, bodyRaw);
    }
  };
}
