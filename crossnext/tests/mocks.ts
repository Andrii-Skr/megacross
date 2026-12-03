import { vi } from "vitest";

// next-auth
export const getServerSession = vi.fn();
vi.mock("next-auth", () => ({ getServerSession }));
getServerSession.mockResolvedValue(null);

// Avoid pulling real auth providers/env from the app
vi.mock("@/auth", () => ({ authOptions: {} as unknown }));

// Prisma client mock — extend per test as needed
export const prisma = {
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  $executeRawUnsafe: vi.fn(),
  roleDb: { findUnique: vi.fn() },
  tag: {
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  pendingWords: {
    count: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  pendingDescriptions: {
    count: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    findFirst: vi.fn().mockResolvedValue(null),
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  word_v: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  opred_v: {
    count: vi.fn(),
    update: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    groupBy: vi.fn(),
    updateMany: vi.fn(),
  },
  opredTag: {
    findMany: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  dictionaryFilterTemplate: {
    create: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  scanwordFillReviewDraft: {
    findUnique: vi.fn(),
    deleteMany: vi.fn(),
    update: vi.fn(),
    upsert: vi.fn(),
  },
  scanwordWordImage: {
    update: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  scanwordDefinitionImage: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
  },
  issue: {
    count: vi.fn(),
    findFirst: vi.fn(),
  },
  scanwordFillJob: {
    findFirst: vi.fn(),
  },
  scanwordTemplateGenerationJob: {
    findFirst: vi.fn(),
  },
  language: {
    findUnique: vi.fn(),
  },
};

vi.mock("@/lib/db", () => ({ prisma }));

export function setAuthed(user: { id?: string; role?: string } | null) {
  const payload = user
    ? ({
        role: "ADMIN",
        ...user,
      } as unknown)
    : null;
  getServerSession.mockResolvedValue(payload ? ({ user: payload } as unknown) : null);
}

export function resetMocks() {
  getServerSession.mockReset();
  // default to authed admin unless tests override
  setAuthed({ id: "1" });
  for (const k of Object.keys(prisma) as (keyof typeof prisma)[]) {
    const entry = prisma[k] as Record<string, unknown> & {
      mockReset?: () => void;
    };
    if (typeof entry?.mockReset === "function") {
      entry.mockReset();
      continue;
    }
    for (const m of Object.keys(entry)) {
      const candidate = entry[m] as { mockReset?: () => void };
      if (typeof candidate?.mockReset === "function") {
        candidate.mockReset();
      }
    }
  }
  const adminPermissions = [
    "admin:access",
    "pending:review",
    "dictionary:write",
    "tags:admin",
    "tags:write",
    "stats:admin",
  ];
  const permissionsByRole: Record<string, string[]> = {
    ADMIN: adminPermissions,
    CHIEF_EDITOR_PLUS: adminPermissions,
    CHIEF_EDITOR: adminPermissions,
    EDITOR: ["dictionary:write", "tags:write"],
    MANAGER: ["pending:review"],
    USER: [],
  };
  prisma.roleDb.findUnique.mockImplementation(async ({ where }: { where: { code: string } }) => ({
    permissions: (permissionsByRole[where.code] ?? []).map((code) => ({ permission: { code } })),
  }));
  prisma.scanwordWordImage.findMany.mockResolvedValue([]);
  prisma.scanwordDefinitionImage.findMany.mockResolvedValue([]);
}
