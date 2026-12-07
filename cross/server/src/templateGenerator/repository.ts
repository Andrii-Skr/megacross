import type { IssueGenerationRequest } from "@megacross/cross-format/issue-templates";
import { Prisma, type PrismaClient } from "../db/prisma";
import type { Grid } from "../types";
import type { TemplateGenerationRequest, TemplateMetrics } from "./types";

export type TemplateGenerationStatus = "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";
export type IssuePageStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "skipped";
export type IssueJobPage = {
  pageKey: string;
  pageFrom: number;
  pageTo: number;
  status: IssuePageStatus;
  attempts: number;
  rngPosition: number;
  retry: number;
  error: string | null;
};
export type IssueJobState = { startedAt: number; pages: IssueJobPage[] };
type TemplateJobDb = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;
export type TemplateGenerationJobRow<Parameters = TemplateGenerationRequest> = {
  id: bigint;
  userId: number | null;
  status: TemplateGenerationStatus;
  phase: string;
  progress: number;
  requestedCount: number;
  acceptedCount: number;
  attempts: number;
  parameters: Parameters;
  issueState?: IssueJobState | null;
  seed: string;
  rngPosition: bigint;
  dictionaryCounts: Record<string, number> | null;
  targetDistribution: Record<string, number> | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
};
export type StoredTemplateJob = TemplateGenerationJobRow<TemplateGenerationRequest | IssueGenerationRequest>;
export type IssueResultPage = { pageKey: string; pageFrom: number; pageTo: number; source: boolean };
export type TemplateJobPatch = Partial<
  Pick<StoredTemplateJob, "status" | "phase" | "progress" | "acceptedCount" | "attempts" | "rngPosition" | "error" | "issueState">
> & {
  dictionaryCounts?: Record<number, number>;
  targetDistribution?: Record<number, number>;
};

export type TemplateGenerationResultRow = {
  id: bigint;
  jobId: bigint;
  ordinal: number;
  fshBytes: Uint8Array;
  grid: Grid;
  metrics: TemplateMetrics & { issuePage?: IssueResultPage };
  fingerprint: string;
  createdAt: Date;
};

export async function cleanupExpiredTemplateJobs(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`DELETE FROM scanword_template_generation_jobs WHERE "expiresAt" <= now()`);
}

export async function createTemplateJob(
  prisma: PrismaClient,
  userId: number | null,
  request: TemplateGenerationRequest,
  seed: string,
  expiresAt: Date,
): Promise<TemplateGenerationJobRow | null> {
  const json = JSON.stringify(request);
  const rows = await prisma.$queryRaw<TemplateGenerationJobRow[]>(Prisma.sql`
    INSERT INTO scanword_template_generation_jobs ("userId", status, phase, "requestedCount", parameters, seed, "expiresAt")
    VALUES (${userId}, 'queued', 'queued', ${request.resultCount}, ${json}::jsonb, ${seed}, ${expiresAt})
    ON CONFLICT ((1)) WHERE status IN ('queued', 'running') DO NOTHING
    RETURNING *
  `);
  return rows[0] ?? null;
}

export async function createIssueTemplateJob(
  prisma: PrismaClient,
  userId: number,
  request: IssueGenerationRequest,
  seed: string,
  issueState: IssueJobState,
  expiresAt: Date,
): Promise<StoredTemplateJob | null> {
  const requestedCount = issueState.pages.filter(({ status }) => status !== "skipped").length;
  const rows = await prisma.$queryRaw<StoredTemplateJob[]>(Prisma.sql`
    INSERT INTO scanword_template_generation_jobs ("userId", status, phase, "requestedCount", parameters, seed, "issueState", "expiresAt")
    VALUES (${userId}, 'queued', 'queued', ${requestedCount}, ${JSON.stringify(request)}::jsonb, ${seed}, ${JSON.stringify(issueState)}::jsonb, ${expiresAt})
    ON CONFLICT ((1)) WHERE status IN ('queued', 'running') DO NOTHING
    RETURNING *
  `);
  return rows[0] ?? null;
}

export async function getTemplateJob(prisma: TemplateJobDb, id: bigint, lock = false): Promise<StoredTemplateJob | null> {
  const rows = await prisma.$queryRaw<StoredTemplateJob[]>(Prisma.sql`
    SELECT * FROM scanword_template_generation_jobs WHERE id = ${id} LIMIT 1 ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
  `);
  return rows[0] ?? null;
}

