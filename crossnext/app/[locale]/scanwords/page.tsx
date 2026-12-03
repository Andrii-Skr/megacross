import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ScanwordsClient } from "@/components/scanwords/ScanwordsClient";
import { hasPermissionAsync, Permissions } from "@/lib/authz";
import { prisma } from "@/lib/prisma";
import { requirePageSession } from "@/lib/requirePageSession";
import { isScanwordist } from "@/lib/roles";
import { canAccessScanwordWorkspace, scanwordIssueScope } from "@/lib/scanwordAccess";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslations();
  return { title: t("scanwords") };
}

export default async function ScanwordsPage() {
  const session = await requirePageSession("/scanwords");
  if (!(await canAccessScanwordWorkspace(session.user.role))) notFound();
  const isScanwordAuthor = isScanwordist(session.user.role);
  const isEditionAdmin = !isScanwordAuthor;
  const [editions, canWriteDictionary] = await Promise.all([
    prisma.edition.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: "desc" },
      include: {
        issues: {
          where: { ...scanwordIssueScope(session.user), deletedAt: null },
          orderBy: { createdAt: "desc" },
          include: { issueNumber: { select: { label: true } } },
        },
      },
    }),
    isEditionAdmin && hasPermissionAsync(session.user.role, Permissions.DictionaryWrite),
  ]);

  const mapped = editions.map((edition) => ({
    id: edition.id,
    code: edition.code,
    name: edition.name,
    hidden: edition.hidden,
    issues: edition.issues.map((issue) => ({
      id: String(issue.id),
      label: issue.issueNumber.label,
      filterTemplateId: issue.filterTemplateId,
      hidden: issue.hidden,
    })),
  }));

  return (
    <ScanwordsClient
      key={`${session.user.id}:${session.user.role}`}
      editions={mapped}
      canManageEditions={isEditionAdmin}
      canCreateVectors={isEditionAdmin}
      canWriteDictionary={canWriteDictionary}
      canManageReviewImages={isScanwordAuthor || canWriteDictionary}
      selectionStorageKey={`scanwords:workspaceSelection:${session.user.id}`}
    />
  );
}
