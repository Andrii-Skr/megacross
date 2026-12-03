import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { z } from "zod";
import { applyTagReport, definitionTagIdSchema, previewTagReport, tagReportSchema } from "../lib/definitionTagging";

const usage = `
Run from crossnext after applying the definition tag origin migration.

  pnpm exec tsx scripts/tag-dictionary.ts preview --out /tmp/tags-pilot.json --limit 200
  pnpm exec tsx scripts/tag-dictionary.ts preview --out /tmp/tags-01.json --limit 1000 --catalog /tmp/tags-pilot.json
  pnpm exec tsx scripts/tag-dictionary.ts apply --report /tmp/tags-01.json

For a large dictionary, save and review the preview in pages. Pass the previous
page's nextAfterId as --after-id to continue until nextAfterId is null.

Review suggestions in the JSON report. Keep the assignments you want to apply,
correct group names as needed, and set reviewed to true. For an unclear row,
provide the desired tags and set needsReview to false if you want to apply it.
`;

const args = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("preview"),
    out: z.string().min(1),
    limit: z.coerce.number().int().positive().optional(),
    "after-id": definitionTagIdSchema.optional(),
    catalog: z.string().min(1).optional(),
    report: z.undefined().optional(),
  }),
  z.object({
    mode: z.literal("apply"),
    report: z.string().min(1),
    out: z.undefined().optional(),
    limit: z.undefined().optional(),
    "after-id": z.undefined().optional(),
    catalog: z.undefined().optional(),
  }),
]);

async function readReviewedReport(file: string) {
  const parsed = tagReportSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error("Invalid dictionary tag report.");
  if (!parsed.data.reviewed) throw new Error("Review the tag report and set reviewed to true.");
  return parsed.data;
}

async function requireNewFile(file: string) {
  try {
    await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Error("Output already exists. Pick a new file.");
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      limit: { type: "string" },
      "after-id": { type: "string" },
      catalog: { type: "string" },
      report: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const parsed = args.safeParse({ mode: positionals[0], ...values });
  if (!parsed.success || positionals.length !== 1) throw new Error(`Invalid arguments.\n${usage}`);
  const options = parsed.data;

  config({ path: [".env.local", ".env"] });
  const { prisma } = await import("../lib/db");
  try {
    if (options.mode === "preview") {
      await requireNewFile(options.out);
      const reviewedCatalog = options.catalog ? await readReviewedReport(options.catalog) : undefined;
      await mkdir(dirname(options.out), { recursive: true });
      const report = await previewTagReport(prisma, {
        limit: options.limit,
        afterId: options["after-id"] ? BigInt(options["after-id"]) : undefined,
        reviewedCatalog,
      });
      await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      console.log(
        JSON.stringify({
          file: options.out,
          definitions: report.definitions.length,
          suggestions: report.definitions.reduce((count, row) => count + row.suggestedTags.length, 0),
          needsReview: report.definitions.filter((row) => row.needsReview).length,
          nextAfterId: report.nextAfterId,
        }),
      );
    } else {
      console.log(JSON.stringify(await applyTagReport(prisma, await readReviewedReport(options.report))));
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    console.error("Invalid JSON or unexpected response format.");
  } else {
    console.error(error instanceof Error ? error.message : "Dictionary tag command failed.");
  }
  process.exitCode = 1;
});
