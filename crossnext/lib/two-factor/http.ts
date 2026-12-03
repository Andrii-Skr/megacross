import "server-only";

import { isIP } from "node:net";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import type { SecurityContext } from ".";

export const LOGIN_CHALLENGE_TTL = 5 * 60;
export const ENROLLMENT_EXCHANGE_TTL = 60;

const secure = env.NODE_ENV === "production";
const challengeCookie = `${secure ? "__Host-" : ""}crossnext.login-challenge`;
const options = { httpOnly: true, secure, sameSite: "lax", path: "/" } as const;

export async function readChallengeCookie() {
  return (await cookies()).get(challengeCookie)?.value ?? null;
}

export async function writeChallengeCookie(value: string, maxAge: number) {
  (await cookies()).set(challengeCookie, value, { ...options, maxAge });
}

export async function clearChallengeCookie() {
  await writeChallengeCookie("", 0);
}

type HeaderReader = Pick<Headers, "get">;

export function securityContext(headers: HeaderReader): SecurityContext {
  const headerName = process.env.TWO_FACTOR_TRUSTED_IP_HEADER?.toLowerCase().trim();
  const candidate = headerName && /^[a-z0-9-]+$/u.test(headerName) ? headers.get(headerName)?.trim() : undefined;
  return {
    ip: candidate && isIP(candidate) ? candidate : null,
    userAgent: headers.get("user-agent")?.slice(0, 512) ?? null,
  };
}

export function hasAuthOrigin(request: Request): boolean {
  return request.headers.get("origin") === new URL(env.NEXTAUTH_URL).origin;
}

export async function readSecurityJson(request: Request): Promise<unknown> {
  const maxBytes = 8192;
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (!request.body || contentType !== "application/json" || Number(request.headers.get("content-length")) > maxBytes) {
    return null;
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function securityJson(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
  });
}

export function securityError(code: string) {
  const status: Record<string, number> = {
    INVALID_PAYLOAD: 400,
    INVALID_CREDENTIALS: 401,
    INVALID_FACTOR: 401,
    INVALID_ACTIVATION: 401,
    CHALLENGE_EXPIRED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    ACTIVATION_REQUIRED: 409,
    POLICY_CONFLICT: 409,
    RATE_LIMITED: 429,
    UNAVAILABLE: 503,
  };
  return securityJson({ error: code }, status[code] ?? 400);
}
