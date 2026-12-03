"use client";

import type { SignInResponse } from "next-auth/react";

const errorCodes = [
  "INVALID_CREDENTIALS",
  "INVALID_FACTOR",
  "RATE_LIMITED",
  "CHALLENGE_EXPIRED",
  "ACTIVATION_REQUIRED",
  "INVALID_ACTIVATION",
  "FORBIDDEN",
  "UNAVAILABLE",
  "INVALID_PAYLOAD",
  "POLICY_CONFLICT",
] as const;

export type TwoFactorError = (typeof errorCodes)[number];
export type TwoFactorMode = "DISABLED" | "OPTIONAL" | "REQUIRED";

export type ChallengeState = {
  purpose: "verify" | "enroll" | "profile" | "exchange" | null;
  requiresActivation: boolean;
  expiresAt: string | null;
};

type Result<T> = { ok: true; data: T } | { ok: false; error: TwoFactorError };

function isErrorCode(value: unknown): value is TwoFactorError {
  return errorCodes.some((code) => code === value);
}

export async function requestTwoFactor<T>(
  endpoint: string,
  options: { body?: object; signal?: AbortSignal } = {},
): Promise<Result<T>> {
  const { body, signal } = options;
  try {
    const response = await fetch(`/api/auth/two-factor/${endpoint}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal,
    });
    const data = (await response.json()) as { error?: unknown } & T;
    if (!response.ok || isErrorCode(data?.error)) {
      return { ok: false, error: isErrorCode(data?.error) ? data.error : "UNAVAILABLE" };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: "UNAVAILABLE" };
  }
}

type SignInOutcome = "success" | "verify" | "enroll" | TwoFactorError;

export function getSignInOutcome(response: SignInResponse | undefined): SignInOutcome {
  if (!response) return "UNAVAILABLE";
  let error = response.error;
  if (!error && response.url) {
    try {
      error = new URL(response.url, window.location.origin).searchParams.get("error");
    } catch {
      return "UNAVAILABLE";
    }
  }
  switch (error) {
    case "TwoFactorVerify":
      return "verify";
    case "TwoFactorEnroll":
      return "enroll";
    case "RateLimited":
      return "RATE_LIMITED";
    case "ChallengeExpired":
      return "CHALLENGE_EXPIRED";
    case "InvalidFactor":
      return "INVALID_FACTOR";
    case "AuthUnavailable":
      return "UNAVAILABLE";
    case "CredentialsSignin":
      return "INVALID_CREDENTIALS";
    default:
      return error || !response.ok || response.status >= 400 ? "UNAVAILABLE" : "success";
  }
}

export function getAuthStepUrl(locale: string, step: "verify" | "enroll" | "sign-in", callbackUrl: string) {
  const query = new URLSearchParams({ callbackUrl });
  return `/${locale}/auth/${step}?${query}`;
}