export async function getTemplateJobForRun(prisma: PrismaClient, id: bigint): Promise<(StoredTemplateJob & { ageMs: number }) | null> {
  // The timestamp column stores the database session's wall time. Compute its age there.
  const rows = await prisma.$queryRaw<Array<StoredTemplateJob & { ageMs: number }>>(Prisma.sql`
    SELECT *, GREATEST(0, EXTRACT(EPOCH FROM (now() - ("createdAt" AT TIME ZONE current_setting('TimeZone')))) * 1000)::float8 AS "ageMs"
    FROM scanword_template_generation_jobs WHERE id = ${id} LIMIT 1
  `);
  return rows[0] ?? null;
}

export async function getLatestTemplateJobForUser(
  prisma: PrismaClient,
  userId: number,
  kind: "issue" | "legacy" = "legacy",
): Promise<StoredTemplateJob | null> {
  const rows = await prisma.$queryRaw<StoredTemplateJob[]>(Prisma.sql`
    SELECT * FROM scanword_template_generation_jobs
    WHERE "userId" = ${userId} AND "expiresAt" > now()
      AND (parameters ? 'layout') = ${kind === "issue"}
    ORDER BY CASE WHEN status IN ('queued', 'running') THEN 0 ELSE 1 END, "createdAt" DESC, id DESC
    LIMIT 1
  `);
  return rows[0] ?? null;
}

export async function listRecoverableTemplateJobs(prisma: PrismaClient): Promise<StoredTemplateJob[]> {
  return prisma.$queryRaw<StoredTemplateJob[]>(Prisma.sql`
    UPDATE scanword_template_generation_jobs SET status = 'queued', phase = 'queued', "updatedAt" = now()
    WHERE status IN ('queued', 'running') AND "expiresAt" > now()
    RETURNING *
  `);
}

export async function patchTemplateJob(
  prisma: TemplateJobDb,
  id: bigint,
  patch: TemplateJobPatch,
): Promise<boolean> {
  const updated = await prisma.$executeRaw(Prisma.sql`
    UPDATE scanword_template_generation_jobs SET
      status = CASE WHEN ${patch.status !== undefined} THEN ${patch.status ?? null} ELSE status END,
      phase = CASE WHEN ${patch.phase !== undefined} THEN ${patch.phase ?? null} ELSE phase END,
      progress = CASE WHEN ${patch.progress !== undefined} THEN ${patch.progress ?? 0} ELSE progress END,
      "acceptedCount" = CASE WHEN ${patch.acceptedCount !== undefined} THEN ${patch.acceptedCount ?? 0} ELSE "acceptedCount" END,
      attempts = CASE WHEN ${patch.attempts !== undefined} THEN ${patch.attempts ?? 0} ELSE attempts END,
      "rngPosition" = CASE WHEN ${patch.rngPosition !== undefined} THEN ${patch.rngPosition ?? 0} ELSE "rngPosition" END,
      error = CASE WHEN ${patch.error !== undefined} THEN ${patch.error ?? null} ELSE error END,
      "dictionaryCounts" = CASE WHEN ${patch.dictionaryCounts !== undefined} THEN ${JSON.stringify(patch.dictionaryCounts ?? {})}::jsonb ELSE "dictionaryCounts" END,
      "targetDistribution" = CASE WHEN ${patch.targetDistribution !== undefined} THEN ${JSON.stringify(patch.targetDistribution ?? {})}::jsonb ELSE "targetDistribution" END,
      "issueState" = CASE WHEN ${patch.issueState !== undefined} THEN ${JSON.stringify(patch.issueState ?? null)}::jsonb ELSE "issueState" END,
      "updatedAt" = now()
    WHERE id = ${id} AND status IN ('queued', 'running')
  `);
  return updated > 0;
}

