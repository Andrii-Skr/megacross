"use client";

import {
  ISSUE_PAGE_MAX,
  type IssuePlacement,
  type IssueTemplatePage,
  issuePageKey,
  issuePageNumbersValid,
  numbersFromIssueFileName,
} from "@megacross/cross-format/issue-templates";
import { FileUp, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useDropzone } from "react-dropzone";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { placeIssuePictures, readIssueFsh } from "./issueEditorModel";

type ImportFile = {
  id: string;
  name: string;
  from: string;
  to: string;
  page?: IssueTemplatePage;
  invalid?: boolean;
};

function getAssignment(file: ImportFile) {
  const from = Number(file.from);
  const to = Number(file.to || file.from);
  return issuePageNumbersValid({ pageFrom: from, pageTo: to }) ? { from, to } : null;
}

function assignedNumber(value: string): number {
  const number = Number(value);
  return issuePageNumbersValid({ pageFrom: number, pageTo: number }) ? number : Number.MAX_SAFE_INTEGER;
}

function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(parts.join(""));
}

export function IssueImportForm({
  existing,
  onImport,
}: {
  existing: readonly IssueTemplatePage[];
  onImport: (pages: IssueTemplatePage[]) => void;
}) {
  const t = useTranslations("issueTemplateGenerator");
  const dropTitleId = useId();
  const dropHintId = useId();
  const listId = useId();
  const placementId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const resetScroll = useRef(false);
  const importing = useRef(false);
  const [files, setFiles] = useState<ImportFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasRejectedFiles, setHasRejectedFiles] = useState(false);
  const [placement, setPlacement] = useState<IssuePlacement>("source");
  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    disabled: loading,
    noKeyboard: true,
    onDrop(selected) {
      if (importing.current) return;
      const accepted = selected.filter(({ name }) => /\.fsh$/i.test(name));
      setHasRejectedFiles(accepted.length !== selected.length);
      if (accepted.length) void addFiles(accepted);
    },
  });

  const assignments = files.map((file) => (file.invalid ? null : getAssignment(file)));
  const occupied = new Map<number, number>();
  const assign = (from: number, to: number) => {
    for (const number of from === to ? [from] : [from, to]) occupied.set(number, (occupied.get(number) ?? 0) + 1);
  };
  for (const { pageFrom, pageTo } of existing) assign(pageFrom, pageTo);
  for (const assignment of assignments) if (assignment) assign(assignment.from, assignment.to);
  const entries = files
    .map((file, index) => {
      const assignment = assignments[index];
      const error = file.invalid
        ? t("invalidFsh")
        : !assignment
          ? t("problem.pageNumber")
          : (occupied.get(assignment.from) ?? 0) > 1 || (occupied.get(assignment.to) ?? 0) > 1
            ? t("problem.pageOverlap")
            : null;
      return { file, assignment, error };
    })
    .sort(
      (left, right) =>
        Number(Boolean(right.error)) - Number(Boolean(left.error)) ||
        assignedNumber(left.file.from) - assignedNumber(right.file.from) ||
        left.file.name.localeCompare(right.file.name, undefined, { numeric: true }),
    );
  const errorCount = entries.filter(({ error }) => error).length;

  const scrollToTop = useCallback(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, []);

  useLayoutEffect(() => {
    if (files.length && resetScroll.current) {
      scrollToTop();
      resetScroll.current = false;
    }
  }, [files.length, scrollToTop]);

  async function addFiles(selected: File[]) {
    importing.current = true;
    setLoading(true);
    try {
      const imported = await Promise.all(
        selected.map(async (file): Promise<ImportFile> => {
          const numbers = numbersFromIssueFileName(file.name);
          const base = {
            id: crypto.randomUUID(),
            name: file.name,
            from: numbers ? String(numbers.pageFrom) : "",
            to: numbers && numbers.pageTo !== numbers.pageFrom ? String(numbers.pageTo) : "",
          };
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const { page } = readIssueFsh(bytes, file.name, encodeBase64(bytes));
            return { ...base, page };
          } catch {
            return { ...base, invalid: true };
          }
        }),
      );
      resetScroll.current = true;
      setFiles((previous) => [...previous, ...imported]);
    } finally {
      importing.current = false;
      setLoading(false);
    }
  }

  function submit() {
    const pages: IssueTemplatePage[] = [];
    const unchangedPlacement: string[] = [];
    for (const { file, assignment, error } of entries) {
      if (!file.page || !assignment || error) continue;
      const { from, to } = assignment;
      const page = { ...file.page, pageFrom: from, pageTo: to };
      const placed = page.mode === "generate" ? placeIssuePictures(page, placement) : page;
      if (!placed) unchangedPlacement.push(issuePageKey(page));
      pages.push(placed ?? page);
    }
    onImport(pages);
    if (unchangedPlacement.length > 0) {
      toast.warning(
        unchangedPlacement.length === 1
          ? t("placementFailedOnPage", { number: unchangedPlacement[0] })
          : t("placementFailedOnPages", { count: unchangedPlacement.length }),
      );
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <Input {...getInputProps({ accept: ".fsh" })} hidden className="hidden" />
      <Button
        {...getRootProps({ role: "button", "aria-labelledby": dropTitleId, "aria-describedby": dropHintId })}
        type="button"
        variant="outline"
        disabled={loading}
        className={cn(
          "h-auto min-h-36 w-full cursor-pointer flex-col gap-2 border-dashed px-4 py-5 whitespace-normal shadow-none sm:min-h-40",
          isDragActive && "border-primary bg-primary/5",
        )}
      >
        <FileUp className="size-5 text-primary" aria-hidden />
        <span id={dropTitleId}>{t("chooseFiles")}</span>
        <span id={dropHintId} className="text-center text-xs font-normal text-muted-foreground">
          {t("dropFilesHint")}
        </span>
      </Button>
      {hasRejectedFiles && (
        <p role="alert" className="shrink-0 text-sm text-destructive">
          {t("dropFilesInvalidType")}
        </p>
      )}
      {loading && <output className="shrink-0 text-sm text-muted-foreground">{t("loading")}</output>}
      {files.length > 0 && (
        <ul
          id={listId}
          ref={listRef}
          className="min-h-0 flex-1 divide-y overflow-y-auto overscroll-contain rounded-md border [overflow-anchor:none]"
        >
          {entries.map(({ file, error }) => (
            <li
              key={file.id}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 p-2.5 md:grid-cols-[minmax(9rem,1fr)_minmax(0,2fr)_auto] md:p-3",
                error && "bg-destructive/5",
              )}
            >
              <div className="min-w-0 self-center md:self-start">
                <p className="truncate text-sm font-medium" title={file.name}>
                  {file.name}
                </p>
                {file.page && (
                  <span className="block text-xs tabular-nums text-muted-foreground">
                    {file.page.cols}×{file.page.rows}
                  </span>
                )}
              </div>
              {!file.invalid && (
                <div className="col-span-2 grid grid-cols-2 items-end gap-2 md:col-span-1 md:col-start-2 md:row-start-1">
                  {(["from", "to"] as const).map((field) => (
                    <Label
                      key={field}
                      htmlFor={`${file.id}-${field}`}
                      className="grid gap-1 text-xs leading-normal font-normal text-muted-foreground"
                    >
                      {t(field === "from" ? "pageFrom" : "pageToOptional")}
                      <Input
                        id={`${file.id}-${field}`}
                        type="number"
                        min={1}
                        max={ISSUE_PAGE_MAX}
                        value={file[field]}
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? `${file.id}-error` : undefined}
                        onChange={(event) =>
                          setFiles((previous) =>
                            previous.map((entry) =>
                              entry.id === file.id ? { ...entry, [field]: event.target.value } : entry,
                            ),
                          )
                        }
                      />
                    </Label>
                  ))}
                </div>
              )}
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="col-start-2 row-start-1 size-8 justify-self-end md:col-start-3"
                aria-label={t("discardFile", { file: file.name })}
                onClick={() => setFiles((previous) => previous.filter(({ id }) => id !== file.id))}
              >
                <X />
              </Button>
              {(error || file.page?.mode === "source") && (
                <div className="col-span-2 space-y-1 md:col-start-2">
                  {error && (
                    <p id={`${file.id}-error`} className="text-xs text-destructive">
                      {error}
                    </p>
                  )}
                  {file.page?.mode === "source" && (
                    <p className="text-xs text-muted-foreground">{t("sourcePreserved")}</p>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-auto flex shrink-0 flex-wrap items-end gap-x-4 gap-y-2 border-t pt-3">
        {files.length > 0 && (
          <div className="grid min-w-44 flex-1 gap-1 sm:max-w-xs">
            <Label htmlFor={placementId} className="text-xs font-normal text-muted-foreground">
              {t("placement")}
            </Label>
            <Select value={placement} onValueChange={(value) => setPlacement(value as IssuePlacement)}>
              <SelectTrigger id={placementId} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["source", "corners", "random"] as const).map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {t(`placementMode.${mode}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {errorCount > 0 && (
            <Button
              type="button"
              variant="ghost"
              aria-controls={listId}
              className="text-destructive"
              onClick={scrollToTop}
            >
              {t("importErrorCount", { count: errorCount })}
            </Button>
          )}
          <Button type="button" disabled={loading || !files.length || errorCount > 0} onClick={submit}>
            {t("acceptImport")}
          </Button>
        </div>
      </div>
    </div>
  );
}
