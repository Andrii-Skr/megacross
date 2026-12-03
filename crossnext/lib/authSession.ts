import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import { NextRequest, NextResponse } from "next/server";
import { decode, getToken, type JWT, type JWTDecodeParams } from "next-auth/jwt";
import { sessionCookieName, useSecureCookies } from "@/lib/authCookies";
import { env } from "@/lib/env";
import { validateSessionClaims } from "@/lib/two-factor/core";

export class SessionValidationUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Session validation unavailable", { cause });
  }
}

const sessionValidation = new AsyncLocalStorage<{ error?: SessionValidationUnavailableError }>();

export async function withSessionValidation<T>(read: () => Promise<T>): Promise<T> {
  const outcome: { error?: SessionValidationUnavailableError } = {};
  return sessionValidation.run(outcome, async () => {
    const result = await read();
    // NextAuth catches decoder errors to handle invalid tokens. A failed account
    // lookup must remain distinguishable from an invalid session.
    if (outcome.error) throw outcome.error;
    return result;
  });
}

export function sessionUnavailableResponse() {
  return NextResponse.json(
    { errorCode: "AUTH_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "private, no-store", "Retry-After": "5" } },
  );
}

async function validateToken(token: JWT | null) {
  if (!token) return null;
  let principal: Awaited<ReturnType<typeof validateSessionClaims>>;
  try {
    principal = await validateSessionClaims(token);
  } catch (cause) {
    const error = new SessionValidationUnavailableError(cause);
    const outcome = sessionValidation.getStore();
    if (outcome) outcome.error = error;
    throw error;
  }
  if (!principal) return null;
  return { ...token, id: String(principal.id), role: principal.role };
}

export async function decodeValidatedSession(params: JWTDecodeParams) {
  return validateToken(await decode(params));
}

export async function getValidatedSessionToken(request: NextRequest) {
  if (
    !request.cookies.getAll().some(({ name }) => name === sessionCookieName || name.startsWith(`${sessionCookieName}.`))
  ) {
    return null;
  }
  const token = await getToken({
    req: new NextRequest(request.url, { headers: { cookie: request.headers.get("cookie") ?? "" } }),
    secret: env.NEXTAUTH_SECRET,
    cookieName: sessionCookieName,
    secureCookie: useSecureCookies,
  });
  // getToken normalizes decoder exceptions to null. Validate account state after
  // that step so a failed lookup does not enter the invalid-cookie path.
  return validateToken(token);
}
