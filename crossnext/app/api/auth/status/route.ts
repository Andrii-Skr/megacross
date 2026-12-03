import { type NextRequest, NextResponse } from "next/server";
import {
  getValidatedSessionToken,
  SessionValidationUnavailableError,
  sessionUnavailableResponse,
} from "@/lib/authSession";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  let token: Awaited<ReturnType<typeof getValidatedSessionToken>>;
  try {
    token = await getValidatedSessionToken(request);
  } catch (error) {
    if (error instanceof SessionValidationUnavailableError) return sessionUnavailableResponse();
    throw error;
  }
  const headers = { "Cache-Control": "private, no-store" };
  if (!token) {
    return NextResponse.json(
      { success: false, message: "Unauthorized", errorCode: "UNAUTHORIZED" },
      { status: 401, headers },
    );
  }
  return NextResponse.json({ isDeleted: false, role: token.role }, { headers });
}
