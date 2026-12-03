import type { DefaultSession } from "next-auth";
import type { Role } from "@prisma/client";

declare module "next-auth" {
  interface Session {
    user: {
      id?: string;
      role?: Role | string | null;
    } & DefaultSession["user"];
  }

  interface User {
    role?: Role | string | null;
    sessionVersion?: number;
    policyGeneration?: number;
    assurance?: "password" | "totp" | "recovery";
  }
}
