"use client";

import { CircleAlert, CircleCheckBig } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableRow } from "@/components/ui/table";
import type { UploadParseError } from "@/components/upload/UploadPanel";
import { cn } from "@/lib/utils";
import type { ConflictRow } from "./model";

type ConflictsPanelProps = {
  active: boolean;
  uploading: boolean;
  hasLiveFiles: boolean;
  uploadClicked: boolean;
  effectiveUploadCount: number;
  uploadHasErrors: boolean;
  showParseErrors: boolean;
  visibleParseErrors: UploadParseError[];
  selectedTemplateId: number | null;
  selectedTemplateName: string | null;
  statsLoading: boolean;
  statsError: boolean;
  conflictRows: ConflictRow[];
  hasShortage: boolean;
  hasExcess: boolean;
  onUploadClick: () => void;
};

export function ConflictsPanel({
  active,
  uploading,
  hasLiveFiles,
  uploadClicked,
  effectiveUploadCount,
  uploadHasErrors,
  showParseErrors,
  visibleParseErrors,
  selectedTemplateId,
  selectedTemplateName,
  statsLoading,
  statsError,
  conflictRows,
  hasShortage,
  hasExcess,
  onUploadClick,
}: ConflictsPanelProps) {
  const t = useTranslations();
  const f = useFormatter();
  const totalNeededCount = conflictRows.reduce((sum, row) => sum + row.needed, 0);

  return (
    <div className={cn(active ? "" : "hidden")} aria-hidden={!active}>
      <div className="grid gap-3">
        <div className="mt-2 flex flex-wrap items-center justify-start gap-2 sm:justify-end">
          <Button type="button" variant="default" onClick={onUploadClick} disabled={uploading || !hasLiveFiles}>
            {uploading ? t("uploading") : t("uploadAction")}
          </Button>
          {uploadClicked &&
            effectiveUploadCount > 0 &&
            (uploadHasErrors ? (
              <CircleAlert className="size-5 text-amber-600" aria-hidden />
            ) : (
              <CircleCheckBig className="size-5 text-emerald-500" aria-hidden />
            ))}
          {!hasLiveFiles && !uploadClicked && (
            <span className="text-xs text-muted-foreground">{t("scanwordsConflictsNoFiles")}</span>
          )}
        </div>

        {showParseErrors && (
          <div className="scanwords-parse-error-panel rounded-md border p-2">
            <div className="text-xs font-medium">{t("scanwordsConflictsParseErrorsTitle")}</div>
            <ul className="mt-1 grid gap-1 text-xs">
              {visibleParseErrors.map((err) => (
                <li key={err.key}>{t("scanwordsConflictsParseErrorsItem", { name: err.name, reason: err.reason })}</li>
              ))}
            </ul>
          </div>
        )}

        {!selectedTemplateId ? (
          <p className="text-sm text-muted-foreground">{t("scanwordsConflictsHint")}</p>
        ) : (
          <>
            {statsLoading && <p className="text-xs text-muted-foreground">{t("templateStatsLoading")}</p>}
            {!statsLoading && statsError && <p className="text-xs text-destructive">{t("templateStatsError")}</p>}
            {!statsLoading && !statsError && (
              <>
                {selectedTemplateName && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{t("scanwordsConflictsTemplate")}</span>
                    <Badge variant="outline">{selectedTemplateName}</Badge>
                  </div>
                )}
                <div className="text-xs text-muted-foreground">
                  {t("scanwordsConflictsNeededTotal", { count: f.number(totalNeededCount) })}
                </div>
                {conflictRows.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("noData")}</p>
                ) : (
                  <div className="grid gap-2">
                    <ul className="grid gap-2 sm:hidden">
                      {conflictRows.map((row) => {
                        const shortage = row.available < row.needed;
                        const excess = row.available > row.needed && (row.available - row.needed) / row.needed < 0.2;
                        const countClass = shortage
                          ? "text-destructive"
                          : excess
                            ? "text-amber-600"
                            : "text-muted-foreground";
                        return (
                          <li key={`mobile-${row.length}`} className="rounded-md border bg-background/70 p-3 text-xs">
                            <div className="font-medium">
                              {t("scanwordsConflictsLengthLabel", { length: row.length })}
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-3">
                              <span className="text-muted-foreground">{t("scanwordsConflictsNeededAll")}</span>
                              <span className="tabular-nums">{f.number(row.needed)}</span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-3">
                              <span className="text-muted-foreground">{t("scanwordsConflictsDictionaryLine")}</span>
                              <span className={cn("tabular-nums", countClass)}>{f.number(row.available)}</span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    <Table containerClassName="hidden sm:block" className="text-xs">
                      <TableBody>
                        <TableRow className="border-0 hover:bg-transparent">
                          <TableHead scope="row" className="h-auto p-0 pr-3 text-muted-foreground">
                            {t("scanwordsConflictsNeededAll")}
                          </TableHead>
                          {conflictRows.map((row) => (
                            <TableCell key={`needed-${row.length}`} className="px-2 py-0 tabular-nums">
                              <span className="text-muted-foreground">{row.length}:</span>{" "}
                              <span>{f.number(row.needed)}</span>
                            </TableCell>
                          ))}
                        </TableRow>
                        <TableRow className="border-0 hover:bg-transparent">
                          <TableHead scope="row" className="h-auto p-0 pr-3 text-muted-foreground">
                            {t("scanwordsConflictsDictionaryLine")}
                          </TableHead>
                          {conflictRows.map((row) => {
                            const shortage = row.available < row.needed;
                            const excess =
                              row.available > row.needed && (row.available - row.needed) / row.needed < 0.2;
                            const countClass = shortage
                              ? "text-destructive"
                              : excess
                                ? "text-amber-600"
                                : "text-muted-foreground";
                            return (
                              <TableCell key={`dict-${row.length}`} className="px-2 py-0 tabular-nums">
                                <span className="text-muted-foreground">{row.length}:</span>{" "}
                                <span className={countClass}>{f.number(row.available)}</span>
                              </TableCell>
                            );
                          })}
                        </TableRow>
                      </TableBody>
                    </Table>
                    {hasShortage && <p className="text-xs text-destructive">{t("scanwordsConflictsShortage")}</p>}
                    {hasExcess && <p className="text-xs text-amber-600">{t("scanwordsConflictsExcess")}</p>}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
