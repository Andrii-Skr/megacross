"use client";

import type { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  getScanwordEditionSvgLayoutSettingsAction,
  getScanwordFillArchivesAction,
  getScanwordFillSettingsAction,
  getScanwordIssueSvgSettingsAction,
  listScanwordSvgFontsAction,
  saveScanwordEditionSvgLayoutSettingsAction,
  saveScanwordFillSettingsAction,
  saveScanwordIssueSvgSettingsAction,
} from "@/app/actions/scanwords";
import { getActionErrorMeta } from "@/lib/action-error";
import {
  DEFAULT_FILL_SETTINGS,
  type FillArchiveItem,
  type FillFinalizePayload,
  type FillJobState,
  type FillJobStatus,
  type FillMaskCandidate,
  type FillOverrides,
  type FillReviewDefinitionOption,
  type FillReviewPayload,
  type FillSettings,
  type FillSpeedOption,
  type FillSpeedPreset,
  type FillTemplateStatus,
  normalizeFillSettings,
  SPEED_PRESETS,
  type SvgFontItem,
  type TemplateSetupPayload,
} from "../model";

type TranslateFn = ReturnType<typeof useTranslations>;

type UseScanwordFillParams = {
  canCreateVectors?: boolean;
  selectedEditionId: number | null;
  selectedIssueId: string | null;
  selectedTemplateId: number | null;
  filesSignature: string;
  crossApiBase: string;
  templateSetup: TemplateSetupPayload | null;
  t: TranslateFn;
};

const DEFINITIONS_DIFFICULTY_BATCH_SIZE = 5000;
const FILL_START_TIMEOUT_MS = 15_000;
const HTTP_STATUS_MESSAGE_RE = /^HTTP\s+\d{3}$/i;

