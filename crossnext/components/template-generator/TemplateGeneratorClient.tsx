"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  getSourceCutout,
  matchesSourceCutoutSize,
  SOURCE_CUTOUTS,
  type SourceCutout,
  sourceCutoutRuns,
} from "@megacross/cross-format/template-cutouts";
import { Download, LoaderCircle, Play, RotateCcw, Square, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  cutoutPresetSchema,
  DEFAULT_GENERATOR_MODE,
  generatorModeSchema,
  pictureSizeSchema,
} from "@/lib/templateGeneratorSchema";
import type { GenerationJob, GenerationRequest, GenerationResult } from "./types";

const ResultsGallery = dynamic(() => import("./TemplateResultsGallery"), {
  loading: () => <div className="h-80 animate-pulse rounded-xl bg-muted" />,
});

const schema = z
  .object({
    rows: z.number().int().min(5).max(40),
    cols: z.number().int().min(5).max(40),
    resultCount: z.number().int().min(1).max(150),
    generatorMode: generatorModeSchema,
    dictionaryFilterId: z.string(),
    pictureMode: z.enum(["auto", "manual"]),
    pictureCount: z.number().int().min(0).max(20),
    manualPictures: z.string(),
    cutoutPresetId: cutoutPresetSchema,
    seed: z.string().max(128),
  })
  .refine(({ cutoutPresetId, rows, cols }) => matchesSourceCutoutSize(cutoutPresetId, rows, cols), {
    path: ["cutoutPresetId"],
  });
type FormValues = z.infer<typeof schema>;
type Option = { id: string; name: string };
type Props = { filters: Option[]; issues: Array<Option & { edition: string }>; readOnly?: boolean };
type Preflight = { dictionaryCounts: Record<string, number>; targetDistribution: Record<string, number> };

const ALL_DICTIONARY = "all";
const NO_ISSUE = "none";

const sourceSizes = Array.from(
  new Map(
    SOURCE_CUTOUTS.map(({ rowCount, colCount }) => [`${colCount}×${rowCount}`, { rows: rowCount, cols: colCount }]),
  ),
);

function PresetMark({ rows, cols, mask }: { rows: number; cols: number; mask?: SourceCutout }) {
  const safeCols = cols >= 5 && cols <= 40 ? cols : 1;
  const safeRows = rows >= 5 && rows <= 40 ? rows : 1;
  return (
    <span
      aria-hidden="true"
      className="relative mb-2 block h-12 max-w-full overflow-hidden border bg-slate-300 dark:bg-slate-700"
      style={{ aspectRatio: `${safeCols} / ${safeRows}` }}
    >
      {mask &&
        sourceCutoutRuns(mask).map(([row, col, width]) => (
          <span
            key={`${row},${col}`}
            className="absolute bg-background"
            style={{
              left: `${(col / cols) * 100}%`,
              top: `${(row / rows) * 100}%`,
              width: `${(width / cols) * 100}%`,
              height: `${100 / rows}%`,
            }}
          />
        ))}
    </span>
  );
}

function parseManualPictures(
  value: string,
  translate: (key: "manualPictureFormatError" | "manualPictureSizeError") => string,
): Array<{ width: number; height: number }> {
  if (!value.trim()) return [];
  return value.split(/[,;\n]+/u).map((entry) => {
    const match = entry.trim().match(/^(\d+)\s*[x×]\s*(\d+)$/iu);
    if (!match) throw new Error(translate("manualPictureFormatError"));
    const size = pictureSizeSchema.safeParse({ width: Number(match[1]), height: Number(match[2]) });
    if (!size.success) throw new Error(translate("manualPictureSizeError"));
    return size.data;
  });
}

async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message ?? data.error ?? `HTTP ${response.status}`);
  return data;
}

