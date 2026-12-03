// @vitest-environment node
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { NextRequest } from "next/server";
import type { NextAuthOptions } from "next-auth";
import { encode } from "next-auth/jwt";
import { expect, it, vi } from "vitest";
import { prisma } from "../mocks";

vi.unmock("@/auth");

const requireFromTest = createRequire(import.meta.url);
const nextAuthPath = dirname(requireFromTest.resolve("next-auth"));
const { AuthHandler } = requireFromTest(resolve(nextAuthPath, "core/index.js"));
const { toResponse } = requireFromTest(resolve(nextAuthPath, "next/utils.js"));

// Use NextAuth's actual session handling without booting the App Router.
vi.mock("next-auth", () => ({
  default: (options: NextAuthOptions) => async (request: NextRequest) =>
    toResponse(await AuthHandler({ req: request, options })),
}));
vi.mock("next-intl/middleware", () => ({ default: () => () => null }));

const user = { is_deleted: false, role: { code: "EDITOR" }, security: null };
const policy = { mode: "OPTIONAL", generation: 0, requiredGeneration: 0, optionalGeneration: 0 };

async function fixture() {
  const { authOptions } = await import("@/auth");
  Object.assign(prisma, {
    user: { findUnique: async () => user },
    twoFactorPolicy: { findUnique: async () => policy },
  });
  prisma.$transaction.mockReset();
  const name = authOptions.cookies?.sessionToken?.name ?? "";
  const secret = authOptions.secret ?? "";
  const token = await encode({
    secret,
    token: { id: "27", role: "EDITOR", sessionVersion: 0, policyGeneration: 0, assurance: "password" },
  });
  return (path: string) => new NextRequest(`http://localhost:3000${path}`, { headers: { cookie: `${name}=${token}` } });
}

it("keeps the session cookie during an outage and clears it when the account is revoked", async () => {
  const request = await fixture();
  const { GET } = await import("@/app/api/auth/[...nextauth]/route");
  const context = { params: Promise.resolve({ nextauth: ["session"] }) };
  const read = () => GET(request("/api/auth/session"), context);

  prisma.$transaction.mockRejectedValueOnce(new Error("database unavailable"));
  const unavailable = await read();
  expect(unavailable.status).toBe(503);
  expect(unavailable.headers.get("set-cookie")).toBeNull();
  expect(unavailable.headers.get("cache-control")).toBe("private, no-store");

  prisma.$transaction.mockResolvedValueOnce([user, policy]);
  const recovered = await read();
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toMatchObject({ user: { id: "27", role: "EDITOR" } });

  prisma.$transaction.mockResolvedValueOnce([{ ...user, is_deleted: true }, policy]);
  const revoked = await read();
  expect(await revoked.json()).toEqual({});
  expect(revoked.headers.get("set-cookie")).toMatch(/crossnext\.session-token=; Max-Age=0/);
});

it("fails closed without clearing a valid cookie in the proxy and status route", async () => {
  const request = await fixture();
  const { proxy } = await import("@/proxy");
  const { GET } = await import("@/app/api/auth/status/route");
  prisma.$transaction.mockRejectedValue(new Error("database unavailable"));

  for (const response of [await proxy(request("/ru/admin")), await GET(request("/api/auth/status"))]) {
    expect(response.status).toBe(503);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("location")).toBeNull();
  }

  prisma.$transaction.mockResolvedValue([user, policy]);
  expect((await proxy(request("/ru/admin"))).headers.get("x-middleware-next")).toBe("1");
  expect((await GET(request("/api/auth/status"))).status).toBe(200);
});
