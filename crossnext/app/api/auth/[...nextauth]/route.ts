import type { NextRequest } from "next/server";
import NextAuth from "next-auth";
import { authOptions } from "@/auth";
import {
  SessionValidationUnavailableError,
  sessionUnavailableResponse,
  withSessionValidation,
} from "@/lib/authSession";

const handler = NextAuth(authOptions);

async function handleAuth(request: NextRequest, context: { params: Promise<{ nextauth: string[] }> }) {
  const { nextauth } = await context.params;
  if (nextauth[0] !== "session") return handler(request, context);

  try {
    return await withSessionValidation(() => handler(request, context));
  } catch (error) {
    if (error instanceof SessionValidationUnavailableError) return sessionUnavailableResponse();
    throw error;
  }
}

export { handleAuth as GET, handleAuth as POST };
