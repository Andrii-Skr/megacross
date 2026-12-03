import { NextResponse } from "next/server";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { getNumericUserId } from "@/lib/user";
import { type ApiHandler, type ApiRouteOptions, apiRoute } from "@/utils/appRoute";

export function templateJobRoute<Body, Params extends { jobId: string }>(
  handler: ApiHandler<Body, Params>,
  schema?: ApiRouteOptions<Body>["schema"],
) {
  return apiRoute<Body, Params>(
    async (req, body, params, user) => {
      if (!/^\d{1,19}$/u.test(params.jobId)) {
        return NextResponse.json({ error: "Invalid job ID" }, { status: 400 });
      }
      const id = BigInt(params.jobId);
      if (id < 1n || id > 9_223_372_036_854_775_807n) {
        return NextResponse.json({ error: "Invalid job ID" }, { status: 400 });
      }

      const userId = getNumericUserId(user);
      if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

      const job = await prisma.scanwordTemplateGenerationJob.findFirst({
        where: { id, userId, expiresAt: { gt: new Date() } },
        select: { id: true },
      });
      if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });

      return handler(req, body, params, user);
    },
    { schema, roles: ["ADMIN"], permissions: [Permissions.AdminAccess] },
  );
}
