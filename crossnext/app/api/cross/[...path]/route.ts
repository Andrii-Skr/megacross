import { type NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/auth";
import { authenticatedStream } from "@/lib/authenticatedStream";
import { isScanwordist } from "@/lib/roles";
import {
  canAccessScanwordIssue,
  canAccessScanwordJob,
  canAccessScanwordWorkspace,
  parseScanwordId,
} from "@/lib/scanwordAccess";
import { fetchCrossTemplate } from "@/lib/templateGeneratorProxy";

type Context = { params: Promise<{ path: string[] }> };

async function proxyFill(req: NextRequest, context: Context) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const user = session.user;
  if (!(await canAccessScanwordWorkspace(user.role))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const { path } = await context.params;
  const pathname = `/${path.join("/")}`;
  // Only expose the fill routes used by the workspace. Admin generator routes
  // keep their separate ADMIN-only entry points.
  const allowed =
    req.method === "GET"
      ? /^\/api\/fill\/(?:latest|\d+(?:\/(?:review|stream|archive))?)$/u.test(pathname)
      : /^\/api\/fill\/(?:start|\d+\/candidates)$/u.test(pathname);
  if (!allowed) return NextResponse.json({ error: "Not found" }, { status: 404 });

  try {
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.text() : undefined;
    const jobId = parseScanwordId(pathname.split("/")[3]);
    if (isScanwordist(user.role)) {
      if (pathname === "/api/fill/start" || pathname === "/api/fill/latest") {
        let rawIssueId: unknown;
        try {
          rawIssueId = body === undefined ? url.searchParams.get("issueId") : JSON.parse(body)?.issueId;
        } catch {
          return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
        }
        const issueId = parseScanwordId(rawIssueId);
        if (issueId === null) return NextResponse.json({ error: "Invalid issueId" }, { status: 400 });
        if (!(await canAccessScanwordIssue(user, issueId))) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
      } else if (jobId === null || !(await canAccessScanwordJob(user, jobId))) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const upstream = await fetchCrossTemplate(`${pathname}${url.search}`, {
      method: req.method,
      headers: req.method === "POST" ? { "content-type": "application/json" } : undefined,
      body,
      signal: req.signal,
    });
    const headers = new Headers();
    for (const name of ["content-type", "content-disposition", "cache-control"]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    const isStream = pathname.endsWith("/stream");
    if (isScanwordist(user.role)) headers.set("cache-control", "private, no-store");
    if (isStream) {
      headers.set("cache-control", "private, no-store, no-transform");
      headers.set("x-accel-buffering", "no");
    }
    const responseBody =
      isStream && jobId !== null && upstream.ok && upstream.body
        ? authenticatedStream(upstream.body, req, (role) => canAccessScanwordJob({ id: user.id, role }, jobId))
        : upstream.body;
    return new NextResponse(responseBody, { status: upstream.status, headers });
  } catch (error) {
    console.error("Fill proxy failed", error);
    return NextResponse.json({ error: "Fill service is unavailable" }, { status: 502 });
  }
}

export const GET = proxyFill;
export const POST = proxyFill;
