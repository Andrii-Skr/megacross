"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  findIssuePhotoPlacementConflicts,
  ISSUE_PAGE_MAX,
  type IssueGenerationRequest,
  type IssuePlacement,
  type IssueTemplate,
  type IssueTemplatePage,
  issuePageKey,
  issuePageNumbersValid,
  validateIssueTemplate,
} from "@megacross/cross-format/issue-templates";
import {
  Archive,
  ChevronLeft,
  Download,
  FilePlus2,
  FileUp,
  FolderOpen,
  Grid2X2,
  Image as ImageIcon,
  Plus,
  Save,
  Scan,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { createIssueAction } from "@/app/actions/scanwords";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { IssueImportForm } from "./IssueImportForm";
import { IssueMaskEditor, issuePhotoPlacementMessage } from "./IssueMaskEditor";
import { IssuePublishForm, type PublishEditionOption, type PublishIssueOption } from "./IssuePublishForm";
import { newIssuePage, placeIssuePictures, readIssueFsh } from "./issueEditorModel";
import { TemplatePreview } from "./TemplatePreview";
import {
  apiJson,
  GENERATOR_API,
  type IssueJob,
  IssueRequestError,
  type IssueRequestProblem,
  jsonRequest,
  useIssueGeneration,
} from "./useIssueGeneration";

const LegacyResults = dynamic(() =>
  import("./TemplateGeneratorClient").then(({ TemplateGeneratorClient }) => TemplateGeneratorClient),
);
const countSchema = z.object({ count: z.number().int().min(1).max(1000) });
const nameSchema = z.object({ name: z.string().trim().min(1).max(120) });
const addSchema = z.object({ from: z.number().int().min(1).max(ISSUE_PAGE_MAX), spread: z.boolean() });
const WHOLE_DICTIONARY = "all";
const pageAreaBadges = [
  { area: "cutouts", icon: Scan, label: "cutoutCount" },
  { area: "pictures", icon: ImageIcon, label: "pictureCount" },
] as const;

type Modal = "choose" | "manual" | "import" | "library" | "save" | "add" | "publish";
type Option = { id: string; name: string };
type IssueProps = { filters: Option[]; editions: PublishEditionOption[] };
type LibraryEntry = { id: string; name: string; pageCount: number; updatedAt: string };
type SavedIssue = { id: string; name: string; layout: IssueTemplate };
type IssueDraft = { layout: IssueTemplate | null; identity: number };

export function IssueTemplateGeneratorClient({ filters, editions }: IssueProps) {
  const t = useTranslations("issueTemplateGenerator");
  const [draft, setDraft] = useState<IssueDraft>({ layout: null, identity: 0 });
  // Update the ref with the render state so responses always see edits already made by event handlers.
  const currentDraft = useRef(draft);
  const { layout } = draft;
  const [selectedKey, select] = useState("");
  const [modal, setModal] = useState<Modal | null>("choose");
  const [appendImport, setAppendImport] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [library, setLibrary] = useState<LibraryEntry[] | null>(null);
  const [libraryLoadFailed, setLibraryLoadFailed] = useState(false);
  const [filter, setFilter] = useState("");
  const [generatorMode, setGeneratorMode] = useState<"optimal" | "standard">("optimal");
  const [createdIssues, setCreatedIssues] = useState<Record<number, PublishIssueOption[]>>({});
  const [showResult, setShowResult] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string>();
  const [problems, setProblems] = useState<IssueRequestProblem[]>([]);
  const run = useIssueGeneration();
  const { job } = run;

  const manual = useForm<z.infer<typeof countSchema>>({
    resolver: zodResolver(countSchema),
    defaultValues: { count: 16 },
  });
  const saveForm = useForm<z.infer<typeof nameSchema>>({
    resolver: zodResolver(nameSchema),
    defaultValues: { name: "" },
  });
  const addForm = useForm<z.infer<typeof addSchema>>({
    resolver: zodResolver(addSchema),
    defaultValues: { from: 1, spread: false },
  });
  const pages = layout?.pages ?? [];
  const selected = pages.find((page) => issuePageKey(page) === selectedKey) ?? pages[0];
  const result = run.results.find((item) => item.pageKey === selectedKey);
  const failed = job?.pages.filter(({ status }) => status === "failed" || status === "cancelled") ?? [];
  const canPublish = job?.status === "completed" && job.acceptedCount > 0;
  const publishFilterId = job?.parameters.dictionaryFilterId ?? null;
  const publishFilterName = filters.find(({ id }) => id === String(publishFilterId))?.name;
  const editingLocked = run.active || busy === "start" || busy === "retry";
  const publishEditions = useMemo(
    () =>
      editions.map((edition) => {
        const added = createdIssues[edition.id];
        if (!added?.length) return edition;
        return {
          ...edition,
          issues: [...added.filter(({ id }) => !edition.issues.some((issue) => issue.id === id)), ...edition.issues],
        };
      }),
    [createdIssues, editions],
  );
  const draftProblems = useMemo(() => {
    if (!layout) return [];
    const issues: IssueRequestProblem[] = validateIssueTemplate(layout);
    const invalidPages = new Set(issues.map(({ pageKey }) => pageKey));
    for (const page of layout.pages) {
      const pageKey = issuePageKey(page);
      if (page.mode !== "generate" || invalidPages.has(pageKey)) continue;
      for (const conflict of findIssuePhotoPlacementConflicts(page)) {
        issues.push({ pageKey, code: "impossiblePhotoPlacement", ...conflict });
      }
    }
    return issues;
  }, [layout]);
  const failedPage = failed.find(({ error }) => error);
  const generationError = job?.error || (failedPage?.error && pageErrorText(failedPage.pageKey, failedPage.error));
  const jobId = job?.id;
  const resultsError = run.resultsError;

  useEffect(() => {
    if (generationError) toast.error(generationError, { id: `issue-generation-${jobId}` });
  }, [generationError, jobId]);

  useEffect(() => {
    if (resultsError) toast.error(resultsError);
  }, [resultsError]);

  useEffect(() => {
    if (modal !== "library" || library !== null || libraryLoadFailed) return;
    const controller = new AbortController();
    void apiJson<{ items: LibraryEntry[] }>("/issue-templates", { signal: controller.signal })
      .then(({ items }) => {
        if (!controller.signal.aborted) setLibrary(items);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLibraryLoadFailed(true);
          toast.error(t("libraryLoadFailed"));
        }
      });
    return () => controller.abort();
  }, [library, libraryLoadFailed, modal, t]);

  function updateLayout(layout: IssueTemplate, openNewDraft = false) {
    const next = { layout, identity: currentDraft.current.identity + Number(openNewDraft) };
    currentDraft.current = next;
    setDraft(next);
  }

  function openLayout(next: IssueTemplate) {
    const sorted = [...next.pages].sort((a, b) => a.pageFrom - b.pageFrom);
    updateLayout({ ...next, pages: sorted }, true);
    const invalid = validateIssueTemplate(next).find(({ pageKey }) => pageKey);
    select(invalid?.pageKey ?? (sorted[0] ? issuePageKey(sorted[0]) : ""));
    setShowResult(true);
    setModal(null);
    setMessage(undefined);
    setProblems([]);
    setLegacy(false);
  }

  function startManual(count: number) {
    run.open(null);
    openLayout({
      version: 1,
      pageCount: count,
      pages: Array.from({ length: count }, (_, index) => newIssuePage(index + 1)),
    });
  }

  function importPages(imported: IssueTemplatePage[]) {
    const current = currentDraft.current.layout;
    run.open(null);
    openLayout({
      version: 1,
      pageCount: Math.max(
        (appendImport ? current?.pageCount : undefined) ?? 1,
        ...imported.map(({ pageTo }) => pageTo),
      ),
      pages: appendImport ? [...(current?.pages ?? []), ...imported] : imported,
    });
    const ordered = [...imported].sort((a, b) => a.pageFrom - b.pageFrom);
    const first = ordered[0];
    if (first) select(issuePageKey(first));
  }

  function selectPage(key: string) {
    select(key);
    setShowResult(true);
  }

  function updatePage(next: IssueTemplatePage) {
    const current = currentDraft.current.layout;
    if (!current) return;
    const key = issuePageKey(next);
    updateLayout({ ...current, pages: current.pages.map((page) => (issuePageKey(page) === key ? next : page)) });
  }

  function editPage(next: IssueTemplatePage) {
    updatePage(next);
    setProblems((current) => current.filter((problem) => problem.pageKey !== issuePageKey(next)));
    setShowResult(false);
  }

  function addPage(from: number, spread: boolean) {
    const current = currentDraft.current.layout;
    if (!current) return;
    const to = from + Number(spread);
    if (!issuePageNumbersValid({ pageFrom: from, pageTo: to })) {
      addForm.setError("from", { type: "manual", message: t("problem.pageNumber") });
      return;
    }
    if (current.pages.some((page) => page.pageFrom <= to && page.pageTo >= from)) {
      addForm.setError("from", { type: "manual", message: t("problem.pageOverlap") });
      return;
    }
    const page = newIssuePage(from, to);
    updateLayout({
      ...current,
      pageCount: Math.max(current.pageCount, to),
      pages: [...current.pages, page].sort((a, b) => a.pageFrom - b.pageFrom),
    });
    select(issuePageKey(page));
    setShowResult(false);
    setModal(null);
  }

  function openAdd(from: number) {
    addForm.reset({ from, spread: false });
    setModal("add");
  }

  async function withAction<T>(action: string, work: () => Promise<T>): Promise<T | undefined> {
    setBusy(action);
    setMessage(undefined);
    try {
      return await work();
    } catch (error) {
      if ((action === "start" || action === "retry") && error instanceof IssueRequestError && error.problems.length) {
        reportProblems(error.problems);
        return;
      }
      toast.error(error instanceof Error ? error.message : t("requestFailed"));
    } finally {
      setBusy(null);
    }
  }

  function problemText(problem: IssueRequestProblem) {
    if (
      problem.code === "impossiblePhotoPlacement" &&
      problem.pictureIndex !== undefined &&
      problem.side &&
      problem.boundary
    ) {
      return issuePhotoPlacementMessage(t, {
        pictureIndex: problem.pictureIndex,
        side: problem.side,
        boundary: problem.boundary,
      });
    }
    const key = `problem.${problem.code}`;
    return t.has(key) ? t(key) : (problem.message ?? t("requestFailed"));
  }

  function pageErrorText(pageKey: string, error: string) {
    return `${t(pageKey.includes("-") ? "spread" : "page", { number: pageKey })} · ${error}`;
  }

  function reportProblems(next: IssueRequestProblem[]) {
    setProblems(next);
    const [first, ...rest] = next.map((problem) =>
      problem.pageKey ? pageErrorText(problem.pageKey, problemText(problem)) : problemText(problem),
    );
    if (!first) return;
    if (!rest.length) toast.error(first);
    else {
      toast.error(first, {
        description: <div className="max-h-40 overflow-y-auto whitespace-pre-line">{rest.join("\n")}</div>,
      });
    }
  }

  async function startGeneration() {
    if (!layout) return;
    reportProblems(draftProblems);
    if (draftProblems.length) return;
    const request: IssueGenerationRequest = {
      layout,
      dictionaryFilterId: filter ? Number(filter) : null,
      generatorMode,
    };
    await withAction("start", async () => {
      const checked = await apiJson<{ pages: IssueRequestProblem[] }>("/issue-jobs/preflight", jsonRequest(request));
      if (checked.pages.length) {
        reportProblems(checked.pages);
        return;
      }
      const created = await apiJson<IssueJob>("/issue-jobs", jsonRequest(request));
      run.open(created);
      setShowResult(true);
    });
  }

  async function retryFailures() {
    if (!job || !failed.length) return;
    const keys = new Set(failed.map(({ pageKey }) => pageKey));
    setProblems([]);
    await withAction("retry", async () => {
      const next = await apiJson<IssueJob>(
        `/jobs/${job.id}/retry`,
        jsonRequest({
          pageKeys: [...keys],
          pages: pages.filter((page) => keys.has(issuePageKey(page))),
        }),
      );
      run.open(next);
      setShowResult(true);
    });
  }

  async function downloadZip() {
    if (!job) return;
    await withAction("zip", async () => {
      const response = await fetch(`${GENERATOR_API}/jobs/${job.id}/zip`, jsonRequest({}));
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.message ?? error?.error ?? t("requestFailed"));
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `issue_${job.id}.zip`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  async function createPublishIssue(editionId: number, label: string) {
    return withAction("createPublishIssue", async () => {
      let id: string;
      try {
        ({ id } = await createIssueAction({ editionId, label, createOnly: true, filterTemplateId: publishFilterId }));
      } catch {
        throw new Error(t("publishIssueCreateFailed"));
      }
      setCreatedIssues((current) => ({
        ...current,
        [editionId]: [{ id, name: label }, ...(current[editionId] ?? [])],
      }));
      return id;
    });
  }

  async function append(issueId: string) {
    if (!job || !canPublish || run.results.length !== job.acceptedCount) return;
    await withAction("publish", async () => {
      const response = await apiJson<{ written: string[] }>(
        `/jobs/${job.id}/append`,
        jsonRequest({
          issueId,
          resultIds: run.results.map(({ id }) => id),
        }),
      );
      setModal(null);
      setMessage(t("published", { count: response.written.length }));
    });
  }

  async function placePictures(mode: IssuePlacement) {
    if (!selected) return;
    const identity = draft.identity;
    const pageKey = issuePageKey(selected);
    const isCurrentPage = () =>
      currentDraft.current.layout?.pages.find((page) => issuePageKey(page) === pageKey) === selected;
    try {
      let original = selected.pictures;
      if ((mode === "source" || mode === "corners") && selected.source) {
        const bytes =
          selected.source.bytes ?? (await apiJson<{ bytes: string }>(`/issue-sources/${selected.source.id}`)).bytes;
        if (currentDraft.current.identity !== identity) return;
        if (!isCurrentPage()) return t("placementStale");
        const buffer = Uint8Array.from(atob(bytes), (value) => value.charCodeAt(0));
        const source = readIssueFsh(buffer, selected.source.name, bytes).page.pictures;
        if (
          mode === "source" ||
          (source.length === original.length &&
            source.every((picture, i) => picture.width === original[i].width && picture.height === original[i].height))
        )
          original = source;
      }
      const placed = placeIssuePictures(selected, mode, original);
      if (placed) editPage(placed);
      else return t("placementFailed");
    } catch (error) {
      if (currentDraft.current.identity !== identity) return;
      if (!isCurrentPage()) return t("placementStale");
      return error instanceof Error ? error.message : t("requestFailed");
    }
  }

  function restoreJob(next: IssueJob) {
    openLayout(next.parameters.layout);
    const firstFailed = [...next.pages]
      .sort((a, b) => a.pageFrom - b.pageFrom)
      .find(({ status }) => status === "failed" || status === "cancelled");
    if (firstFailed) select(firstFailed.pageKey);
    setFilter(next.parameters.dictionaryFilterId == null ? "" : String(next.parameters.dictionaryFilterId));
    setGeneratorMode(next.parameters.generatorMode ?? "optimal");
    run.open(next);
  }

  function renderPageList() {
    let last = 0;
    const nodes: ReactNode[] = [];
    const priority: ReactNode[] = [];
    const runPages = new Map(job?.pages.map((page) => [page.pageKey, page]));
    const problemsByPage = new Map([...draftProblems, ...problems].map((problem) => [problem.pageKey, problem]));
    const addGap = (from: number, to: number) => {
      if (to < from) return;
      const number = from === to ? String(from) : `${from}–${to}`;
      nodes.push(
        <li key={`gap-${from}`}>
          <Button
            type="button"
            variant="ghost"
            disabled={editingLocked}
            className="h-auto w-full justify-between px-2 py-1.5 text-left text-xs font-normal text-muted-foreground hover:bg-muted"
            onClick={() => openAdd(from)}
          >
            {t("missingPages", { number })}
            <Plus className="size-3" />
          </Button>
        </li>,
      );
    };
    for (const page of [...pages].sort((a, b) => a.pageFrom - b.pageFrom)) {
      const key = issuePageKey(page);
      addGap(last + 1, page.pageFrom - 1);
      last = page.pageTo;
      const runPage = runPages.get(key);
      const problem = problemsByPage.get(key);
      const draftStatus = page.mode === "skip" ? "skipped" : page.mode === "source" ? "source" : undefined;
      const status = problem ? "failed" : (runPage?.status ?? draftStatus);
      const interrupted = status === "failed" || status === "cancelled";
      const group = interrupted ? priority : nodes;
      group.push(
        <li key={key}>
          <Button
            type="button"
            variant="ghost"
            aria-current={selectedKey === key ? "page" : undefined}
            onClick={() => {
              selectPage(key);
              const error = problem ? problemText(problem) : runPage?.error;
              if (error) toast.error(pageErrorText(key, error));
            }}
            className={cn(
              "h-auto w-full justify-between gap-2 px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-muted",
              selectedKey === key && "bg-primary/10 font-medium text-primary",
            )}
          >
            <span className="grid min-w-0 gap-0.5">
              <span className="truncate tabular-nums" title={key}>
                {key}
              </span>
              {status && (
                <span className={cn("text-xs", status === "failed" ? "text-destructive" : "text-muted-foreground")}>
                  {t(`status.${status}`)}
                </span>
              )}
            </span>
            {(page.cutouts.length > 0 || page.pictures.length > 0) && (
              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
                {pageAreaBadges.map(({ area, icon: Icon, label }) => {
                  const count = page[area].length;
                  if (!count) return null;
                  const description = t(label, { count });
                  return (
                    <span key={label} className="inline-flex items-center gap-0.5" title={description}>
                      <Icon className="size-3.5" aria-hidden="true" />
                      <span aria-hidden="true">{count}</span>
                      <span className="sr-only">{description}</span>
                    </span>
                  );
                })}
              </span>
            )}
          </Button>
        </li>,
      );
    }
    addGap(last + 1, layout?.pageCount ?? 0);
    return [...priority, ...nodes];
  }

  return (
    <main className="mx-auto w-full max-w-[1680px] px-3 py-5 sm:px-6">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
          {layout && !legacy && (
            <p className="text-sm text-muted-foreground">{t("pageCount", { count: layout.pageCount })}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {legacy && (
            <Button
              variant="outline"
              onClick={() => {
                setLegacy(false);
                if (!layout) setModal("choose");
              }}
            >
              <ChevronLeft />
              {t("back")}
            </Button>
          )}
          {!legacy && (
            <Button variant="outline" disabled={editingLocked} onClick={() => setModal("choose")}>
              <FilePlus2 />
              {t("newIssue")}
            </Button>
          )}
          {layout && !legacy && (
            <>
              <Button
                variant="outline"
                disabled={editingLocked}
                onClick={() => {
                  setAppendImport(true);
                  setModal("import");
                }}
              >
                <FileUp />
                {t("importFiles")}
              </Button>
              <Button variant="outline" onClick={() => setModal("save")}>
                <Save />
                {t("saveTemplate")}
              </Button>
              <Button disabled={run.active || busy !== null} onClick={() => void startGeneration()}>
                {t(busy === "start" ? "checking" : "createIssue")}
              </Button>
            </>
          )}
        </div>
      </header>
      {legacy ? (
        <LegacyResults
          filters={filters}
          issues={publishEditions.flatMap(({ name, issues }) => issues.map((issue) => ({ ...issue, edition: name })))}
          readOnly
        />
      ) : (
        layout && (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-3 border-y py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor="issue-generator-dictionary" className="font-normal text-muted-foreground">
                  {t("dictionary")}
                </Label>
                <Select
                  value={filter || WHOLE_DICTIONARY}
                  disabled={editingLocked}
                  onValueChange={(value) => setFilter(value === WHOLE_DICTIONARY ? "" : value)}
                >
                  <SelectTrigger id="issue-generator-dictionary" size="sm" className="max-w-60">
                    <SelectValue>
                      {filters.find(({ id }) => id === filter)?.name ?? (filter || t("wholeDictionary"))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={WHOLE_DICTIONARY}>{t("wholeDictionary")}</SelectItem>
                    {filters.map(({ id, name }) => (
                      <SelectItem key={id} value={id}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2">
                <Label htmlFor="issue-generator-mode" className="font-normal text-muted-foreground">
                  {t("generatorMode")}
                </Label>
                <Select
                  value={generatorMode}
                  disabled={editingLocked}
                  onValueChange={(value) => setGeneratorMode(value as typeof generatorMode)}
                >
                  <SelectTrigger id="issue-generator-mode" size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="optimal">{t("optimal")}</SelectItem>
                    <SelectItem value="standard">{t("standard")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {job && (
              <section className="mb-3 flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm">
                <output className="mr-auto">
                  <span className="block font-medium">{t(`status.${job.status}`)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t("generationProgress", { ready: job.acceptedCount, total: job.requestedCount })}
                  </span>
                </output>
                {run.active && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void withAction("cancel", async () => {
                        run.open(
                          await apiJson<IssueJob>(`/jobs/${job.id}`, { method: "DELETE" }).then(() =>
                            apiJson<IssueJob>(`/jobs/${job.id}`),
                          ),
                        );
                      })
                    }
                  >
                    {t("cancelGeneration")}
                  </Button>
                )}
                {failed.length > 0 && !run.active && (
                  <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void retryFailures()}>
                    {t("retryFailed", { count: failed.length })}
                  </Button>
                )}
                {job.acceptedCount > 0 && (
                  <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void downloadZip()}>
                    <Download />
                    {t(job.status === "completed" ? "downloadZip" : "downloadReady")}
                  </Button>
                )}
                {canPublish && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== null || run.results.length !== job.acceptedCount}
                    onClick={() => {
                      setMessage(undefined);
                      setModal("publish");
                    }}
                  >
                    {t("appendIssue")}
                  </Button>
                )}
              </section>
            )}
            <div className="grid overflow-hidden rounded-lg border bg-background lg:grid-cols-[11rem_minmax(0,1fr)] xl:grid-cols-[13rem_minmax(0,1fr)_17rem]">
              <nav aria-label={t("pages")} className="flex min-w-0 flex-col border-b p-2 lg:border-r lg:border-b-0">
                <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                  <h2 className="text-sm font-semibold">{t("pages")}</h2>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    disabled={editingLocked || layout.pageCount >= ISSUE_PAGE_MAX}
                    aria-label={t("addPage")}
                    onClick={() => openAdd(layout.pageCount + 1)}
                  >
                    <Plus />
                  </Button>
                </div>
                <ul className="grid max-h-[16rem] gap-0.5 overflow-auto lg:max-h-[66vh]">{renderPageList()}</ul>
              </nav>
              <div className="grid min-w-0 xl:col-span-2 xl:grid-cols-[minmax(0,1fr)_17rem]">
                {result && (
                  <div className="col-span-full flex items-center gap-2 border-b px-3 py-2">
                    <Button
                      variant={!showResult ? "secondary" : "ghost"}
                      size="sm"
                      onClick={() => setShowResult(false)}
                    >
                      {t("mask")}
                    </Button>
                    <Button variant={showResult ? "secondary" : "ghost"} size="sm" onClick={() => setShowResult(true)}>
                      {t("result")}
                    </Button>
                    <Button asChild variant="ghost" size="sm" className="ml-auto">
                      <a href={`${GENERATOR_API}/jobs/${result.jobId}/results/${result.id}/fsh`}>
                        <Download />
                        {t("downloadFsh")}
                      </a>
                    </Button>
                  </div>
                )}
                {result && showResult ? (
                  <section className="col-span-full grid min-h-[22rem] place-items-center bg-muted/30 p-4">
                    <div className="w-full max-w-2xl">
                      <TemplatePreview result={result} />
                    </div>
                  </section>
                ) : (
                  selected && (
                    <IssueMaskEditor
                      key={`${draft.identity}:${issuePageKey(selected)}`}
                      page={selected}
                      disabled={editingLocked}
                      onChange={editPage}
                      onPlacePictures={placePictures}
                    />
                  )
                )}
              </div>
            </div>
          </>
        )
      )}
      {message && !modal && <output className="mt-3 block text-sm">{message}</output>}

      <Dialog
        open={modal !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setModal(null);
        }}
      >
        <DialogContent
          className={cn(
            modal === "import"
              ? "flex h-[min(92dvh,56rem)] max-w-[calc(100%-1rem)] flex-col overflow-hidden p-4 sm:max-w-[min(64rem,calc(100%-2rem))] sm:p-6"
              : "max-h-[90dvh] overflow-y-auto sm:max-w-xl",
            modal === "publish" && "grid-cols-1 overflow-x-hidden p-4 sm:p-6",
          )}
        >
          {modal && (
            <DialogHeader className={modal === "import" || modal === "publish" ? "shrink-0 pr-7 text-left" : undefined}>
              <DialogTitle>{t(`dialog.${modal}`)}</DialogTitle>
              <DialogDescription>{t(`description.${modal}`)}</DialogDescription>
            </DialogHeader>
          )}
          {modal === "choose" && (
            <div className="grid gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-auto justify-start gap-3 whitespace-normal p-3 text-left hover:bg-muted"
                onClick={() => {
                  setAppendImport(false);
                  setMessage(undefined);
                  setModal("import");
                }}
              >
                <FileUp className="size-5 shrink-0 text-primary" />
                <span>
                  <span className="block text-sm font-semibold">{t("dialog.import")}</span>
                  <span className="block text-xs text-muted-foreground">{t("description.import")}</span>
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-auto justify-start gap-3 whitespace-normal p-3 text-left hover:bg-muted"
                onClick={() => setModal("manual")}
              >
                <Grid2X2 className="size-5 shrink-0 text-primary" />
                <span>
                  <span className="block text-sm font-semibold">{t("dialog.manual")}</span>
                  <span className="block text-xs text-muted-foreground">{t("description.manual")}</span>
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-auto justify-start gap-3 whitespace-normal p-3 text-left hover:bg-muted"
                onClick={() => {
                  setLibrary(null);
                  setLibraryLoadFailed(false);
                  setMessage(undefined);
                  setModal("library");
                }}
              >
                <FolderOpen className="size-5 shrink-0 text-primary" />
                <span>
                  <span className="block text-sm font-semibold">{t("dialog.library")}</span>
                  <span className="block text-xs text-muted-foreground">{t("description.library")}</span>
                </span>
              </Button>
              <div className="flex flex-wrap gap-1 pt-1">
                {run.latest && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (run.latest) restoreJob(run.latest);
                    }}
                  >
                    {t("latestJob")}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setLegacy(true);
                    setModal(null);
                  }}
                >
                  <Archive />
                  {t("legacyResults")}
                </Button>
              </div>
            </div>
          )}
          {modal === "manual" && (
            <form className="space-y-3" onSubmit={manual.handleSubmit(({ count }) => startManual(count))}>
              <Label htmlFor="issue-page-count" className="grid gap-1 leading-normal font-normal">
                {t("pages")}
                <Input
                  id="issue-page-count"
                  type="number"
                  min={1}
                  max={1000}
                  {...manual.register("count", { valueAsNumber: true })}
                />
              </Label>
              {manual.formState.errors.count && <p className="text-sm text-destructive">{t("invalidCount")}</p>}
              <Button type="submit">{t("openEditor")}</Button>
              <Button type="button" variant="ghost" onClick={() => setModal("choose")}>
                {t("back")}
              </Button>
            </form>
          )}
          {modal === "import" && <IssueImportForm existing={appendImport ? pages : []} onImport={importPages} />}
          {modal === "library" && (
            <div>
              {libraryLoadFailed ? (
                <Button type="button" size="sm" variant="outline" onClick={() => setLibraryLoadFailed(false)}>
                  {t("reloadLibrary")}
                </Button>
              ) : library === null ? (
                <p className="text-sm text-muted-foreground">{t("loading")}</p>
              ) : library.length ? (
                <ul className="divide-y">
                  {library.map((entry) => (
                    <li key={entry.id}>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={busy !== null}
                        className="h-auto w-full justify-between gap-3 whitespace-normal px-2 py-3 text-left font-normal hover:bg-muted"
                        onClick={() =>
                          void withAction("load", async () => {
                            const saved = await apiJson<SavedIssue>(`/issue-templates/${entry.id}`);
                            run.open(null);
                            openLayout(saved.layout);
                          })
                        }
                      >
                        <span className="text-sm font-medium">{entry.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {t("pageCount", { count: entry.pageCount })}
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">{t("libraryEmpty")}</p>
              )}
              <Button type="button" variant="ghost" className="mt-2" onClick={() => setModal("choose")}>
                {t("back")}
              </Button>
            </div>
          )}
          {modal === "save" && (
            <form
              className="space-y-3"
              onSubmit={saveForm.handleSubmit(
                ({ name }) =>
                  void withAction("save", async () => {
                    const snapshot = currentDraft.current;
                    if (!snapshot.layout) return;
                    const saved = await apiJson<SavedIssue>(
                      "/issue-templates",
                      jsonRequest({ name, layout: snapshot.layout }),
                    );
                    if (currentDraft.current === snapshot) updateLayout(saved.layout);
                    setModal(null);
                    saveForm.reset({ name: "" });
                    setMessage(t("saved", { name }));
                  }),
              )}
            >
              <Label htmlFor="issue-template-name" className="grid gap-1 leading-normal font-normal">
                {t("templateName")}
                <Input id="issue-template-name" maxLength={120} {...saveForm.register("name")} />
              </Label>
              {saveForm.formState.errors.name && <p className="text-sm text-destructive">{t("nameRequired")}</p>}
              <Button type="submit" disabled={busy !== null}>
                {t("saveTemplate")}
              </Button>
            </form>
          )}
          {modal === "add" && (
            <form className="space-y-3" onSubmit={addForm.handleSubmit(({ from, spread }) => addPage(from, spread))}>
              <Label htmlFor="issue-page-number" className="grid gap-1 leading-normal font-normal">
                {t("pageFrom")}
                <Input
                  id="issue-page-number"
                  type="number"
                  min={1}
                  max={ISSUE_PAGE_MAX}
                  {...addForm.register("from", { valueAsNumber: true })}
                />
              </Label>
              <div className="flex items-center gap-2">
                <Controller
                  control={addForm.control}
                  name="spread"
                  render={({ field }) => (
                    <Checkbox
                      id="issue-page-spread"
                      name={field.name}
                      ref={field.ref}
                      checked={field.value}
                      onBlur={field.onBlur}
                      onCheckedChange={(checked) => field.onChange(checked === true)}
                    />
                  )}
                />
                <Label htmlFor="issue-page-spread" className="leading-normal font-normal">
                  {t("addAsSpread")}
                </Label>
              </div>
              {addForm.formState.errors.from && (
                <p className="text-sm text-destructive">
                  {addForm.formState.errors.from.type === "manual"
                    ? addForm.formState.errors.from.message
                    : t("problem.pageNumber")}
                </p>
              )}
              <Button type="submit">{t("addPage")}</Button>
            </form>
          )}
          {modal === "publish" && (
            <IssuePublishForm
              editions={publishEditions}
              dictionaryName={publishFilterName}
              busy={busy !== null}
              onCreate={createPublishIssue}
              onPublish={append}
            />
          )}
        </DialogContent>
      </Dialog>
    </main>
  );
}