export async function persistIssueTemplateRetry(
  prisma: PrismaClient,
  job: StoredTemplateJob,
  request: IssueGenerationRequest,
  issueState: IssueJobState,
  progress: number,
  expiresAt: Date,
): Promise<StoredTemplateJob | null> {
  const requestedCount = issueState.pages.filter(({ status }) => status !== "skipped").length;
  const acceptedCount = issueState.pages.filter(({ status }) => status === "completed").length;
  const attempts = issueState.pages.reduce((total, page) => total + page.attempts, 0);
  const pending = issueState.pages.some(({ status }) => status === "queued");
  const status = pending ? "queued" : acceptedCount === 0 ? "failed" : acceptedCount === requestedCount ? "completed" : "partial";
  const rows = await prisma.$queryRaw<StoredTemplateJob[]>(Prisma.sql`
    UPDATE scanword_template_generation_jobs
    SET status = ${status}, phase = ${status}, progress = ${pending ? progress : 100}, error = NULL,
      "requestedCount" = ${requestedCount}, "acceptedCount" = ${acceptedCount}, attempts = ${attempts},
      parameters = ${JSON.stringify(request)}::jsonb, "issueState" = ${JSON.stringify(issueState)}::jsonb,
      "expiresAt" = ${expiresAt}, "updatedAt" = now()
    WHERE id = ${job.id} AND "expiresAt" > now() AND "updatedAt" = ${job.updatedAt}
      AND status IN ('failed', 'partial', 'cancelled')
      AND "issueState" = ${JSON.stringify(job.issueState)}::jsonb
      AND (${!pending} OR NOT EXISTS (SELECT 1 FROM scanword_template_generation_jobs WHERE status IN ('queued', 'running')))
    RETURNING *
  `);
  return rows[0] ?? null;
}

export async function insertTemplateResult(
  prisma: PrismaClient,
  jobId: bigint,
  ordinal: number,
  fshBytes: Uint8Array,
  grid: Grid,
  metrics: TemplateGenerationResultRow["metrics"],
  fingerprint: string,
): Promise<boolean> {
  const inserted = await prisma.$executeRaw(Prisma.sql`
    WITH active_job AS (
      SELECT id FROM scanword_template_generation_jobs
      WHERE id = ${jobId} AND status = 'running' FOR UPDATE
    )
    INSERT INTO scanword_template_generation_results ("jobId", ordinal, "fshBytes", grid, metrics, fingerprint)
    SELECT id, ${ordinal}, ${Buffer.from(fshBytes)}, ${JSON.stringify(grid)}::jsonb, ${JSON.stringify(metrics)}::jsonb, ${fingerprint} FROM active_job
    ON CONFLICT DO NOTHING
  `);
  return inserted > 0;
}

export async function listTemplateResults(
  prisma: PrismaClient,
  jobId: bigint,
  page: number,
  pageSize: number,
): Promise<{ items: TemplateGenerationResultRow[]; total: number }> {
  const offset = (page - 1) * pageSize;
  const [items, counts] = await Promise.all([
    prisma.$queryRaw<TemplateGenerationResultRow[]>(Prisma.sql`
      SELECT id, "jobId", ordinal, grid, metrics, fingerprint, "createdAt" FROM scanword_template_generation_results
      WHERE "jobId" = ${jobId} ORDER BY ordinal LIMIT ${pageSize} OFFSET ${offset}
    `),
    prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`SELECT count(*)::bigint AS count FROM scanword_template_generation_results WHERE "jobId" = ${jobId}`),
  ]);
  return { items, total: Number(counts[0]?.count ?? 0) };
}

export async function getTemplateResult(prisma: PrismaClient, jobId: bigint, resultId: bigint): Promise<TemplateGenerationResultRow | null> {
  const rows = await prisma.$queryRaw<TemplateGenerationResultRow[]>(Prisma.sql`
    SELECT * FROM scanword_template_generation_results WHERE id = ${resultId} AND "jobId" = ${jobId} LIMIT 1
  `);
  return rows[0] ?? null;
}

export async function getTemplateResultsByIds(prisma: TemplateJobDb, jobId: bigint, ids?: bigint[]): Promise<TemplateGenerationResultRow[]> {
  if (ids && !ids.length) return [];
  return ids
    ? prisma.$queryRaw<TemplateGenerationResultRow[]>(Prisma.sql`
        SELECT * FROM scanword_template_generation_results WHERE "jobId" = ${jobId} AND id IN (${Prisma.join(ids)}) ORDER BY ordinal
      `)
    : prisma.$queryRaw<TemplateGenerationResultRow[]>(Prisma.sql`
        SELECT * FROM scanword_template_generation_results WHERE "jobId" = ${jobId} ORDER BY ordinal
      `);
}
