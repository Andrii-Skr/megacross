import "server-only";

import { PrismaAdapter } from "@next-auth/prisma-adapter";
import type { NextAuthOptions } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { sessionCookieName, useSecureCookies } from "@/lib/authCookies";
import { decodeValidatedSession } from "@/lib/authSession";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { completeLogin, exchangeEnrollment, loginPassword } from "@/lib/two-factor";
import {
  clearChallengeCookie,
  LOGIN_CHALLENGE_TTL,
  readChallengeCookie,
  securityContext,
  writeChallengeCookie,
} from "@/lib/two-factor/http";

const passwordInput = z.object({ login: z.string().trim().min(1).max(255), password: z.string().min(1).max(1024) });
const factorInput = z.object({ method: z.enum(["totp", "recovery"]), code: z.string().min(1).max(128) });
const credentialsErrors: Readonly<Record<string, string>> = {
  CHALLENGE_EXPIRED: "ChallengeExpired",
  INVALID_FACTOR: "InvalidFactor",
  RATE_LIMITED: "RateLimited",
  UNAVAILABLE: "AuthUnavailable",
};

async function authenticate(credentials: Record<string, unknown>, headers: Headers) {
  const challenge = await readChallengeCookie();
  const context = securityContext(headers);
  switch (credentials.step) {
    case "verify": {
      const input = factorInput.safeParse(credentials);
      if (!input.success) return { type: "error", code: "INVALID_FACTOR" } as const;
      if (!challenge) return { type: "error", code: "CHALLENGE_EXPIRED" } as const;
      return completeLogin(challenge, input.data.method, input.data.code, context);
    }
    case "exchange":
      if (!challenge) return { type: "error", code: "CHALLENGE_EXPIRED" } as const;
      return exchangeEnrollment(challenge, context);
    case undefined:
    case "password": {
      const input = passwordInput.safeParse({
        login: credentials.login ?? credentials.email,
        password: credentials.password,
      });
      if (!input.success) return { type: "error", code: "INVALID_CREDENTIALS" } as const;
      return loginPassword(input.data.login, input.data.password, context, challenge);
    }
    default:
      return { type: "error", code: "INVALID_CREDENTIALS" } as const;
  }
}

export const authOptions: NextAuthOptions = {
  adapter: PrismaAdapter(prisma),
  useSecureCookies,
  cookies: {
    sessionToken: {
      name: sessionCookieName,
      options: { httpOnly: true, sameSite: "lax", path: "/", secure: useSecureCookies },
    },
  },
  session: { strategy: "jwt", maxAge: 60 * 60 * 24, updateAge: 60 * 60 * 8 },
  jwt: { maxAge: 60 * 60 * 24, decode: decodeValidatedSession },
  secret: env.NEXTAUTH_SECRET,
  providers: [
    Credentials({
      name: "Credentials",
      credentials: {
        login: { label: "Login", type: "text" },
        password: { label: "Password", type: "password" },
        step: { type: "hidden" },
        method: { type: "hidden" },
        code: { type: "text" },
      },
      async authorize(credentials: Record<string, unknown> | undefined, request) {
        if (!credentials) return null;
        let result: Awaited<ReturnType<typeof authenticate>>;
        try {
          result = await authenticate(credentials, new Headers(request.headers));
          if (result.type === "challenge") await writeChallengeCookie(result.token, LOGIN_CHALLENGE_TTL);
          if (result.type === "user" || (result.type === "error" && result.code === "CHALLENGE_EXPIRED")) {
            await clearChallengeCookie();
          }
        } catch {
          console.error("Credentials verification unavailable");
          throw new Error("AuthUnavailable");
        }

        // NextAuth reflects these fixed codes in its error URL and never mints a JWT for them.
        if (result.type === "challenge")
          throw new Error(result.purpose === "verify" ? "TwoFactorVerify" : "TwoFactorEnroll");
        if (result.type === "user") return result.user;
        const error = credentialsErrors[result.code];
        if (error) throw new Error(error);
        return null;
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.sessionVersion = user.sessionVersion;
        token.policyGeneration = user.policyGeneration;
        token.assurance = user.assurance;
      }
      return token;
    },
    async session({ session, token }) {
      session.user.id = typeof token.id === "string" ? token.id : undefined;
      session.user.role = typeof token.role === "string" ? token.role : undefined;
      return session;
    },
  },
  logger: {
    error(code) {
      // Revoked tokens are a normal outcome. NextAuth clears their cookie on the session route.
      if (code !== "JWT_SESSION_ERROR") console.error("NextAuth error", code);
    },
  },
  pages: { signIn: "/auth/sign-in" },
};