export function localizeFillError(error: string | null | undefined, t: TranslateFn): string | null {
  if (!error) return null;
  const raw = String(error).trim();
  if (!raw) return null;
  const normalized = raw.toLowerCase();

  if (normalized === "no-solution") return t("scanwordsFillErrorNoSolution");
  if (normalized === "forward-check") return t("scanwordsFillErrorForwardCheck");
  if (normalized === "zero-pick") return t("scanwordsFillErrorZeroPick");
  if (normalized === "aborted (maxms)") return t("scanwordsFillErrorTimeLimit");
  if (normalized === "aborted (maxnodes)") return t("scanwordsFillErrorNodeLimit");
  if (normalized.startsWith("aborted")) return t("scanwordsFillErrorAborted");

  const exactKey = {
    "invalid-template-setup": "scanwordsFillErrorInvalidTemplateSetup",
    "invalid template": "scanwordsFillErrorInvalidTemplate",
    "template file not found": "scanwordsFillErrorTemplateFileNotFound",
    "no valid templates to fill": "scanwordsFillErrorNoValidTemplates",
    "no templates were solved": "scanwordsFillErrorNoTemplatesSolved",
    "issue not found": "scanwordsFillErrorIssueNotFound",
    "filter template is not set for this issue": "scanwordsFillErrorFilterTemplateNotSet",
    "filter template not found": "scanwordsFillErrorFilterTemplateNotFound",
    "no uploaded templates for this issue": "scanwordsFillErrorNoUploadedTemplates",
    "uploaded template files not found on disk": "scanwordsFillErrorUploadedFilesMissing",
    "dictionary is empty for selected template": "scanwordsFillErrorDictionaryEmpty",
    "failed to create or load fill job": "scanwordsFillErrorJobUnavailable",
    "template is not available for regeneration": "scanwordsFillErrorTemplateUnavailable",
    "review changed during regeneration; reload and try again": "scanwordsFillErrorReviewChanged",
  }[normalized];
  if (exactKey) return t(exactKey);

  let match = raw.match(/^Template (.+): fixed slot (\d+) was not found$/i);
  if (match) return t("scanwordsFillErrorFixedSlotNotFound", { template: match[1], slot: match[2] });

  match = raw.match(/^Template (.+): fixed word (.+) does not match slot length (\d+)$/i);
  if (match) {
    return t("scanwordsFillErrorFixedWordLength", {
      template: match[1],
      word: match[2],
      length: match[3],
    });
  }

  match = raw.match(/^Template (.+): fixed word (.+) is not available in dictionary$/i);
  if (match) return t("scanwordsFillErrorFixedWordMissing", { template: match[1], word: match[2] });

  match = raw.match(/^Template (.+): fixed words conflict at cell \((\d+),(\d+)\)$/i);
  if (match) {
    return t("scanwordsFillErrorFixedWordsConflict", {
      template: match[1],
      row: match[2],
      column: match[3],
    });
  }

  match = raw.match(/^Template (.+): fixed letters make slot (\d+) unsatisfiable$/i);
  if (match) return t("scanwordsFillErrorFixedLetters", { template: match[1], slot: match[2] });

  match = raw.match(/^Template (.+): keyword (.+) is longer than available letter cells$/i);
  if (match) return t("scanwordsFillErrorKeywordTooLong", { template: match[1], keyword: match[2] });

  match = raw.match(/^Template (.+): keyword (.+) requires (\d+) distinct source words$/i);
  if (match) {
    return t("scanwordsFillErrorKeywordSources", {
      template: match[1],
      keyword: match[2],
      count: match[3],
    });
  }

  match = raw.match(/^Template (.+): keyword (.+) cannot be embedded into the template$/i);
  if (match) return t("scanwordsFillErrorKeywordPlacement", { template: match[1], keyword: match[2] });

  match = raw.match(/^Template (.+): numbered clues require eight distinct dictionary words$/i);
  if (match) return t("scanwordsNumberedClueIncompleteTemplate", { template: match[1] });

  match = raw.match(/^Template (.+): numbered clue word (\d+) is unavailable in dictionary$/i);
  if (match) return t("scanwordsNumberedClueUnavailableWord", { template: match[1], number: match[2] });

  match = raw.match(/^Template (.+): could not place all eight numbered clues$/i);
  if (match) return t("scanwordsNumberedCluePlacement", { template: match[1] });

  match = raw.match(/^Template (.+): numbered clue word (\d+) changed$/i);
  if (match) return t("scanwordsNumberedClueChanged", { template: match[1], number: match[2] });

  match = raw.match(/^Template (.+): numbered clue (\d+) is already used$/i);
  if (match) return t("scanwordsReviewDuplicateNumberedClue", { template: match[1], number: match[2] });

  match = raw.match(/^Template (.+): invalid numbered clue in slot (\d+)$/i);
  if (match) return t("scanwordsReviewInvalidNumberedClue", { template: match[1], slot: match[2] });

  match = raw.match(/^Template (.+): Slot (\d+): image is required for photo definition$/i);
  if (match) return t("scanwordsFillErrorPhotoRequired", { template: match[1], slot: match[2] });

  match = raw.match(/^Template (.+): Slot (\d+): definition is required$/i);
  if (match) return t("scanwordsFillErrorDefinitionRequired", { template: match[1], slot: match[2] });

  match = raw.match(/^Template (.+): Template (\d+): word is empty$/i);
  if (match) return t("scanwordsFillErrorWordRequired", { template: match[1], slot: match[2] });

  match = raw.match(/^Template (.+): Slot (\d+): word length (\d+) does not match (\d+)$/i);
  if (match) {
    return t("scanwordsFillErrorWordLength", {
      template: match[1],
      slot: match[2],
      actual: match[3],
      expected: match[4],
    });
  }

  match = raw.match(/^Template (.+): Slot (\d+): word must contain letters only$/i);
  if (match) return t("scanwordsFillErrorWordLettersOnly", { template: match[1], slot: match[2] });

  match = raw.match(/^Template (.+): definition for slot (\d+) exceeds (\d+) symbols(?: for shared clue cell (.+))?$/i);
  if (match) {
    return t("scanwordsFillErrorDefinitionTooLong", {
      template: match[1],
      slot: match[2],
      limit: match[3],
    });
  }

  match = raw.match(/^Template (.+): definitions total exceeds (\d+) symbols for clue cell (.+)$/i);
  if (match) return t("scanwordsFillErrorDefinitionsTooLong", { template: match[1], limit: match[2] });

  match = raw.match(/^Template (.+): word (.+) has conflicting definitions$/i);
  if (match) return t("scanwordsFillErrorConflictingDefinitions", { template: match[1], word: match[2] });

  match = raw.match(/^Template (.+): word (.+) duplicates slot (\d+)$/i);
  if (match) {
    return t("scanwordsFillErrorDuplicateWord", {
      template: match[1],
      word: match[2],
      slot: match[3],
    });
  }

  match = raw.match(/^Template (.+): definition for slot (\d+) duplicates slot (\d+)$/i);
  if (match) {
    return t("scanwordsFillErrorDuplicateDefinition", {
      template: match[1],
      slot: match[2],
      duplicateSlot: match[3],
    });
  }

  match = raw.match(/^Template (.+): definition for slot (\d+) duplicates template (.+) slot (\d+)$/i);
  if (match) {
    return t("scanwordsFillErrorDuplicateDefinitionTemplate", {
      template: match[1],
      slot: match[2],
      duplicateTemplate: match[3],
      duplicateSlot: match[4],
    });
  }

  match = raw.match(/^Template (.+): word (.+) in slot (\d+) duplicates neighboring template (.+) slot (\d+)$/i);
  if (match) {
    return t("scanwordsFillErrorDuplicateNeighborWord", {
      template: match[1],
      word: match[2],
      slot: match[3],
      duplicateTemplate: match[4],
      duplicateSlot: match[5],
    });
  }

  match = raw.match(/^Template (.+): image (.+) not found for slot (\d+)$/i);
  if (match) return t("scanwordsFillErrorImageNotFound", { template: match[1], slot: match[3] });

  match = raw.match(/^Template (.+): image (.+) does not belong to slot (\d+) word$/i);
  if (match) return t("scanwordsFillErrorImageWrongWord", { template: match[1], slot: match[3] });

  match = raw.match(/^Template (.+): photo area is missing for slot (\d+)$/i);
  if (match) return t("scanwordsFillErrorPhotoAreaMissing", { template: match[1], slot: match[2] });

  match = raw.match(/^Template (.+): image (.+) ratio does not match slot (\d+)$/i);
  if (match) return t("scanwordsFillErrorImageRatio", { template: match[1], slot: match[3] });

  match = raw.match(/^Template (.+): image file is missing for slot (\d+)$/i);
  if (match) return t("scanwordsFillErrorImageFileMissing", { template: match[1], slot: match[2] });

  if (
    normalized.startsWith("native csp solver is not available") ||
    normalized.startsWith("native dlx solver is not available")
  ) {
    return t("scanwordsFillErrorSolverUnavailable");
  }

  if (
    normalized.startsWith("unknown direction byte") ||
    normalized.startsWith("unexpected byte") ||
    normalized.startsWith("truncated marker") ||
    normalized.startsWith("bad dimensions from marker") ||
    normalized === "file is not shablon format" ||
    normalized.startsWith("unsupported template type") ||
    normalized.startsWith("bad row count") ||
    normalized.startsWith("row ") ||
    normalized.startsWith("invalid char")
  ) {
    return t("scanwordsFillErrorInvalidTemplate");
  }

  return t("scanwordsFillErrorUnknownDetails", { error: raw });
}

export function buildFillOverrides(fillSettings: FillSettings, selectedTemplateId: number | null): FillOverrides {
  const normalized = normalizeFillSettings(fillSettings);
  const preset = SPEED_PRESETS[normalized.speedPreset];
  const filterTemplateId =
    typeof selectedTemplateId === "number" && Number.isFinite(selectedTemplateId) && selectedTemplateId > 0
      ? Math.floor(selectedTemplateId)
      : undefined;
  return {
    maxNodes: preset.maxNodes,
    shuffle: true,
    unique: true,
    lcv: true,
    style: "corel",
    explainFail: true,
    noDefs: true,
    requireNative: true,
    definitionLimits: {
      maxPerCell: normalized.definitionMaxPerCell,
      maxPerHalfCell: normalized.definitionMaxPerHalfCell,
    },
    ...(filterTemplateId !== undefined ? { filterTemplateId } : {}),
  };
}