export function TemplateGeneratorClient({ filters, issues, readOnly = false }: Props) {
  const t = useTranslations("templateGenerator");
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [job, setJob] = useState<GenerationJob | null>(null);
  const [items, setItems] = useState<GenerationResult[]>([]);
  const resultRequestVersion = useRef(0);
  const currentJobId = useRef<string | null>(null);
  const preflightVersion = useRef(0);
  const lastAcceptedCount = useRef(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rejected, setRejected] = useState<Set<string>>(new Set());
  const [issueId, setIssueId] = useState(issues[0]?.id ?? "");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      rows: 23,
      cols: 31,
      resultCount: 12,
      generatorMode: DEFAULT_GENERATOR_MODE,
      dictionaryFilterId: "",
      pictureMode: "auto",
      pictureCount: 1,
      manualPictures: "4x4",
      cutoutPresetId: "none",
      seed: "",
    },
  });
  const pictureMode = form.watch("pictureMode");
  const generatorMode = form.watch("generatorMode");
  const resetForm = form.reset;
  const cutoutPreset = form.watch("cutoutPresetId");
  const rows = form.watch("rows");
  const cols = form.watch("cols");
  const availableCutouts = SOURCE_CUTOUTS.filter((cutout) => cutout.rowCount === rows && cutout.colCount === cols);
  const legacyCutout = cutoutPreset !== "none" && !getSourceCutout(cutoutPreset) ? cutoutPreset : null;
  const preflightKey = JSON.stringify(form.watch());
  const activeJobId = job?.id;
  const activeJobStatus = job?.status;

  const clearCutoutForSize = (nextRows: number, nextCols: number) => {
    const selected = form.getValues("cutoutPresetId");
    const source = getSourceCutout(selected);
    if (selected !== "none" && (source?.rowCount !== nextRows || source.colCount !== nextCols)) {
      form.setValue("cutoutPresetId", "none");
    }
  };

  const toRequest = useCallback(
    (values: FormValues): GenerationRequest => ({
      rows: values.rows,
      cols: values.cols,
      resultCount: values.resultCount,
      generatorMode: values.generatorMode,
      dictionaryFilterId: values.dictionaryFilterId ? Number(values.dictionaryFilterId) : null,
      pictures:
        values.pictureMode === "auto"
          ? { mode: "auto", count: values.pictureCount }
          : { mode: "manual", items: parseManualPictures(values.manualPictures, t) },
      cutoutPresetId: values.cutoutPresetId,
      seed: values.seed.trim() || null,
    }),
    [t],
  );

  const runPreflight = useCallback(
    async (values: FormValues, signal: AbortSignal, version: number) => {
      try {
        setPreflightError(null);
        const response = await fetch("/api/template-generator/preflight", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(toRequest(values)),
          signal,
        });
        const checked = await readJson(response);
        if (!signal.aborted && preflightVersion.current === version) setPreflight(checked);
      } catch (error) {
        if (signal.aborted || preflightVersion.current !== version) return;
        setPreflight(null);
        setPreflightError(error instanceof Error ? error.message : String(error));
      }
    },
    [toRequest],
  );

  useEffect(() => {
    if (readOnly) return;
    const controller = new AbortController();
    const version = ++preflightVersion.current;
    setPreflight(null);
    setPreflightError(null);
    const parsed = schema.safeParse(JSON.parse(preflightKey));
    if (!parsed.success) {
      setPreflight(null);
      return;
    }
    const timer = window.setTimeout(() => void runPreflight(parsed.data, controller.signal, version), 450);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [readOnly, runPreflight, preflightKey]);

  const loadResults = useCallback(async (jobId: string) => {
    if (currentJobId.current !== jobId) return;
    const version = ++resultRequestVersion.current;
    const isCurrent = () => currentJobId.current === jobId && resultRequestVersion.current === version;
    try {
      const response = await fetch(`/api/template-generator/jobs/${jobId}/results?page=1&pageSize=50`);
      const first = (await readJson(response)) as { items: GenerationResult[]; total: number };
      if (!isCurrent()) return;
      const remainingPages = Array.from(
        { length: Math.max(0, Math.ceil(first.total / 50) - 1) },
        (_, index) => index + 2,
      );
      const remaining = await Promise.all(
        remainingPages.map(async (page) => {
          const next = await fetch(`/api/template-generator/jobs/${jobId}/results?page=${page}&pageSize=50`);
          return readJson(next) as Promise<{ items: GenerationResult[] }>;
        }),
      );
      if (isCurrent()) setItems([...first.items, ...remaining.flatMap((page) => page.items)]);
    } catch (error) {
      if (isCurrent()) setMessage(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    const restoreVersion = resultRequestVersion.current;
    void (async () => {
      let restored: GenerationJob | null = null;
      try {
        restored = (await readJson(await fetch("/api/template-generator/jobs"))) as GenerationJob | null;
      } catch {
        // A transient error leaves the generator ready for a new request.
      }
      if (restored && !disposed && resultRequestVersion.current === restoreVersion) {
        const params = restored.parameters;
        const values = schema.safeParse({
          rows: params.rows,
          cols: params.cols,
          resultCount: params.resultCount,
          generatorMode: params.generatorMode ?? DEFAULT_GENERATOR_MODE,
          dictionaryFilterId: params.dictionaryFilterId == null ? "" : String(params.dictionaryFilterId),
          pictureMode: params.pictures.mode,
          pictureCount: params.pictures.mode === "auto" ? params.pictures.count : 0,
          manualPictures:
            params.pictures.mode === "manual"
              ? params.pictures.items.map(({ width, height }) => `${width}x${height}`).join(", ")
              : "4x4",
          cutoutPresetId: params.cutoutPresetId,
          seed: "",
        });
        if (values.success) resetForm(values.data);
        currentJobId.current = restored.id;
        lastAcceptedCount.current = restored.acceptedCount;
        setJob(restored);
        if (restored.acceptedCount > 0) await loadResults(restored.id);
      }
    })();
    return () => {
      disposed = true;
      currentJobId.current = null;
      resultRequestVersion.current += 1;
    };
  }, [loadResults, resetForm]);

  useEffect(() => {
    if (!activeJobId || !activeJobStatus || !["queued", "running"].includes(activeJobStatus)) return;
    const events = new EventSource(`/api/template-generator/jobs/${activeJobId}/events`);
    let disposed = false;
    events.onmessage = (event) => {
      if (disposed || currentJobId.current !== activeJobId) return;
      const next = JSON.parse(event.data) as GenerationJob;
      setJob(next);
      if (
        next.acceptedCount > lastAcceptedCount.current ||
        (next.acceptedCount > 0 && !["queued", "running"].includes(next.status))
      )
        void loadResults(next.id);
      lastAcceptedCount.current = next.acceptedCount;
      if (!["queued", "running"].includes(next.status)) events.close();
    };
    events.onerror = () => undefined;
    return () => {
      disposed = true;
      events.close();
    };
  }, [activeJobId, activeJobStatus, loadResults]);

  const createJob = async (values: FormValues) => {
    setBusyAction("start");
    setMessage(null);
    try {
      const response = await fetch("/api/template-generator/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(toRequest(values)),
      });
      const created = (await readJson(response)) as GenerationJob;
      currentJobId.current = created.id;
      lastAcceptedCount.current = 0;
      resultRequestVersion.current += 1;
      setItems([]);
      setSelected(new Set());
      setRejected(new Set());
      setJob(created);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };
  const start = form.handleSubmit(createJob);
  const repeat = form.handleSubmit((values) => createJob({ ...values, seed: "" }));

  const toggleSelected = useCallback(
    (id: string, checked: boolean) =>
      setSelected((current) => {
        const next = new Set(current);
        checked ? next.add(id) : next.delete(id);
        return next;
      }),
    [],
  );
  const reject = useCallback((id: string) => {
    setRejected((current) => new Set(current).add(id));
    setSelected((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }, []);

  const downloadZip = async (all: boolean) => {
    if (!job) return;
    setBusyAction("zip");
    try {
      const response = await fetch(`/api/template-generator/jobs/${job.id}/zip`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(all ? {} : { resultIds: [...selected] }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message ?? `HTTP ${response.status}`);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `templates_${job.id}.zip`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const append = async () => {
    if (!job || !issueId || !selected.size) return;
    setBusyAction("append");
    try {
      const response = await fetch(`/api/template-generator/jobs/${job.id}/append`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ issueId, resultIds: [...selected] }),
      });
      const data = (await readJson(response)) as { written: string[] };
      setMessage(t("added", { count: data.written.length }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const distribution = useMemo(
    () =>
      preflight
        ? Object.entries(preflight.targetDistribution)
            .filter(([, value]) => value > 0)
            .map(([length, share]) => `${length}: ${Math.round(share * 100)}%`)
            .join(" · ")
        : "",
    [preflight],
  );
  const active = job && ["queued", "running"].includes(job.status);

  return (
    <div className={readOnly ? "w-full" : "mx-auto w-full max-w-[1600px] px-4 py-8 sm:px-6"}>
      <div hidden={readOnly} className="mb-7 max-w-3xl">
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-primary">SXY / FSH</p>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="mt-3 text-muted-foreground">{t("subtitle")}</p>
      </div>

      <div className={readOnly ? "grid gap-6" : "grid gap-6 xl:grid-cols-[390px_minmax(0,1fr)]"}>
        <Card className={readOnly ? "hidden" : "h-fit xl:sticky xl:top-20"}>
          <CardHeader>
            <CardTitle>{t("parameters")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5 p-4">
            <form onSubmit={start} className="space-y-5">
              <div className="grid grid-cols-3 gap-3">
                {(["rows", "cols", "resultCount"] as const).map((name) => (
                  <div key={name} className="space-y-1.5">
                    <Label htmlFor={name}>{t(name)}</Label>
                    <Input
                      id={name}
                      type="number"
                      {...form.register(name, {
                        valueAsNumber: true,
                        onChange: (event) => {
                          if (name === "rows") clearCutoutForSize(Number(event.target.value), form.getValues("cols"));
                          if (name === "cols") clearCutoutForSize(form.getValues("rows"), Number(event.target.value));
                        },
                      })}
                      aria-invalid={Boolean(form.formState.errors[name])}
                    />
                  </div>
                ))}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="generatorMode">{t("generatorMode")}</Label>
                <Controller
                  control={form.control}
                  name="generatorMode"
                  render={({ field }) => (
                    <Select name={field.name} value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger
                        id="generatorMode"
                        ref={field.ref}
                        onBlur={field.onBlur}
                        aria-describedby={generatorMode === "optimal" ? "optimalGeneratorHelp" : undefined}
                        className="w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="optimal">{t("optimalGenerator")}</SelectItem>
                        <SelectItem value="standard">{t("standardGenerator")}</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
                {generatorMode === "optimal" && (
                  <p id="optimalGeneratorHelp" className="text-xs text-muted-foreground">
                    {t("optimalGeneratorHelp")}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="filter">{t("dictionary")}</Label>
                <Controller
                  control={form.control}
                  name="dictionaryFilterId"
                  render={({ field }) => (
                    <Select
                      value={field.value || ALL_DICTIONARY}
                      onValueChange={(value) => {
                        // Radix's form control can report an empty value for an unavailable saved dictionary.
                        if (value) field.onChange(value === ALL_DICTIONARY ? "" : value);
                      }}
                    >
                      <SelectTrigger id="filter" ref={field.ref} onBlur={field.onBlur} className="w-full">
                        <SelectValue>
                          {filters.find(({ id }) => id === field.value)?.name ?? (field.value || t("allRussian"))}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={ALL_DICTIONARY}>{t("allRussian")}</SelectItem>
                        {filters.map(({ id, name }) => (
                          <SelectItem key={id} value={id}>
                            {name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">{t("pictures")}</legend>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={pictureMode === "auto" ? "default" : "outline"}
                    onClick={() => form.setValue("pictureMode", "auto")}
                  >
                    {t("auto")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={pictureMode === "manual" ? "default" : "outline"}
                    onClick={() => form.setValue("pictureMode", "manual")}
                  >
                    {t("manual")}
                  </Button>
                </div>
                {pictureMode === "auto" ? (
                  <Input type="number" {...form.register("pictureCount", { valueAsNumber: true })} />
                ) : (
                  <Input aria-label={t("pictures")} placeholder="3×3, 4×4" {...form.register("manualPictures")} />
                )}
              </fieldset>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">{t("cutout")}</legend>
                <fieldset className="flex flex-wrap gap-1">
                  <legend className="sr-only">{t("cutoutSizes")}</legend>
                  {sourceSizes.map(([size, dimensions]) => {
                    const current = rows === dimensions.rows && cols === dimensions.cols;
                    return (
                      <Button
                        key={size}
                        type="button"
                        size="sm"
                        variant={current ? "secondary" : "outline"}
                        aria-pressed={current}
                        onClick={() => {
                          if (current) return;
                          clearCutoutForSize(dimensions.rows, dimensions.cols);
                          form.setValue("rows", dimensions.rows);
                          form.setValue("cols", dimensions.cols);
                        }}
                      >
                        {size}
                      </Button>
                    );
                  })}
                </fieldset>
                {!availableCutouts.length && <p className="text-xs text-muted-foreground">{t("noCutoutsForSize")}</p>}
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: "none", mask: undefined } as const,
                    ...availableCutouts.map((mask) => ({ id: mask.id, mask })),
                  ].map(({ id, mask }) => (
                    <Button
                      key={id}
                      type="button"
                      variant="outline"
                      aria-pressed={cutoutPreset === id}
                      onClick={() => form.setValue("cutoutPresetId", id)}
                      className={`block h-auto min-h-16 rounded-lg whitespace-normal p-2 text-left text-xs font-normal ${cutoutPreset === id ? "border-primary bg-primary/5" : "hover:bg-muted"}`}
                    >
                      <PresetMark rows={rows} cols={cols} mask={mask} />
                      {t(`preset.${id}`)}
                    </Button>
                  ))}
                  {legacyCutout && (
                    <span className="flex items-center rounded-lg border border-primary bg-primary/5 p-2 text-xs">
                      {t("legacyCutout", { name: t(`preset.${legacyCutout}`) })}
                    </span>
                  )}
                </div>
              </fieldset>
              <div className="space-y-1.5">
                <Label htmlFor="seed">Seed</Label>
                <Input id="seed" placeholder={t("randomSeed")} {...form.register("seed")} />
              </div>
              {preflight && (
                <div className="rounded-lg border bg-muted/40 p-3 text-xs">
                  <p className="font-medium text-foreground">{t("dictionaryReady")}</p>
                  <p className="mt-1 text-muted-foreground">
                    {Object.entries(preflight.dictionaryCounts)
                      .map(([length, count]) => `${length}: ${count}`)
                      .join(" · ")}
                  </p>
                  <p className="mt-2 text-muted-foreground">
                    {t("forecast")}: {distribution}
                  </p>
                </div>
              )}
              {preflightError && <p className="text-sm text-destructive">{preflightError}</p>}
              <Button
                className="w-full"
                type="submit"
                disabled={!preflight || Boolean(active) || busyAction === "start"}
              >
                {busyAction === "start" ? <LoaderCircle className="animate-spin" /> : <Play />}
                {t("start")}
              </Button>
            </form>
          </CardContent>
        </Card>

        <section className="min-w-0 space-y-5">
          {job ? (
            <div className="rounded-xl border bg-background p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-semibold">{t("job", { id: job.id })}</h2>
                    <Badge variant="outline">{t(`status.${job.status}`)}</Badge>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t("progress", {
                      found: job.acceptedCount,
                      total: job.requestedCount,
                      attempts: job.attempts,
                      phase: job.phase,
                    })}
                  </p>
                  <p className="mt-1 font-mono text-xs text-muted-foreground">Seed: {job.seed}</p>
                </div>
                <div className="flex gap-2">
                  {active && (
                    <Button
                      variant="outline"
                      onClick={async () => {
                        await fetch(`/api/template-generator/jobs/${job.id}`, { method: "DELETE" });
                        setJob({ ...job, status: "cancelled", progress: 100 });
                      }}
                    >
                      <Square />
                      {t("cancel")}
                    </Button>
                  )}
                  {!readOnly && (
                    <Button
                      variant="outline"
                      onClick={() => void repeat()}
                      disabled={Boolean(active) || busyAction === "start"}
                    >
                      <RotateCcw />
                      {t("repeat")}
                    </Button>
                  )}
                </div>
              </div>
              <div className="mt-4 h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full bg-primary transition-[width] duration-300"
                  style={{ width: `${job.progress}%` }}
                />
              </div>
              {job.error && <p className="mt-2 text-sm text-destructive">{job.error}</p>}
            </div>
          ) : (
            <div className="grid min-h-72 place-items-center rounded-xl border border-dashed text-center text-muted-foreground">
              <div>
                <Play className="mx-auto mb-3 size-8" />
                <p>{t("empty")}</p>
              </div>
            </div>
          )}

          {items.length > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b pb-4">
                <span className="mr-auto text-sm text-muted-foreground">{t("selected", { count: selected.size })}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!selected.size || busyAction === "zip"}
                  onClick={() => void downloadZip(false)}
                >
                  <Download />
                  {t("downloadSelected")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busyAction === "zip"}
                  onClick={() => void downloadZip(true)}
                >
                  <Download />
                  {t("downloadAll")}
                </Button>
                <Select
                  value={issueId || NO_ISSUE}
                  onValueChange={(value) => setIssueId(value === NO_ISSUE ? "" : value)}
                >
                  <SelectTrigger aria-label={t("chooseIssue")} size="sm" className="max-w-64 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_ISSUE}>{t("chooseIssue")}</SelectItem>
                    {issues.map(({ id, edition, name }) => (
                      <SelectItem key={id} value={id}>
                        {edition} — {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  disabled={!selected.size || !issueId || busyAction === "append"}
                  onClick={() => void append()}
                >
                  {t("addToIssue")}
                </Button>
              </div>
              <ResultsGallery
                items={items}
                selected={selected}
                rejected={rejected}
                onSelectedChange={toggleSelected}
                onReject={reject}
              />
            </>
          )}
          {message && (
            <div className="flex items-center justify-between rounded-lg border bg-background px-3 py-2 text-sm">
              <span>{message}</span>
              <Button size="icon" variant="ghost" onClick={() => setMessage(null)}>
                <X />
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
