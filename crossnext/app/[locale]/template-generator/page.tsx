import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ensureAdminAccess } from "@/app/actions/admin";
import { IssueTemplateGeneratorClient } from "@/components/template-generator/IssueTemplateGeneratorClient";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations("templateGenerator");
  return { title: t("title") };
}

export default async function TemplateGeneratorPage() {
  const session = await ensureAdminAccess();
  if (session?.user?.role !== "ADMIN") notFound();
  const [filters, editions] = await Promise.all([
    prisma.dictionaryFilterTemplate.findMany({
      where: { is_deleted: false, language: "ru" },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.edition.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        code: true,
        name: true,
        issues: {
          where: { deletedAt: null },
          select: { id: true, issueNumber: { select: { label: true } } },
          orderBy: { createdAt: "desc" },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  return (
    <IssueTemplateGeneratorClient
      filters={filters.map((item) => ({ id: String(item.id), name: item.name }))}
      editions={editions.map((edition) => ({
        id: edition.id,
        name: edition.name || edition.code,
        issues: edition.issues.map((issue) => ({
          id: String(issue.id),
          name: issue.issueNumber.label,
        })),
      }))}
    />
  );
}
