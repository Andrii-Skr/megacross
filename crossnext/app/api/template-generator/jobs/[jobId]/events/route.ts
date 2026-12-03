import { NextResponse } from "next/server";
import { authenticatedStream } from "@/lib/authenticatedStream";
import { hasPermissionAsync, Permissions } from "@/lib/authz";
import { fetchCrossTemplate } from "@/lib/templateGeneratorProxy";
import { templateJobRoute } from "@/lib/templateJobRoute";

type Params = { jobId: string };
export const GET = templateJobRoute<unknown, Params>(async (req, _body, { jobId }) => {
  const upstream = await fetchCrossTemplate(`/api/template-generator/jobs/${encodeURIComponent(jobId)}/events`, {
    headers: { accept: "text/event-stream" },
    signal: req.signal,
  });
  const body =
    upstream.ok && upstream.body
      ? authenticatedStream(
          upstream.body,
          req,
          (role) => role === "ADMIN" && hasPermissionAsync(role, Permissions.AdminAccess),
        )
      : upstream.body;
  return new NextResponse(body, {
    status: upstream.status,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "private, no-store, no-transform",
      connection: "keep-alive",
    },
  });
});