function normalizeDifficultyValue(value: unknown): number | null {
  if (!Number.isFinite(value as number)) return null;
  return Math.trunc(value as number);
}

function normalizeDefinitionOptionsWithDifficulties(
  options: FillReviewDefinitionOption[],
  difficultyById: Map<string, number>,
): FillReviewDefinitionOption[] {
  return options.map((option) => {
    const opredId = option.opredId ? String(option.opredId) : null;
    const difficultyFromMap = opredId ? difficultyById.get(opredId) : undefined;
    return {
      opredId,
      text: option.text,
      difficulty: normalizeDifficultyValue(difficultyFromMap ?? option.difficulty),
    };
  });
}

function collectMissingDefinitionDifficultyIds(payload: FillReviewPayload, cache: Map<string, number>): string[] {
  const missingIds = new Set<string>();
  for (const template of payload.templates) {
    for (const slot of template.slots) {
      for (const option of slot.definitionOptions) {
        if (!option.opredId) continue;
        const id = String(option.opredId);
        if (option.difficulty === undefined) {
          missingIds.add(id);
        } else if (option.difficulty === null) {
          cache.delete(id);
        } else {
          cache.set(id, option.difficulty);
        }
      }
    }
  }
  return [...missingIds];
}

function collectDefinitionOptionIdsFromCandidates(candidates: FillMaskCandidate[]): string[] {
  const ids = new Set<string>();
  for (const candidate of candidates) {
    for (const option of candidate.definitions) {
      if (!option.opredId) continue;
      ids.add(String(option.opredId));
    }
  }
  return [...ids];
}

async function fetchJsonWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ response: Response; data: unknown }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    const rawText = await response.text();
    if (!rawText) return { response, data: {} };
    try {
      return { response, data: JSON.parse(rawText) };
    } catch {
      return { response, data: { error: rawText } };
    }
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalizeReviewPayloadWithDifficulties(
  payload: FillReviewPayload,
  difficultyById: Map<string, number>,
): FillReviewPayload {
  return {
    ...payload,
    templates: payload.templates.map((template) => ({
      ...template,
      slots: template.slots.map((slot) => ({
        ...slot,
        definitionOptions: normalizeDefinitionOptionsWithDifficulties(slot.definitionOptions, difficultyById),
      })),
    })),
  };
}

function normalizeCandidatesWithDifficulties(
  candidates: FillMaskCandidate[],
  difficultyById: Map<string, number>,
): FillMaskCandidate[] {
  return candidates.map((candidate) => ({
    ...candidate,
    definitions: normalizeDefinitionOptionsWithDifficulties(candidate.definitions, difficultyById),
  }));
}

function extractApiErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== "object") {
    if (error instanceof Error) {
      const message = error.message.trim();
      if (message && !HTTP_STATUS_MESSAGE_RE.test(message)) return message;
    }
    return null;
  }

  const withPayload = error as { payload?: unknown; message?: unknown };
  const payload = withPayload.payload;
  if (payload && typeof payload === "object") {
    const payloadObj = payload as { message?: unknown; error?: unknown };
    const payloadMessage =
      typeof payloadObj.message === "string" && payloadObj.message.trim().length > 0
        ? payloadObj.message.trim()
        : typeof payloadObj.error === "string" && payloadObj.error.trim().length > 0
          ? payloadObj.error.trim()
          : null;
    if (payloadMessage) return payloadMessage;
  }

  if (typeof withPayload.message === "string" && withPayload.message.trim().length > 0) {
    const message = withPayload.message.trim();
    if (!HTTP_STATUS_MESSAGE_RE.test(message)) return message;
  }

  return null;
}

function normalizeDefinitionLimitInput(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const normalized = Math.trunc(value);
  if (normalized < 1) return 1;
  if (normalized > 1024) return 1024;
  return normalized;
}

function normalizeSvgFontPtInput(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < 1) return 1;
  if (value > 72) return 72;
  return Math.round(value * 1000) / 1000;
}

function normalizeSvgTypographyPercentInput(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const normalized = Math.trunc(value);
  if (normalized < 40) return 40;
  if (normalized > 200) return 200;
  return normalized;
}

function normalizeCellSizeMmInput(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  const rounded = Number(value.toFixed(3));
  return rounded > 0 ? rounded : fallback;
}

export function useScanwordFill({
  canCreateVectors = true,
  selectedEditionId,
  selectedIssueId,
  selectedTemplateId,
  filesSignature,
  crossApiBase,
  templateSetup,
  t,
}: UseScanwordFillParams) {
  const [fillJob, setFillJob] = useState<FillJobState | null>(null);
  const [fillStarting, setFillStarting] = useState(false);
  const [fillError, setFillError] = useState<string | null>(null);
  const [fillSettings, setFillSettings] = useState<FillSettings>(DEFAULT_FILL_SETTINGS);
  const [settingsDraft, setSettingsDraft] = useState<FillSettings>(DEFAULT_FILL_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [svgFonts, setSvgFonts] = useState<SvgFontItem[]>([]);
  const [svgFontsLoading, setSvgFontsLoading] = useState(false);
  const [fontUploading, setFontUploading] = useState(false);
  const [latestArchiveOnly, setLatestArchiveOnly] = useState(true);
  const [archivesDialogOpen, setArchivesDialogOpen] = useState(false);
  const [archivesLoading, setArchivesLoading] = useState(false);
  const [archivesError, setArchivesError] = useState<string | null>(null);
  const [archives, setArchives] = useState<FillArchiveItem[]>([]);
  const [latestAvailableArchiveUrl, setLatestAvailableArchiveUrl] = useState<string | null>(null);
  const [templateList, setTemplateList] = useState<FillTemplateStatus[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewFinalizing, setReviewFinalizing] = useState(false);
  const [regeneratingTemplateKey, setRegeneratingTemplateKey] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewData, setReviewData] = useState<FillReviewPayload | null>(null);
  const prevIssueIdRef = useRef<string | null | undefined>(undefined);
  const prevTemplateIdRef = useRef<number | null | undefined>(undefined);
  const prevFilesSignatureRef = useRef<string | undefined>(undefined);
  const loadedReviewJobIdRef = useRef<string | null>(null);
  const definitionDifficultyCacheRef = useRef<Map<string, number>>(new Map());
  const fillRequestContext = useMemo(
    () => ({ selectedEditionId, selectedIssueId, selectedTemplateId, filesSignature }),
    [selectedEditionId, selectedIssueId, selectedTemplateId, filesSignature],
  );
  const requestContextRef = useRef<typeof fillRequestContext | null>(fillRequestContext);
  useEffect(() => {
    requestContextRef.current = fillRequestContext;
    return () => {
      requestContextRef.current = null;
    };
  }, [fillRequestContext]);

  const normalizeFillJob = useCallback((raw: unknown): FillJobState | null => {
    if (!raw || typeof raw !== "object") return null;
    const data = raw as Partial<FillJobState> & { id?: string | number; status?: string; progress?: number };
    if (!data.id) return null;
    const status =
      data.status === "queued" ||
      data.status === "running" ||
      data.status === "review" ||
      data.status === "done" ||
      data.status === "error"
        ? data.status
        : "queued";
    const templates = Array.isArray(data.templates)
      ? data.templates
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const row = item as Partial<FillTemplateStatus> & {
              order?: number | null;
              sourceName?: string | null;
              key?: string | number | null;
            };
            if (!row.name) return null;
            const tStatus =
              row.status === "pending" || row.status === "running" || row.status === "done" || row.status === "error"
                ? row.status
                : "pending";
            return {
              key: row.key != null ? String(row.key) : null,
              name: String(row.name),
              status: tStatus,
              error: row.error ?? null,
              order: typeof row.order === "number" ? row.order : null,
              sourceName: typeof row.sourceName === "string" ? row.sourceName : null,
            } as FillTemplateStatus;
          })
          .filter((row): row is FillTemplateStatus => Boolean(row))
      : null;
    return {
      id: String(data.id),
      status,
      progress: Number.isFinite(data.progress as number) ? Number(data.progress) : 0,
      currentTemplate: data.currentTemplate ?? null,
      completedTemplates: data.completedTemplates ?? null,
      totalTemplates: data.totalTemplates ?? null,
      error: data.error ?? null,
      templates,
      archiveReady: typeof data.archiveReady === "boolean" ? data.archiveReady : null,
    };
  }, []);

  const normalizeReviewPayload = useCallback((raw: unknown): FillReviewPayload | null => {
    if (!raw || typeof raw !== "object") return null;
    const data = raw as Partial<FillReviewPayload>;
    if (data.version !== 1 || !data.issue || !Array.isArray(data.templates)) return null;
    return data as FillReviewPayload;
  }, []);

  const ensureDefinitionDifficulties = useCallback(async (ids: string[]): Promise<Map<string, number>> => {
    const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0)));
    if (!uniqueIds.length) return new Map();

    const missingIds = uniqueIds.filter((id) => !definitionDifficultyCacheRef.current.has(id));

    if (missingIds.length > 0) {
      for (let offset = 0; offset < missingIds.length; offset += DEFINITIONS_DIFFICULTY_BATCH_SIZE) {
        const idsChunk = missingIds.slice(offset, offset + DEFINITIONS_DIFFICULTY_BATCH_SIZE);
        try {
          const res = await fetch("/api/dictionary/definitions-difficulty", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: idsChunk }),
          });
          const data = await res.json();
          if (!res.ok || !Array.isArray(data?.items)) continue;
          for (const item of data.items as Array<{ id?: unknown; difficulty?: unknown }>) {
            if (typeof item?.id !== "string" || item.id.length === 0) continue;
            const difficulty = normalizeDifficultyValue(item.difficulty);
            if (difficulty == null) continue;
            definitionDifficultyCacheRef.current.set(item.id, difficulty);
          }
        } catch {
          // Ignore network errors.
        }
      }
    }

    const result = new Map<string, number>();
    for (const id of uniqueIds) {
      const difficulty = definitionDifficultyCacheRef.current.get(id);
      if (typeof difficulty !== "number") continue;
      result.set(id, difficulty);
    }
    return result;
  }, []);

  const resetFillState = useCallback(() => {
    setFillJob(null);
    setFillStarting(false);
    setFillError(null);
    setTemplateList([]);
    setReviewOpen(false);
    setReviewLoading(false);
    setReviewFinalizing(false);
    setRegeneratingTemplateKey(null);
    setReviewError(null);
    setReviewData(null);
    loadedReviewJobIdRef.current = null;
    definitionDifficultyCacheRef.current.clear();
  }, []);

  useEffect(() => {
    if (prevIssueIdRef.current === selectedIssueId) return;
    prevIssueIdRef.current = selectedIssueId;
    setFillJob(null);
    setFillStarting(false);
    setFillError(null);
    setFillSettings(DEFAULT_FILL_SETTINGS);
    setSettingsDraft(DEFAULT_FILL_SETTINGS);
    setSvgFonts([]);
    setSvgFontsLoading(false);
    setFontUploading(false);
    setLatestArchiveOnly(true);
    setArchivesDialogOpen(false);
    setArchivesLoading(false);
    setArchivesError(null);
    setArchives([]);
    setLatestAvailableArchiveUrl(null);
    setTemplateList([]);
    setReviewOpen(false);
    setReviewLoading(false);
    setReviewFinalizing(false);
    setRegeneratingTemplateKey(null);
    setReviewError(null);
    setReviewData(null);
    loadedReviewJobIdRef.current = null;
    definitionDifficultyCacheRef.current.clear();
  }, [selectedIssueId]);

  useEffect(() => {
    const next = selectedTemplateId ?? null;
    if (prevTemplateIdRef.current === undefined) {
      prevTemplateIdRef.current = next;
      return;
    }
    if (prevTemplateIdRef.current !== next) {
      prevTemplateIdRef.current = next;
      resetFillState();
    }
  }, [resetFillState, selectedTemplateId]);

  useEffect(() => {
    if (prevFilesSignatureRef.current === undefined) {
      prevFilesSignatureRef.current = filesSignature;
      return;
    }
    if (prevFilesSignatureRef.current !== filesSignature) {
      prevFilesSignatureRef.current = filesSignature;
      resetFillState();
    }
  }, [filesSignature, resetFillState]);

  useEffect(() => {
    let active = true;
    async function loadSettings() {
      if (!selectedIssueId) {
        if (!active) return;
        setFillSettings(DEFAULT_FILL_SETTINGS);
        setSettingsDraft(DEFAULT_FILL_SETTINGS);
        setSvgFonts([]);
        setSvgFontsLoading(false);
        return;
      }
      setSvgFontsLoading(canCreateVectors);
      try {
        const [savedFill, savedSvg, savedSvgLayout, fonts] = await Promise.all([
          getScanwordFillSettingsAction({ issueId: selectedIssueId }),
          canCreateVectors ? getScanwordIssueSvgSettingsAction({ issueId: selectedIssueId }) : null,
          canCreateVectors && selectedEditionId
            ? getScanwordEditionSvgLayoutSettingsAction({ editionId: selectedEditionId })
            : null,
          canCreateVectors ? listScanwordSvgFontsAction() : [],
        ]);
        if (!active) return;
        const normalized = normalizeFillSettings({
          ...(savedFill ?? {}),
          ...(savedSvg ?? {}),
          ...(savedSvgLayout ?? {}),
        });
        setFillSettings(normalized);
        setSettingsDraft(normalized);
        setSvgFonts(fonts);
      } catch {
        if (!active) return;
        setFillSettings(DEFAULT_FILL_SETTINGS);
        setSettingsDraft(DEFAULT_FILL_SETTINGS);
        setSvgFonts([]);
      } finally {
        if (active) setSvgFontsLoading(false);
      }
    }
    void loadSettings();
    return () => {
      active = false;
    };
  }, [canCreateVectors, selectedEditionId, selectedIssueId]);

  useEffect(() => {
    if (!selectedIssueId) return;
    let active = true;
    async function loadLatestJob() {
      try {
        const res = await fetch(`${crossApiBase}/api/fill/latest?issueId=${selectedIssueId}`);
        if (!res.ok) return;
        const data = await res.json();
        if (!active) return;
        const job = normalizeFillJob(data);
        if (job) setFillJob(job);
      } catch {
        // ignore job load errors
      }
    }
    loadLatestJob();
    return () => {
      active = false;
    };
  }, [crossApiBase, normalizeFillJob, selectedIssueId]);

  useEffect(() => {
    if (!selectedIssueId) {
      setLatestAvailableArchiveUrl(null);
      return;
    }
    if (fillJob?.archiveReady) {
      setLatestAvailableArchiveUrl(null);
      return;
    }
    let active = true;
    const loadLatestArchiveUrl = async () => {
      try {
        const list = await getScanwordFillArchivesAction({ issueId: selectedIssueId });
        if (!active) return;
        const first = list[0] ?? null;
        if (!first) {
          setLatestAvailableArchiveUrl(null);
          return;
        }
        const href = first.archiveFileName
          ? `${crossApiBase}/api/fill/${first.id}/archive?file=${encodeURIComponent(first.archiveFileName)}`
          : `${crossApiBase}/api/fill/${first.id}/archive`;
        setLatestAvailableArchiveUrl(href);
      } catch {
        if (active) setLatestAvailableArchiveUrl(null);
      }
    };
    void loadLatestArchiveUrl();
    return () => {
      active = false;
    };
  }, [crossApiBase, fillJob?.archiveReady, selectedIssueId]);

  const liveJobId = fillJob?.id ?? null;
  const fillStatus = fillJob?.status ?? null;
  const liveJobActive = fillStatus === "queued" || fillStatus === "running" || fillStatus === "review";

  const applyLiveJobUpdate = useCallback(
    (raw: unknown) => {
      const job = normalizeFillJob(raw);
      if (!job) return;
      setFillJob((current) =>
        current?.id === job.id && current.status !== "done" && current.status !== "error" ? job : current,
      );
    },
    [normalizeFillJob],
  );

  useEffect(() => {
    if (!liveJobId || !liveJobActive) return;
    const es = new EventSource(`${crossApiBase}/api/fill/${liveJobId}/stream`);
    es.onmessage = (event) => {
      try {
        applyLiveJobUpdate(JSON.parse(event.data));
      } catch {
        // ignore malformed event payloads
      }
    };
    // EventSource reconnects after transient network failures. Close it only
    // when this job finishes or the selected job changes.
    return () => {
      es.close();
    };
  }, [applyLiveJobUpdate, crossApiBase, liveJobActive, liveJobId]);

  useEffect(() => {
    if (fillStatus === "done" || fillStatus === "error") setReviewOpen(false);
  }, [fillStatus]);

  useEffect(() => {
    if (!liveJobId || !liveJobActive) return;
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch(`${crossApiBase}/api/fill/${liveJobId}`);
        if (!res.ok || !active) return;
        const data = await res.json();
        if (active) applyLiveJobUpdate(data);
      } catch {
        // ignore polling errors
      }
    };
    const interval = setInterval(poll, 5000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [applyLiveJobUpdate, crossApiBase, liveJobActive, liveJobId]);

  useEffect(() => {
    if (!fillJob?.id || fillJob.status !== "review") return;
    if (loadedReviewJobIdRef.current === fillJob.id && reviewData) return;
    let active = true;
    setReviewLoading(true);
    setReviewError(null);
    const load = async () => {
      try {
        const res = await fetch(`${crossApiBase}/api/fill/${fillJob.id}/review?includeDefinitionDifficulty=1`);
        const data = await res.json();
        if (!res.ok) {
          throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, payload: data });
        }
        if (!active) return;
        const normalized = normalizeReviewPayload(data);
        if (!normalized) {
          throw Object.assign(new Error("Invalid review payload"), { status: 500 });
        }
        const missingDifficultyIds = collectMissingDefinitionDifficultyIds(
          normalized,
          definitionDifficultyCacheRef.current,
        );
        const difficultyById = await ensureDefinitionDifficulties(missingDifficultyIds);
        if (!active) return;
        const normalizedWithDifficulties = normalizeReviewPayloadWithDifficulties(normalized, difficultyById);
        loadedReviewJobIdRef.current = fillJob.id;
        setReviewData(normalizedWithDifficulties);
      } catch (err) {
        if (!active) return;
        const { status } = getActionErrorMeta(err);
        const message = status === 403 ? t("forbidden") : t("scanwordsReviewLoadError");
        setReviewError(message);
        toast.error(message);
      } finally {
        if (active) setReviewLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [crossApiBase, ensureDefinitionDifficulties, fillJob?.id, fillJob?.status, normalizeReviewPayload, reviewData, t]);

  useEffect(() => {
    if (!fillJob?.templates) return;
    const withOrder = [...fillJob.templates];
    withOrder.sort((a, b) => {
      const aErr = a.status === "error";
      const bErr = b.status === "error";
      if (aErr !== bErr) return aErr ? -1 : 1;
      const ao = a.order ?? Number.MAX_SAFE_INTEGER;
      const bo = b.order ?? Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return a.name.localeCompare(b.name);
    });
    setTemplateList(withOrder);
  }, [fillJob?.templates]);

  const fillOverrides = useMemo<FillOverrides>(() => {
    return buildFillOverrides(fillSettings, selectedTemplateId);
  }, [fillSettings, selectedTemplateId]);

  const speedOptions = useMemo<FillSpeedOption[]>(
    () =>
      (["fast", "medium", "slow"] as const).map((value) => ({
        value,
        label: t(
          value === "fast"
            ? "scanwordsFillSpeedFast"
            : value === "medium"
              ? "scanwordsFillSpeedMedium"
              : "scanwordsFillSpeedSlow",
        ),
        maxNodes: SPEED_PRESETS[value].maxNodes,
      })),
    [t],
  );

  const fillStatusLabelByValue = useCallback(
    (status: FillJobStatus | null | undefined) => {
      switch (status) {
        case "queued":
          return t("scanwordsFillQueued");
        case "running":
          return t("scanwordsFillRunning");
        case "review":
          return t("scanwordsFillReview");
        case "done":
          return t("scanwordsFillDone");
        case "error":
          return t("scanwordsFillError");
        default:
          return "";
      }
    },
    [t],
  );

  const templateStatusLabel = useCallback(
    (status: FillTemplateStatus["status"]) => {
      switch (status) {
        case "running":
          return t("scanwordsTemplateRunning");
        case "done":
          return t("scanwordsTemplateDone");
        case "error":
          return t("scanwordsTemplateError");
        default:
          return t("scanwordsTemplatePending");
      }
    },
    [t],
  );

  const templateErrorText = useCallback((error?: string | null) => localizeFillError(error, t), [t]);

  const handleSettingsOpen = useCallback(() => {
    setSettingsDraft(fillSettings);
    setSettingsOpen(true);
  }, [fillSettings]);

  const handleSpeedPresetChange = useCallback((value: FillSpeedPreset) => {
    setSettingsDraft((prev) => ({ ...prev, speedPreset: value }));
  }, []);

  const handleDefinitionMaxPerCellChange = useCallback((value: number) => {
    setSettingsDraft((prev) => {
      const nextCell = normalizeDefinitionLimitInput(value, prev.definitionMaxPerCell);
      return {
        ...prev,
        definitionMaxPerCell: nextCell,
      };
    });
  }, []);

  const handleDefinitionMaxPerHalfCellChange = useCallback((value: number) => {
    setSettingsDraft((prev) => {
      const nextHalf = normalizeDefinitionLimitInput(value, prev.definitionMaxPerHalfCell);
      return {
        ...prev,
        definitionMaxPerHalfCell: Math.min(nextHalf, prev.definitionMaxPerCell),
      };
    });
  }, []);

  const handleTemplateCellSizeMmChange = useCallback((value: number) => {
    setSettingsDraft((prev) => ({
      ...prev,
      templateCellSizeMm: normalizeCellSizeMmInput(value, prev.templateCellSizeMm),
    }));
  }, []);

  const handleAnswerCellSizeMmChange = useCallback((value: number) => {
    setSettingsDraft((prev) => ({
      ...prev,
      answerCellSizeMm: normalizeCellSizeMmInput(value, prev.answerCellSizeMm),
    }));
  }, []);

  const handleType0CellSizeMmChange = useCallback((value: number) => {
    setSettingsDraft((prev) => ({
      ...prev,
      type0CellSizeMm: normalizeCellSizeMmInput(value, prev.type0CellSizeMm),
    }));
  }, []);

  const handleClueFontBasePtChange = useCallback((value: number) => {
    setSettingsDraft((prev) => {
      const nextBase = normalizeSvgFontPtInput(value, prev.clueFontBasePt);
      return {
        ...prev,
        clueFontBasePt: nextBase,
        clueFontMinPt: Math.min(prev.clueFontMinPt, nextBase),
      };
    });
  }, []);

  const handleClueFontMinPtChange = useCallback((value: number) => {
    setSettingsDraft((prev) => {
      const nextMin = normalizeSvgFontPtInput(value, prev.clueFontMinPt);
      return {
        ...prev,
        clueFontMinPt: Math.min(nextMin, prev.clueFontBasePt),
      };
    });
  }, []);

  const handleClueGlyphWidthPctChange = useCallback((value: number) => {
    setSettingsDraft((prev) => ({
      ...prev,
      clueGlyphWidthPct: normalizeSvgTypographyPercentInput(value, prev.clueGlyphWidthPct),
    }));
  }, []);

  const handleClueLineHeightPctChange = useCallback((value: number) => {
    setSettingsDraft((prev) => ({
      ...prev,
      clueLineHeightPct: normalizeSvgTypographyPercentInput(value, prev.clueLineHeightPct),
    }));
  }, []);

  const handleSvgPhotoCluesGrayscaleChange = useCallback((value: boolean) => {
    setSettingsDraft((prev) => ({
      ...prev,
      svgPhotoCluesGrayscale: value,
    }));
  }, []);

  const handleSvgFontIdChange = useCallback((value: string) => {
    setSettingsDraft((prev) => ({
      ...prev,
      svgFontId: value === "__none__" ? null : value,
    }));
  }, []);

  const handleSvgSystemFontFamilyChange = useCallback((value: string) => {
    setSettingsDraft((prev) => ({
      ...prev,
      svgSystemFontFamily: value,
    }));
  }, []);

  const handleUploadSvgFont = useCallback(
    async (file: File) => {
      setFontUploading(true);
      try {
        const formData = new FormData();
        formData.append("file", file, file.name);
        const response = await fetch("/api/upload/fonts", {
          method: "POST",
          body: formData,
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw Object.assign(new Error(`HTTP ${response.status}`), {
            status: response.status,
            payload,
          });
        }
        const font = payload?.font as SvgFontItem | undefined;
        const refreshedFonts = await listScanwordSvgFontsAction();
        setSvgFonts(refreshedFonts);
        if (font?.id) {
          setSettingsDraft((prev) => ({
            ...prev,
            svgFontId: font.id,
            svgSystemFontFamily: prev.svgSystemFontFamily?.trim().length
              ? prev.svgSystemFontFamily
              : (font.familyName ?? prev.svgSystemFontFamily),
          }));
        }
        toast.success(t("scanwordsSvgFontUploadSuccess"));
      } catch (error) {
        const code = (error as { payload?: { errorCode?: string } })?.payload?.errorCode;
        toast.error(
          t(
            code === "UPLOAD_UNSUPPORTED_FORMAT" || code === "UPLOAD_INVALID_FONT"
              ? "scanwordsSvgFontFormatUnsupported"
              : "scanwordsSvgFontUploadError",
          ),
        );
      } finally {
        setFontUploading(false);
      }
    },
    [t],
  );

  const handleSettingsSave = useCallback(async () => {
    if (!selectedEditionId || !selectedIssueId) return;
    setSettingsSaving(true);
    try {
      const normalized = normalizeFillSettings(settingsDraft);
      const [savedFill, savedSvg, savedSvgLayout] = await Promise.all([
        saveScanwordFillSettingsAction({
          issueId: selectedIssueId,
          speedPreset: normalized.speedPreset,
          definitionMaxPerCell: normalized.definitionMaxPerCell,
          definitionMaxPerHalfCell: Math.min(normalized.definitionMaxPerHalfCell, normalized.definitionMaxPerCell),
        }),
        canCreateVectors
          ? saveScanwordIssueSvgSettingsAction({
              issueId: selectedIssueId,
              clueFontBasePt: normalized.clueFontBasePt,
              clueFontMinPt: normalized.clueFontMinPt,
              clueGlyphWidthPct: normalized.clueGlyphWidthPct,
              clueLineHeightPct: normalized.clueLineHeightPct,
              photoCluesGrayscale: normalized.svgPhotoCluesGrayscale,
              fontId: normalized.svgFontId,
              systemFontFamily: normalized.svgSystemFontFamily,
            })
          : null,
        canCreateVectors
          ? saveScanwordEditionSvgLayoutSettingsAction({
              editionId: selectedEditionId,
              templateCellSizeMm: normalized.templateCellSizeMm,
              answerCellSizeMm: normalized.answerCellSizeMm,
              type0CellSizeMm: normalized.type0CellSizeMm,
            })
          : null,
      ]);
      const applied = normalizeFillSettings({
        ...(savedFill ?? {}),
        ...(savedSvg ?? {}),
        ...(savedSvgLayout ?? {}),
      });
      setFillSettings(applied);
      setSettingsDraft(applied);
      setSettingsOpen(false);
      toast.success(t("scanwordsFillSettingsSaved"));
    } catch {
      toast.error(t("scanwordsFillSettingsError"));
    } finally {
      setSettingsSaving(false);
    }
  }, [canCreateVectors, selectedEditionId, selectedIssueId, settingsDraft, t]);

  const openArchivesDialog = useCallback(async () => {
    if (!selectedIssueId) return;
    setArchivesDialogOpen(true);
    setArchivesLoading(true);
    setArchivesError(null);
    try {
      const data = await getScanwordFillArchivesAction({ issueId: selectedIssueId });
      setArchives(data);
    } catch {
      setArchives([]);
      setArchivesError(t("scanwordsFillArchiveHistoryError"));
    } finally {
      setArchivesLoading(false);
    }
  }, [selectedIssueId, t]);

  const handleLatestArchiveOnlyChange = useCallback(
    (checked: boolean) => {
      setLatestArchiveOnly(checked);
      if (!checked) {
        void openArchivesDialog();
      }
    },
    [openArchivesDialog],
  );

  const handleFillStart = useCallback(async () => {
    if (!selectedIssueId) return;
    const requestContext = requestContextRef.current;
    setFillStarting(true);
    setFillError(null);
    try {
      const { response, data } = await fetchJsonWithTimeout(
        `${crossApiBase}/api/fill/start`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ issueId: selectedIssueId, options: fillOverrides, templateSetup }),
        },
        FILL_START_TIMEOUT_MS,
      );
      if (requestContextRef.current !== requestContext) return;
      if (!response.ok) {
        throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status, payload: data });
      }
      const job = normalizeFillJob(data);
      if (job) setFillJob(job);
    } catch (err) {
      if (requestContextRef.current !== requestContext) return;
      const { status } = getActionErrorMeta(err);
      const apiMessage = extractApiErrorMessage(err);
      const message =
        status === 403 ? t("forbidden") : (localizeFillError(apiMessage, t) ?? t("scanwordsFillStartError"));
      setFillError(message);
      toast.error(message);
    } finally {
      if (requestContextRef.current === requestContext) setFillStarting(false);
    }
  }, [crossApiBase, fillOverrides, normalizeFillJob, selectedIssueId, t, templateSetup]);

  const requestWordCandidates = useCallback(
    async (params: {
      templateKey: string;
      slotId: number;
      mask: string;
      limit?: number;
    }): Promise<FillMaskCandidate[]> => {
      if (!fillJob?.id) return [];
      const res = await fetch(`${crossApiBase}/api/fill/${fillJob.id}/candidates`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (!res.ok) {
        throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, payload: data });
      }
      const candidates = Array.isArray(data?.candidates) ? (data.candidates as FillMaskCandidate[]) : [];
      const definitionIds = collectDefinitionOptionIdsFromCandidates(candidates);
      const difficultyById = await ensureDefinitionDifficulties(definitionIds);
      return normalizeCandidatesWithDifficulties(candidates, difficultyById);
    },
    [crossApiBase, ensureDefinitionDifficulties, fillJob?.id],
  );

  const finalizeReview = useCallback(
    async (payload: FillFinalizePayload) => {
      if (!canCreateVectors || !fillJob?.id) return;
      const requestContext = requestContextRef.current;
      setReviewFinalizing(true);
      setReviewError(null);
      try {
        const res = await fetch("/api/scanwords/fill/finalize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jobId: fillJob.id,
            payload: {
              ...payload,
              definitionLimits: {
                maxPerCell: fillSettings.definitionMaxPerCell,
                maxPerHalfCell: fillSettings.definitionMaxPerHalfCell,
              },
              svgTypography: {
                clueFontBasePt: fillSettings.clueFontBasePt,
                clueFontMinPt: fillSettings.clueFontMinPt,
                clueGlyphWidthPct: fillSettings.clueGlyphWidthPct,
                clueLineHeightPct: fillSettings.clueLineHeightPct,
                photoCluesGrayscale: fillSettings.svgPhotoCluesGrayscale,
                fontId: fillSettings.svgFontId,
                systemFontFamily: fillSettings.svgSystemFontFamily,
              },
              svgLayout: {
                templateCellSizeMm: fillSettings.templateCellSizeMm,
                answerCellSizeMm: fillSettings.answerCellSizeMm,
                type0CellSizeMm: fillSettings.type0CellSizeMm,
              },
            },
          }),
        });
        const data = await res.json();
        if (requestContextRef.current !== requestContext) return;
        if (!res.ok) {
          throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, payload: data });
        }
        const nextJob = normalizeFillJob(data);
        if (nextJob) {
          setFillJob(nextJob);
          if (nextJob.status !== "review") {
            setReviewOpen(false);
          }
        }
      } catch (err) {
        if (requestContextRef.current !== requestContext) return;
        const { status } = getActionErrorMeta(err);
        const apiMessage = extractApiErrorMessage(err);
        const message =
          status === 403 ? t("forbidden") : (localizeFillError(apiMessage, t) ?? t("scanwordsReviewFinalizeError"));
        setReviewError(message);
        toast.error(message);
        throw err;
      } finally {
        if (requestContextRef.current === requestContext) setReviewFinalizing(false);
      }
    },
    [
      canCreateVectors,
      fillJob?.id,
      fillSettings.definitionMaxPerCell,
      fillSettings.definitionMaxPerHalfCell,
      fillSettings.clueFontBasePt,
      fillSettings.clueFontMinPt,
      fillSettings.clueGlyphWidthPct,
      fillSettings.clueLineHeightPct,
      fillSettings.svgPhotoCluesGrayscale,
      fillSettings.svgFontId,
      fillSettings.svgSystemFontFamily,
      fillSettings.templateCellSizeMm,
      fillSettings.answerCellSizeMm,
      fillSettings.type0CellSizeMm,
      normalizeFillJob,
      t,
    ],
  );

  const fillProgress = fillJob?.progress ?? 0;
  const fillCompleted = fillJob?.completedTemplates ?? null;
  const fillTotal = fillJob?.totalTemplates ?? null;
  const fillStatusLabel = fillStatusLabelByValue(fillStatus);
  const archiveUrl = fillJob?.archiveReady
    ? `${crossApiBase}/api/fill/${fillJob.id}/archive`
    : latestAvailableArchiveUrl;

  const regenerateTemplate = useCallback(
    async (templateKey: string) => {
      if (!fillJob?.id || !templateKey) return;
      const requestContext = requestContextRef.current;
      setRegeneratingTemplateKey(templateKey);
      setReviewError(null);
      try {
        const res = await fetch("/api/scanwords/fill/regenerate-template", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jobId: fillJob.id,
            templateKey,
            templateSetup,
            definitionLimits: fillOverrides.definitionLimits,
          }),
        });
        const data = await res.json();
        if (requestContextRef.current !== requestContext) return;
        if (!res.ok) {
          throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, payload: data });
        }
        const nextJob = normalizeFillJob(data);
        if (nextJob) {
          setFillJob(nextJob);
        }
        loadedReviewJobIdRef.current = null;
        setReviewData(null);
      } catch (err) {
        if (requestContextRef.current !== requestContext) return;
        const { status } = getActionErrorMeta(err);
        const apiMessage = extractApiErrorMessage(err);
        const message =
          status === 403 ? t("forbidden") : (localizeFillError(apiMessage, t) ?? t("scanwordsTemplateRegenerateError"));
        setReviewError(message);
        toast.error(message);
      } finally {
        if (requestContextRef.current === requestContext) setRegeneratingTemplateKey(null);
      }
    },
    [fillJob?.id, fillOverrides.definitionLimits, normalizeFillJob, t, templateSetup],
  );

  return {
    fillJob,
    fillStatus,
    fillStatusLabel,
    fillProgress,
    fillCompleted,
    fillTotal,
    fillStarting,
    fillError,
    archiveUrl,
    reviewOpen,
    setReviewOpen,
    reviewLoading,
    reviewFinalizing,
    regeneratingTemplateKey,
    reviewError,
    reviewData,
    requestWordCandidates,
    finalizeReview,
    regenerateTemplate,
    fillSettings,
    settingsDraft,
    settingsOpen,
    settingsSaving,
    svgFonts,
    svgFontsLoading,
    fontUploading,
    latestArchiveOnly,
    archivesDialogOpen,
    setArchivesDialogOpen,
    archivesLoading,
    archivesError,
    archives,
    templateList,
    speedOptions,
    handleSettingsOpen,
    setSettingsOpen,
    handleSpeedPresetChange,
    handleDefinitionMaxPerCellChange,
    handleDefinitionMaxPerHalfCellChange,
    handleTemplateCellSizeMmChange,
    handleAnswerCellSizeMmChange,
    handleType0CellSizeMmChange,
    handleClueFontBasePtChange,
    handleClueFontMinPtChange,
    handleClueGlyphWidthPctChange,
    handleClueLineHeightPctChange,
    handleSvgPhotoCluesGrayscaleChange,
    handleSvgFontIdChange,
    handleSvgSystemFontFamilyChange,
    handleUploadSvgFont,
    handleSettingsSave,
    openArchivesDialog,
    handleLatestArchiveOnlyChange,
    handleFillStart,
    fillStatusLabelByValue,
    templateStatusLabel,
    templateErrorText,
  };
}
