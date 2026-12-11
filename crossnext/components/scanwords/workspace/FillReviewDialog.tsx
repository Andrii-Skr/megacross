"use client";

import { getPhotoAreaSize, NUMBERED_CLUE_NUMBERS } from "@megacross/cross-clues";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  ChevronDown,
  CircleAlert,
  CircleCheckBig,
  CirclePlus,
  Copy,
  Hash,
  Image,
  Loader2,
  SquarePen,
  Undo2,
} from "lucide-react";
import NextImage from "next/image";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { toast } from "sonner";
import { type AddDefinitionCreatedPayload, AddDefinitionModal } from "@/components/dictionary/AddDefinitionModal";
import { EditDefinitionModal } from "@/components/dictionary/EditDefinitionModal";
import { type NewWordCreatedPayload, NewWordModal } from "@/components/dictionary/NewWordModal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { getActionErrorMeta } from "@/lib/action-error";
import { cn } from "@/lib/utils";
import type {
  FillDefinitionLimits,
  FillFinalizePayload,
  FillMaskCandidate,
  FillReviewDefinitionOption,
  FillReviewPayload,
  FillReviewSlot,
  FillReviewTemplate,
  TemplateSetupPayload,
  WordImageOption,
} from "./model";
import { PhotoImageSizeHint } from "./PhotoImageSizeHint";
import {
  getPairedDefinitionMaxLength,
  isPreferredPairedDefinition,
  PAIRED_DEFINITION_MIN_LENGTH,
  pickReviewDefinition,
  preferPairedReviewDefinitions,
} from "./reviewDefinitionPolicy";
import {
  buildFinalizePayload,
  buildInitialTemplateState,
  buildPersistedRows,
  buildSlotFixedLetters,
  buildSlotIntersectionMask,
  type EditableReviewSlotState as EditableSlot,
  getReviewSlotImageGroups,
  mapPersistedRowsByTemplate,
  mergeTemplateStateWithDraft,
  mergeTemplateStateWithTemplateSetup,
  normalizeDefinitionKey,
  normalizeDefinitionOptions,
  normalizePersistedRows,
  normalizeWordInput,
  type PersistedReviewRow,
  resolveReviewSlotImageId,
  wordMatchesFixedLetters,
} from "./reviewDraftState";
import {
  formatWordImageGenerationError,
  formatWordImageUploadError,
  type WordImageUploadErrorPayload,
} from "./wordImageUploadError";

type WordOption = {
  value: string;
  word: string;
  wordId: string | null;
  definitions: FillReviewDefinitionOption[];
  availableImages: WordImageOption[];
};

type DefinitionExistingOption = {
  id: string;
  text: string;
  lang?: "ru" | "uk" | "en";
};

type WordCreateTarget = {
  templateKey: string;
  slotId: number;
  language: string;
  length: number;
  fixedLetters: Array<{ index: number; letter: string }>;
};

type DefinitionCreateTarget = {
  templateKey: string;
  slotId: number;
  wordId: string;
  word: string;
  language: string;
  existing: DefinitionExistingOption[];
  openAnchor: { x: number; y: number };
};

type DefinitionEditTarget = {
  templateKey: string;
  slotId: number;
  wordId: string;
  opredId: string;
  definition: string;
};

type FillReviewDialogProps = {
  canFinalize?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reviewJobId: string | null;
  reviewData: FillReviewPayload | null;
  definitionLimits: FillDefinitionLimits;
  templateSetup: TemplateSetupPayload | null;
  loading: boolean;
  finalizing: boolean;
  canWriteDictionary?: boolean;
  canManageReviewImages?: boolean;
  error: string | null;
  onFinalize: (payload: FillFinalizePayload) => Promise<void>;
  onRequestCandidates: (params: {
    templateKey: string;
    slotId: number;
    mask: string;
    limit?: number;
  }) => Promise<FillMaskCandidate[]>;
};

type ReviewListTab = "byTemplate" | "all" | "proofreading";
type ReviewListSortField = "word" | "definition";
type ReviewListSortDirection = "asc" | "desc";
type ReviewListTextSort = { field: ReviewListSortField; direction: ReviewListSortDirection };
type ReviewListTemplateSort = { direction: ReviewListSortDirection; thenBy: ReviewListTextSort | null };

const TEMPLATE_SORT_LABELS = {
  slot: "scanwordsReviewSlot",
  word: "word",
  definition: "definition",
} as const;

type TemplateSortField = keyof typeof TEMPLATE_SORT_LABELS;

type FlatReviewRow = {
  template: FillReviewTemplate;
  slot: FillReviewSlot;
  row: EditableSlot;
};

const ALL_TAB_ERRORS_LIMIT = 80;

const PENDING_DEFAULT_DEFINITION_DIFFICULTY = 3;

function keyForRow(templateKey: string, slotId: number): string {
  return `${templateKey}:${slotId}`;
}

function keyForWordOption(wordId: string | null, word: string): string {
  return `${wordId ?? "new"}:${normalizeWordInput(word)}`;
}

function toSupportedLanguage(value: string): "ru" | "uk" | "en" | undefined {
  if (value === "ru" || value === "uk" || value === "en") return value;
  return undefined;
}

function normalizeDefinitionDifficulty(value: number | null | undefined): number | null {
  if (!Number.isFinite(value as number)) return null;
  return Math.trunc(value as number);
}

type PersistedReviewDraft = {
  version: 2;
  rows: PersistedReviewRow[];
};

const REVIEW_DRAFT_STORAGE_PREFIX = "scanwords:fillReviewDraft:";
const REVIEW_DRAFT_API_PATH = "/api/scanwords/fill-review-draft";
const REVIEW_DRAFT_SAVE_DEBOUNCE_MS = 700;

function buildReviewDraftStorageKey(reviewJobId: string): string {
  return `${REVIEW_DRAFT_STORAGE_PREFIX}${reviewJobId}`;
}

function readPersistedReviewDraft(storageKey: string): Map<string, Map<number, PersistedReviewRow>> | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(storageKey);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      window.localStorage.removeItem(storageKey);
      return null;
    }
    const payload = parsed as { version?: unknown; rows?: unknown };
    if (payload.version !== 2 || !Array.isArray(payload.rows)) {
      window.localStorage.removeItem(storageKey);
      return null;
    }
    return mapPersistedRowsByTemplate(normalizePersistedRows(payload.rows));
  } catch {
    window.localStorage.removeItem(storageKey);
    return null;
  }
}

async function loadServerReviewDraft(
  reviewJobId: string,
): Promise<{ available: boolean; rows: Map<string, Map<number, PersistedReviewRow>> }> {
  try {
    const res = await fetch(`${REVIEW_DRAFT_API_PATH}?jobId=${encodeURIComponent(reviewJobId)}`, {
      method: "GET",
      cache: "no-store",
    });
    if (!res.ok) {
      return { available: false, rows: new Map() };
    }
    const data = (await res.json()) as { available?: unknown; rows?: unknown };
    const available = data?.available !== false;
    if (!available) return { available: false, rows: new Map() };
    const rows = normalizePersistedRows(data?.rows);
    return { available: true, rows: mapPersistedRowsByTemplate(rows) };
  } catch {
    return { available: false, rows: new Map() };
  }
}

async function saveServerReviewDraft(reviewJobId: string, rows: PersistedReviewRow[]): Promise<boolean> {
  try {
    const res = await fetch(REVIEW_DRAFT_API_PATH, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: reviewJobId,
        rows,
      }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { available?: unknown };
    return data?.available !== false;
  } catch {
    return false;
  }
}

async function deleteServerReviewDraft(reviewJobId: string): Promise<boolean> {
  try {
    const res = await fetch(`${REVIEW_DRAFT_API_PATH}?jobId=${encodeURIComponent(reviewJobId)}`, {
      method: "DELETE",
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { available?: unknown };
    return data?.available !== false;
  } catch {
    return false;
  }
}

function cleanupLegacyReviewDraftStorage() {
  if (typeof window === "undefined") return;
  const keys: string[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key || !key.startsWith(REVIEW_DRAFT_STORAGE_PREFIX)) continue;
    keys.push(key);
  }
  for (const key of keys) {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      window.localStorage.removeItem(key);
      continue;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object") {
        window.localStorage.removeItem(key);
        continue;
      }
      const payload = parsed as { version?: unknown; rows?: unknown };
      if (payload.version !== 2 || !Array.isArray(payload.rows)) {
        window.localStorage.removeItem(key);
      }
    } catch {
      window.localStorage.removeItem(key);
    }
  }
}

function buildWordOptions(row: EditableSlot, candidates: FillMaskCandidate[]): WordOption[] {
  const byKey = new Map<string, WordOption>();
  const add = (
    wordId: string | null,
    word: string,
    definitions: FillReviewDefinitionOption[],
    availableImages: WordImageOption[],
  ) => {
    const normalizedWord = normalizeWordInput(word);
    if (!normalizedWord) return;
    const value = keyForWordOption(wordId, normalizedWord);
    if (byKey.has(value)) return;
    byKey.set(value, {
      value,
      word: normalizedWord,
      wordId,
      definitions: normalizeDefinitionOptions(definitions),
      availableImages,
    });
  };

  add(row.wordId, row.word, row.definitionOptions, row.availableImages);
  for (const candidate of candidates) {
    add(candidate.wordId ?? null, candidate.word, candidate.definitions ?? [], candidate.availableImages ?? []);
  }

  return [...byKey.values()];
}

function isEffectivePhotoDefinition(template: FillReviewTemplate, slot: FillReviewSlot): boolean {
  if (slot.isPhotoDefinition !== true) return false;
  const photoAreaSize = getPhotoAreaSize(slot.photoAreaBounds);
  if (!photoAreaSize || photoAreaSize.width * photoAreaSize.height <= 1) return false;
  if (!slot.clueCell) return true;
  const clueGroup = template.clueGroups.find((group) => group.key === slot.clueCell?.key) ?? null;
  if (!clueGroup) return true;
  return Math.max(1, clueGroup.areaCellCount ?? 1) > 1;
}

function wordImageListUrl(wordId: string) {
  return `/api/dictionary/word/${encodeURIComponent(wordId)}/images?includeDefinitionImages=1`;
}

function rowImageCollectionUrl(wordId: string, opredId: string | null) {
  return opredId
    ? `/api/dictionary/def/${encodeURIComponent(opredId)}/images`
    : `/api/dictionary/word/${encodeURIComponent(wordId)}/images`;
}

async function loadReviewWordImages(wordId: string, signal?: AbortSignal): Promise<WordImageOption[] | null> {
  try {
    const response = await fetch(wordImageListUrl(wordId), { cache: "no-store", signal });
    if (!response.ok) return null;
    const payload = (await response.json()) as { images?: WordImageOption[] };
    return Array.isArray(payload.images) ? payload.images : null;
  } catch {
    return null;
  }
}

function getReviewDefinition(row: EditableSlot): string {
  return row.manualNumberedClue == null ? row.definition.trim() : "";
}

function canUseNumberedClue(slot: FillReviewSlot, row: EditableSlot): boolean {
  return slot.numberedClue !== undefined || (slot.numberedClueEligible === true && Boolean(row.wordId));
}

function copyTemplateWordsWithEvent(trigger: HTMLButtonElement, plainText: string, html: string): boolean {
  const dialog = trigger.closest('[role="dialog"]');
  if (!dialog?.isConnected || typeof document.execCommand !== "function") return false;

  const previousFocus = document.activeElement;
  const selection = document.createElement("textarea");
  selection.value = plainText;
  selection.readOnly = true;
  selection.tabIndex = -1;
  selection.className = "pointer-events-none fixed top-0 left-0 size-px opacity-0";

  const handleCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", plainText);
    event.clipboardData.setData("text/html", html);
    event.preventDefault();
  };

  // Keep the temporary selection inside the dialog's focus trap.
  dialog.append(selection);
  document.addEventListener("copy", handleCopy, true);
  try {
    selection.focus({ preventScroll: true });
    selection.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", handleCopy, true);
    selection.remove();
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
  }
}

async function writeTemplateWordsToClipboard(trigger: HTMLButtonElement, plainText: string, html: string) {
  const clipboard = navigator.clipboard;
  if (typeof ClipboardItem === "function" && typeof clipboard?.write === "function") {
    try {
      await clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([plainText], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return;
    } catch {
      // Try the copy event when the browser rejects asynchronous clipboard writes.
    }
  }

  if (copyTemplateWordsWithEvent(trigger, plainText, html)) return;
  if (typeof clipboard?.writeText !== "function") throw new Error("Clipboard API is unavailable");
  await clipboard.writeText(plainText);
}

function ReviewNumberPicker({
  number,
  slotId,
  usedNumbers,
  canAssign,
  disabled,
  errorId,
  onChange,
}: {
  number: number | undefined;
  slotId: number;
  usedNumbers: ReadonlyMap<number, number>;
  canAssign: boolean;
  disabled: boolean;
  errorId?: string;
  onChange: (number: number | null) => void;
}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const pickerLabel = t("scanwordsReviewClueNumber");
  const triggerLabel =
    number === undefined ? t("scanwordsReviewReplaceWithNumber") : t("scanwordsNumberedClueReviewLabel", { number });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size={number === undefined ? "icon" : "sm"}
              variant={number === undefined ? "outline" : "secondary"}
              className={cn(
                "cursor-pointer aria-expanded:ring-2 aria-expanded:ring-ring/40",
                number === undefined
                  ? "size-10 md:size-8"
                  : "h-10 min-w-10 bg-neutral-600 px-2 text-sm font-bold text-white tabular-nums hover:bg-neutral-700 md:h-8 md:min-w-8",
              )}
              aria-label={triggerLabel}
              {...(errorId && { "aria-describedby": errorId })}
              disabled={disabled}
            >
              {number === undefined ? (
                <Hash className="size-4" aria-hidden />
              ) : (
                <>
                  {number}
                  <ChevronDown className="size-3 opacity-75" aria-hidden />
                </>
              )}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        {!open && <TooltipContent>{triggerLabel}</TooltipContent>}
      </Tooltip>
      <PopoverContent align="end" sideOffset={6} aria-label={pickerLabel} className="w-max rounded-xl p-2.5">
        <div className="mb-2 px-0.5 text-xs font-medium text-muted-foreground">{pickerLabel}</div>
        <div className="grid grid-cols-4 gap-1 sm:grid-cols-8">
          {NUMBERED_CLUE_NUMBERS.map((choice) => {
            const selected = choice === number;
            const owner = usedNumbers.get(choice);
            return (
              <Button
                key={choice}
                type="button"
                size="icon"
                variant={selected ? "default" : "outline"}
                className="size-8 tabular-nums disabled:opacity-35"
                aria-label={t("scanwordsNumberedClueReviewLabel", { number: choice })}
                aria-pressed={selected}
                disabled={disabled || !canAssign || (owner !== undefined && owner !== slotId)}
                onClick={() => {
                  onChange(choice);
                  setOpen(false);
                }}
              >
                {choice}
              </Button>
            );
          })}
        </div>
        {number !== undefined && (
          <div className="mt-2 border-t pt-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="w-full justify-start px-1.5 text-xs"
              disabled={disabled}
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
            >
              <Undo2 className="size-3.5" aria-hidden />
              {t("scanwordsReviewRestoreDefinition")}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function buildDefinitionClueGroups(template: FillReviewTemplate) {
  const byKey = new Map<
    string,
    {
      key: string;
      row: number;
      col: number;
      slotIds: number[];
      areaCellCount: number;
    }
  >();
  for (const group of template.clueGroups ?? []) {
    const normalizedAreaCellCount = Number.isFinite(group.areaCellCount)
      ? Math.max(1, Math.trunc(group.areaCellCount ?? 1))
      : 1;
    byKey.set(group.key, {
      key: group.key,
      row: group.row,
      col: group.col,
      slotIds: [...group.slotIds],
      areaCellCount: normalizedAreaCellCount,
    });
  }
  for (const slot of template.slots) {
    const clue = slot.clueCell;
    if (!clue) continue;
    const group = byKey.get(clue.key) ?? {
      key: clue.key,
      row: clue.row,
      col: clue.col,
      slotIds: [],
      areaCellCount: 1,
    };
    if (!group.areaCellCount || group.areaCellCount < 1) {
      group.areaCellCount = 1;
    }
    if (!group.slotIds.includes(slot.slotId)) {
      group.slotIds.push(slot.slotId);
    }
    byKey.set(clue.key, group);
  }
  return [...byKey.values()].map((group) => ({
    ...group,
    slotIds: [...group.slotIds].sort((a, b) => a - b),
  }));
}

function extractTemplateNumber(value: string): number | null {
  const match = value.trim().match(/^(\d{1,6})(?=\D|$)/u);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null;
}

function resolveTemplatePageNumber(template: FillReviewTemplate): number {
  const fromName = extractTemplateNumber(template.name);
  if (fromName !== null) return fromName;
  const fromSource = extractTemplateNumber(template.sourceName);
  if (fromSource !== null) return fromSource;
  return template.order + 1;
}

function resolveSpreadIndex(page: number): number {
  return Math.floor((page - 1) / 2);
}

function buildTemplateNeighborMap(templates: FillReviewTemplate[]): Map<string, Set<string>> {
  const spreadByKey = new Map<string, number>();
  const keysBySpread = new Map<number, string[]>();

  for (const template of templates) {
    const spread = resolveSpreadIndex(resolveTemplatePageNumber(template));
    spreadByKey.set(template.key, spread);
    const list = keysBySpread.get(spread) ?? [];
    list.push(template.key);
    keysBySpread.set(spread, list);
  }

  const neighbors = new Map<string, Set<string>>();
  for (const template of templates) {
    const spread = spreadByKey.get(template.key);
    if (spread === undefined) continue;
    const set = new Set<string>();
    for (const candidateSpread of [spread - 1, spread, spread + 1]) {
      const keys = keysBySpread.get(candidateSpread);
      if (!keys) continue;
      for (const key of keys) {
        if (key !== template.key) set.add(key);
      }
    }
    neighbors.set(template.key, set);
  }
  return neighbors;
}

export function FillReviewDialog({
  canFinalize = true,
  open,
  onOpenChange,
  reviewJobId,
  reviewData,
  definitionLimits,
  templateSetup,
  loading,
  finalizing,
  canWriteDictionary = true,
  canManageReviewImages = canWriteDictionary,
  error,
  onFinalize,
  onRequestCandidates,
}: FillReviewDialogProps) {
  const t = useTranslations();
  const canManageImages = canManageReviewImages && (canWriteDictionary || reviewJobId != null);
  const rowErrorIdPrefix = useId();
  const [reviewTab, setReviewTab] = useState<ReviewListTab>("byTemplate");
  const [templateSort, setTemplateSort] = useState<{
    field: TemplateSortField;
    direction: ReviewListSortDirection;
  } | null>(null);
  const [allRowsTextSort, setAllRowsTextSort] = useState<ReviewListTextSort>({ field: "word", direction: "asc" });
  const [allRowsTemplateSort, setAllRowsTemplateSort] = useState<ReviewListTemplateSort | null>(null);
  const [proofreadingGroupByTemplate, setProofreadingGroupByTemplate] = useState(false);
  const [allRowsSearchQuery, setAllRowsSearchQuery] = useState("");
  const [allRowsShowDuplicatesOnly, setAllRowsShowDuplicatesOnly] = useState(false);
  const [allRowsShowErrorsOnly, setAllRowsShowErrorsOnly] = useState(false);
  const [allRowsShowPhotoOnly, setAllRowsShowPhotoOnly] = useState(false);
  const [dialogScrollParent, setDialogScrollParent] = useState<HTMLElement | null>(null);
  const [selectedTemplateKey, setSelectedTemplateKey] = useState<string | null>(null);
  const [slotsByTemplate, setSlotsByTemplate] = useState<Record<string, EditableSlot[]>>({});
  const [candidateMap, setCandidateMap] = useState<Record<string, FillMaskCandidate[]>>({});
  const [candidateLoadingKey, setCandidateLoadingKey] = useState<string | null>(null);
  const [wordCreateTarget, setWordCreateTarget] = useState<WordCreateTarget | null>(null);
  const [definitionCreateTarget, setDefinitionCreateTarget] = useState<DefinitionCreateTarget | null>(null);
  const [definitionEditTarget, setDefinitionEditTarget] = useState<DefinitionEditTarget | null>(null);
  const [finalizeConfirmationOpen, setFinalizeConfirmationOpen] = useState(false);
  const [finalizeConfirmationInput, setFinalizeConfirmationInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [staleDraftCount, setStaleDraftCount] = useState(0);
  const [imageBusyRowKey, setImageBusyRowKey] = useState<string | null>(null);
  const [imageGeneratingRowKey, setImageGeneratingRowKey] = useState<string | null>(null);
  const [imageScopeByDefinition, setImageScopeByDefinition] = useState<Record<string, "word" | "definition">>({});
  const imageMutationPendingRef = useRef(false);
  const imageMutationVersionRef = useRef(0);
  const imageOperationEpochRef = useRef(0);
  useEffect(() => {
    // A completed request must not attach its result to a reopened review or another job.
    void open;
    void reviewJobId;
    return () => {
      imageOperationEpochRef.current += 1;
    };
  }, [open, reviewJobId]);
  const [imageErrorByRowKey, setImageErrorByRowKey] = useState<Record<string, string | null>>({});
  const draftStorageKey = useMemo(() => (reviewJobId ? buildReviewDraftStorageKey(reviewJobId) : null), [reviewJobId]);
  const draftStorageDisabledRef = useRef(false);
  const draftRemoteEnabledRef = useRef(false);
  const prefetchedDraftRef = useRef<{ jobId: string; request: ReturnType<typeof loadServerReviewDraft> } | null>(null);
  const draftPersistTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reviewListRef = useRef<VirtuosoHandle | null>(null);
  const listValidationDetailsRef = useRef<HTMLDetailsElement>(null);
  const lastNavigatedBookmarkKeyRef = useRef<string | null>(null);
  const moderationCreatedRef = useRef<{
    newWords: Set<string>;
    newDefinitions: Set<string>;
  }>({
    newWords: new Set<string>(),
    newDefinitions: new Set<string>(),
  });

  const templates = useMemo(() => {
    if (!reviewData?.templates) return [];
    return [...reviewData.templates].sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      return a.name.localeCompare(b.name, "ru");
    });
  }, [reviewData?.templates]);
  const finalizeConfirmKeyword = t("scanwordsReviewFinalizeConfirmKeyword");
  const finalizeConfirmationMatched =
    finalizeConfirmationInput.trim().toLocaleUpperCase() === finalizeConfirmKeyword.trim().toLocaleUpperCase();
  const templateNeighbors = useMemo(() => buildTemplateNeighborMap(templates), [templates]);

  const preferInitialPairedDefinitions = useEffectEvent(
    (initial: Record<string, EditableSlot[]>, drafts: Map<string, Map<number, PersistedReviewRow>>) =>
      preferPairedReviewDefinitions(templates, initial, definitionLimits.maxPerCell, drafts),
  );

  useEffect(() => {
    if (!reviewJobId || !loading || reviewData) return;
    prefetchedDraftRef.current = { jobId: reviewJobId, request: loadServerReviewDraft(reviewJobId) };
  }, [loading, reviewData, reviewJobId]);

  useEffect(() => {
    let active = true;
    if (!templates.length) {
      setSelectedTemplateKey(null);
      setSlotsByTemplate({});
      setCandidateMap({});
      moderationCreatedRef.current.newWords.clear();
      moderationCreatedRef.current.newDefinitions.clear();
      setDraftHydrated(false);
      return () => {
        active = false;
      };
    }

    setDraftHydrated(false);
    const hydrate = async () => {
      draftStorageDisabledRef.current = false;
      draftRemoteEnabledRef.current = false;
      cleanupLegacyReviewDraftStorage();
      const persistedLocalDraft = draftStorageKey ? readPersistedReviewDraft(draftStorageKey) : null;
      let persistedServerDraft: Map<string, Map<number, PersistedReviewRow>> | null = null;

      if (reviewJobId) {
        const prefetched = prefetchedDraftRef.current;
        const remoteDraft = await (prefetched?.jobId === reviewJobId
          ? prefetched.request
          : loadServerReviewDraft(reviewJobId));
        if (!active) return;
        if (prefetchedDraftRef.current === prefetched) prefetchedDraftRef.current = null;
        draftRemoteEnabledRef.current = remoteDraft.available;
        persistedServerDraft = remoteDraft.rows;
      }

      const persistedDraft =
        draftRemoteEnabledRef.current && persistedServerDraft != null ? persistedServerDraft : persistedLocalDraft;

      let initial: Record<string, EditableSlot[]> = {};
      let skippedDraftCount = 0;
      const restoredDrafts = new Map<string, Map<number, PersistedReviewRow>>();
      for (const template of templates) {
        const initialRows = mergeTemplateStateWithTemplateSetup(
          template.key,
          buildInitialTemplateState(template),
          templateSetup,
        );
        const templateDraft = new Map(persistedDraft?.get(template.key));
        restoredDrafts.set(template.key, templateDraft);
        initial[template.key] = mergeTemplateStateWithDraft(
          initialRows,
          persistedDraft?.get(template.key),
          template,
          (slotId) => {
            skippedDraftCount += 1;
            templateDraft.delete(slotId);
          },
        );
      }
      initial = preferInitialPairedDefinitions(initial, restoredDrafts);
      const hydrateImageRequests: Array<Promise<void>> = [];
      const requestsByWord = new Map<string, Promise<WordImageOption[] | null>>();
      for (const template of templates) {
        const photoSlotById = new Map(
          template.slots
            .filter((slot) => isEffectivePhotoDefinition(template, slot))
            .map((slot) => [slot.slotId, slot]),
        );
        for (const row of initial[template.key] ?? []) {
          const serverSlot = photoSlotById.get(row.slotId);
          if (!serverSlot || !row.wordId) continue;
          const needsImages =
            row.wordId !== serverSlot.wordId ||
            (row.selectedImageId != null && !row.availableImages.some((image) => image.id === row.selectedImageId));
          if (!needsImages) continue;
          const wordId = row.wordId;
          let request = requestsByWord.get(wordId);
          if (!request) {
            request = loadReviewWordImages(wordId);
            requestsByWord.set(wordId, request);
          }
          hydrateImageRequests.push(
            request.then((images) => {
              if (images) row.availableImages = images;
            }),
          );
        }
      }
      if (hydrateImageRequests.length > 0) {
        await Promise.all(hydrateImageRequests);
      }
      if (!active) return;

      setSlotsByTemplate(initial);
      setStaleDraftCount(skippedDraftCount);
      setCandidateMap({});
      moderationCreatedRef.current.newWords.clear();
      moderationCreatedRef.current.newDefinitions.clear();
      setSelectedTemplateKey((prev) => (prev && initial[prev] ? prev : (templates[0]?.key ?? null)));
      setDraftHydrated(true);
    };

    void hydrate();
    return () => {
      active = false;
      if (draftPersistTimeoutRef.current) {
        clearTimeout(draftPersistTimeoutRef.current);
        draftPersistTimeoutRef.current = null;
      }
    };
  }, [draftStorageKey, reviewJobId, templateSetup, templates]);

  useEffect(() => {
    if (!draftHydrated) return;
    if (!templates.length) return;
    if (!Object.keys(slotsByTemplate).length) return;
    if (typeof window === "undefined") return;
    const rows = buildPersistedRows(templates, slotsByTemplate);

    const persistLocally = () => {
      if (!draftStorageKey) return;
      if (draftStorageDisabledRef.current) return;
      if (rows.length === 0) {
        window.localStorage.removeItem(draftStorageKey);
        return;
      }
      const payload: PersistedReviewDraft = {
        version: 2,
        rows,
      };
      try {
        window.localStorage.setItem(draftStorageKey, JSON.stringify(payload));
      } catch {
        cleanupLegacyReviewDraftStorage();
        try {
          window.localStorage.setItem(draftStorageKey, JSON.stringify(payload));
        } catch {
          draftStorageDisabledRef.current = true;
        }
      }
    };

    if (draftPersistTimeoutRef.current) {
      clearTimeout(draftPersistTimeoutRef.current);
      draftPersistTimeoutRef.current = null;
    }

    draftPersistTimeoutRef.current = setTimeout(() => {
      void (async () => {
        if (reviewJobId && draftRemoteEnabledRef.current) {
          if (rows.length === 0) {
            const cleared = await deleteServerReviewDraft(reviewJobId);
            if (cleared) {
              if (draftStorageKey) window.localStorage.removeItem(draftStorageKey);
              return;
            }
          } else {
            const saved = await saveServerReviewDraft(reviewJobId, rows);
            if (saved) {
              if (draftStorageKey) window.localStorage.removeItem(draftStorageKey);
              return;
            }
          }
          draftRemoteEnabledRef.current = false;
        }
        persistLocally();
      })();
    }, REVIEW_DRAFT_SAVE_DEBOUNCE_MS);

    return () => {
      if (draftPersistTimeoutRef.current) {
        clearTimeout(draftPersistTimeoutRef.current);
        draftPersistTimeoutRef.current = null;
      }
    };
  }, [draftHydrated, draftStorageKey, reviewJobId, slotsByTemplate, templates]);

  useEffect(() => {
    if (open) return;
    setWordCreateTarget(null);
    setDefinitionCreateTarget(null);
    setDefinitionEditTarget(null);
    setFinalizeConfirmationOpen(false);
    setFinalizeConfirmationInput("");
  }, [open]);

  const templateByKey = useMemo(() => {
    const map = new Map<string, FillReviewTemplate>();
    for (const template of templates) map.set(template.key, template);
    return map;
  }, [templates]);

  const selectedTemplate = selectedTemplateKey ? (templateByKey.get(selectedTemplateKey) ?? null) : null;
  const selectedSlots = selectedTemplate ? (slotsByTemplate[selectedTemplate.key] ?? []) : [];

  const wordCreateConstraint = useMemo(
    () =>
      wordCreateTarget
        ? {
            length: wordCreateTarget.length,
            fixedLetters: wordCreateTarget.fixedLetters,
          }
        : undefined,
    [wordCreateTarget],
  );

  const updateSlot = useCallback(
    (templateKey: string, slotId: number, updater: (slot: EditableSlot) => EditableSlot) => {
      setSlotsByTemplate((prev) => {
        const rows = prev[templateKey];
        if (!rows) return prev;
        const nextRows = rows.map((row) => {
          if (row.slotId !== slotId) return row;
          const next = updater(row);
          if (row.opredId !== next.opredId && next.selectedImageId?.startsWith("definition:")) {
            return { ...next, selectedImageId: null };
          }
          return next;
        });
        return {
          ...prev,
          [templateKey]: nextRows,
        };
      });
    },
    [],
  );

  const setRowImageError = useCallback((rowKey: string, message: string | null) => {
    setImageErrorByRowKey((prev) => {
      if ((prev[rowKey] ?? null) === message) return prev;
      return {
        ...prev,
        [rowKey]: message,
      };
    });
  }, []);

  const refreshPhotoLibrary = useEffectEvent(async (signal: AbortSignal) => {
    const words = new Set<string>();
    for (const template of templates) {
      const photoSlots = new Set(template.slots.filter((slot) => slot.isPhotoDefinition).map((slot) => slot.slotId));
      for (const row of slotsByTemplate[template.key] ?? []) {
        if (row.wordId && photoSlots.has(row.slotId)) words.add(row.wordId);
      }
    }
    if (!words.size) return;

    const version = imageMutationVersionRef.current;
    const results = await Promise.all(
      [...words].map(async (id) => [id, await loadReviewWordImages(id, signal)] as const),
    );
    if (signal.aborted || version !== imageMutationVersionRef.current || imageMutationPendingRef.current) return;
    if (!results.some(([, images]) => images)) return;
    const byWord = new Map(results);
    setSlotsByTemplate((previous) =>
      Object.fromEntries(
        Object.entries(previous).map(([key, rows]) => [
          key,
          rows.map((row) => {
            const images = row.wordId ? byWord.get(row.wordId) : null;
            return images ? { ...row, availableImages: images } : row;
          }),
        ]),
      ),
    );
  });

  useEffect(() => {
    if (!open || !draftHydrated || !reviewJobId) return;
    const controller = new AbortController();
    void refreshPhotoLibrary(controller.signal);
    return () => controller.abort();
  }, [open, draftHydrated, reviewJobId]);

  const buildMask = useCallback(
    (template: FillReviewTemplate, slot: FillReviewSlot): string => {
      const currentSlots = slotsByTemplate[template.key] ?? [];
      const byId = new Map(currentSlots.map((item) => [item.slotId, item]));
      return buildSlotIntersectionMask(slot, byId);
    },
    [slotsByTemplate],
  );

  const buildFixedLetters = useCallback(
    (template: FillReviewTemplate, slot: FillReviewSlot) => {
      const currentSlots = slotsByTemplate[template.key] ?? [];
      const byId = new Map(currentSlots.map((item) => [item.slotId, item]));
      return buildSlotFixedLetters(slot, byId);
    },
    [slotsByTemplate],
  );

  const validation = useMemo(() => {
    const maxPerCell = Math.max(1, Math.trunc(definitionLimits.maxPerCell));
    const maxPerHalfCell = Math.max(1, Math.trunc(definitionLimits.maxPerHalfCell));
    const messages: string[] = [];
    const rowMessages = new Map<string, string[]>();
    const templateMessages = new Map<string, string[]>();
    const templateByKey = new Map(templates.map((template) => [template.key, template]));
    const wordsByTemplate = new Map<string, Map<string, number[]>>();
    const definitionOwner = new Map<string, { templateKey: string; templateName: string; slotId: number }>();
    const unique = new Set<string>();
    const push = (message: string, rows: Array<{ templateKey: string; slotId: number }> = [], templateKey?: string) => {
      if (!unique.has(message)) {
        unique.add(message);
        messages.push(message);
      }
      const targetTemplateKey = templateKey ?? rows[0]?.templateKey;
      if (targetTemplateKey) {
        const list = templateMessages.get(targetTemplateKey) ?? [];
        if (!list.includes(message)) list.push(message);
        templateMessages.set(targetTemplateKey, list);
      }
      for (const row of rows) {
        const key = keyForRow(row.templateKey, row.slotId);
        const list = rowMessages.get(key) ?? [];
        if (!list.includes(message)) list.push(message);
        rowMessages.set(key, list);
      }
    };

    for (const template of templates) {
      const editableRows = slotsByTemplate[template.key] ?? [];
      const rowById = new Map(editableRows.map((row) => [row.slotId, row]));
      const definitionByWord = new Map<string, string>();
      const slotIdsByWord = new Map<string, number[]>();
      const slotByDefinition = new Map<string, number>();
      const slotByNumber = new Map<number, number>();
      for (const slot of template.slots) {
        const current = rowById.get(slot.slotId);
        if (!current) continue;
        const word = normalizeWordInput(current.word);
        const number = slot.numberedClue ?? current.manualNumberedClue;
        const definition = number == null ? getReviewDefinition(current) : "";
        const rowRef = [{ templateKey: template.key, slotId: slot.slotId }];

        if (number != null) {
          if (!canUseNumberedClue(slot, current)) {
            push(t("scanwordsReviewInvalidNumberedClue", { template: template.name, slot: slot.slotId }), rowRef);
          }
          const previousSlot = slotByNumber.get(number);
          if (previousSlot === undefined) {
            slotByNumber.set(number, slot.slotId);
          } else {
            push(t("scanwordsReviewDuplicateNumberedClue", { template: template.name, number }), [
              ...rowRef,
              { templateKey: template.key, slotId: previousSlot },
            ]);
          }
        }
        if (!word) {
          push(`${template.name}: слот ${slot.slotId} — слово пустое`, rowRef, template.key);
          continue;
        }
        if (!/^\p{L}+$/u.test(word)) {
          push(`${template.name}: слот ${slot.slotId} — в слове только буквы`, rowRef, template.key);
        }
        if (word.length !== slot.len) {
          push(`${template.name}: слот ${slot.slotId} — длина слова должна быть ${slot.len}`, rowRef, template.key);
        }
        if (!definition && number == null) {
          push(`${template.name}: слот ${slot.slotId} — определение пустое`, rowRef, template.key);
        }
        if (isEffectivePhotoDefinition(template, slot)) {
          const resolvedImageId = resolveReviewSlotImageId(current, slot.photoAreaBounds);
          if (!current.wordId) {
            push(
              `${template.name}: слот ${slot.slotId} — для фото-кластера нужно существующее слово словаря`,
              rowRef,
              template.key,
            );
          } else if (!resolvedImageId) {
            push(
              `${template.name}: слот ${slot.slotId} — для фото-кластера нужно выбрать картинку`,
              rowRef,
              template.key,
            );
          }
        }

        const mask = buildSlotIntersectionMask(slot, rowById);
        if (word.length === slot.len && mask.length === slot.len) {
          for (let i = 0; i < mask.length; i += 1) {
            const fixed = mask[i];
            if (fixed !== "." && fixed !== word[i]) {
              push(`${template.name}: слот ${slot.slotId} не подходит по маске пересечений`, rowRef, template.key);
              break;
            }
          }
        }

        const existingDefinition = definitionByWord.get(word);
        if (existingDefinition === undefined) {
          definitionByWord.set(word, definition);
        } else if (existingDefinition !== definition) {
          push(`${template.name}: слово ${word} имеет разные определения`, rowRef, template.key);
        }

        const sameWordSlots = slotIdsByWord.get(word) ?? [];
        sameWordSlots.push(slot.slotId);
        slotIdsByWord.set(word, sameWordSlots);
        if (sameWordSlots.length > 1) {
          push(`${template.name}: слово ${word} повторяется в шаблоне`, rowRef, template.key);
        }

        if (definition) {
          const definitionKey = normalizeDefinitionKey(definition);
          const sameDefinitionSlot = slotByDefinition.get(definitionKey);
          if (sameDefinitionSlot !== undefined && sameDefinitionSlot !== slot.slotId) {
            push(
              `${template.name}: слот ${slot.slotId} — определение дублирует слот ${sameDefinitionSlot}`,
              rowRef,
              template.key,
            );
          } else {
            slotByDefinition.set(definitionKey, slot.slotId);
          }

          const existingDefinitionOwner = definitionOwner.get(definitionKey);
          if (existingDefinitionOwner && existingDefinitionOwner.templateKey !== template.key) {
            const refs = [
              { templateKey: template.key, slotId: slot.slotId },
              { templateKey: existingDefinitionOwner.templateKey, slotId: existingDefinitionOwner.slotId },
            ];
            const message = `${template.name}: слот ${slot.slotId} — определение повторяет шаблон ${existingDefinitionOwner.templateName} (слот ${existingDefinitionOwner.slotId})`;
            push(message, refs, template.key);
            push(message, refs, existingDefinitionOwner.templateKey);
          } else if (!existingDefinitionOwner) {
            definitionOwner.set(definitionKey, {
              templateKey: template.key,
              templateName: template.name,
              slotId: slot.slotId,
            });
          }
        }
      }
      wordsByTemplate.set(template.key, slotIdsByWord);

      const clueGroups = buildDefinitionClueGroups(template);
      for (const group of clueGroups) {
        const defs = group.slotIds
          .map((slotId) => {
            const row = rowById.get(slotId);
            return {
              slotId,
              length: row ? getReviewDefinition(row).length : 0,
            };
          })
          .filter((item) => item.length > 0);
        if (!defs.length) continue;

        if (group.slotIds.length > 1) {
          for (const def of defs) {
            if (def.length > maxPerHalfCell) {
              push(
                `${template.name}: слот ${def.slotId} — максимум ${maxPerHalfCell} символов (общая клетка ${group.key})`,
                [{ templateKey: template.key, slotId: def.slotId }],
                template.key,
              );
            }
          }
          const sum = defs.reduce((acc, item) => acc + item.length, 0);
          if (sum > maxPerCell) {
            push(
              `${template.name}: сумма определений для клетки ${group.key} больше ${maxPerCell}`,
              defs.map((item) => ({ templateKey: template.key, slotId: item.slotId })),
              template.key,
            );
          }
        } else {
          const areaCellCount = Math.max(1, Math.trunc(group.areaCellCount ?? 1));
          const maxLen = maxPerCell * areaCellCount;
          for (const def of defs) {
            if (def.length > maxLen) {
              push(
                `${template.name}: слот ${def.slotId} — определение больше ${maxLen} символов`,
                [{ templateKey: template.key, slotId: def.slotId }],
                template.key,
              );
            }
          }
        }
      }
    }

    for (const template of templates) {
      const words = wordsByTemplate.get(template.key);
      if (!words) continue;
      const neighborKeys = templateNeighbors.get(template.key);
      if (!neighborKeys) continue;
      for (const neighborKey of neighborKeys) {
        if (template.key >= neighborKey) continue;
        const neighborTemplate = templateByKey.get(neighborKey);
        const neighborWords = wordsByTemplate.get(neighborKey);
        if (!neighborTemplate || !neighborWords) continue;

        for (const [word, slotIds] of words) {
          const neighborSlotIds = neighborWords.get(word);
          if (!neighborSlotIds || !neighborSlotIds.length) continue;
          const refs = [
            ...slotIds.map((slotId) => ({ templateKey: template.key, slotId })),
            ...neighborSlotIds.map((slotId) => ({ templateKey: neighborKey, slotId })),
          ];
          const message = `${template.name} и ${neighborTemplate.name}: слово ${word} повторяется в соседних шаблонах`;
          push(message, refs, template.key);
          push(message, refs, neighborKey);
        }
      }
    }

    return {
      messages,
      rowMessages,
      templateMessages,
    };
  }, [definitionLimits.maxPerCell, definitionLimits.maxPerHalfCell, slotsByTemplate, t, templateNeighbors, templates]);

  const validationMessagesForCurrentView = useMemo(() => {
    if (reviewTab !== "byTemplate") return validation.messages;
    if (!selectedTemplate) return validation.messages;
    return validation.templateMessages.get(selectedTemplate.key) ?? [];
  }, [reviewTab, selectedTemplate, validation.messages, validation.templateMessages]);
  const visibleValidationMessages = useMemo(() => {
    if (reviewTab === "byTemplate") return validationMessagesForCurrentView;
    return validationMessagesForCurrentView.slice(0, ALL_TAB_ERRORS_LIMIT);
  }, [reviewTab, validationMessagesForCurrentView]);
  const hiddenValidationMessagesCount = Math.max(
    0,
    validationMessagesForCurrentView.length - visibleValidationMessages.length,
  );
  const selectedTemplateHasErrors = selectedTemplate
    ? (validation.templateMessages.get(selectedTemplate.key)?.length ?? 0) > 0
    : false;
  const selectedSlotById = useMemo(() => {
    const byId = new Map<number, EditableSlot>();
    for (const row of selectedSlots) byId.set(row.slotId, row);
    return byId;
  }, [selectedSlots]);

  async function copyTemplateWords(trigger: HTMLButtonElement) {
    if (!selectedTemplate) return;
    const collator = new Intl.Collator(toSupportedLanguage(selectedTemplate.language), { sensitivity: "base" });
    const words = selectedTemplate.slots
      .flatMap((slot) => {
        const row = selectedSlotById.get(slot.slotId);
        const word = row?.word.trim();
        return row && word ? [{ word, canUseNumber: canUseNumberedClue(slot, row) }] : [];
      })
      .sort((a, b) => collator.compare(a.word, b.word));
    if (words.length === 0) return;

    const plainText = words.map(({ word, canUseNumber }) => (canUseNumber ? word : `**${word}**`)).join("\r\n");
    const html = words
      .map(({ word, canUseNumber }) => {
        const line = document.createElement("div");
        const content = canUseNumber ? line : line.appendChild(document.createElement("strong"));
        content.textContent = word;
        return line.outerHTML;
      })
      .join("\n");
    try {
      await writeTemplateWordsToClipboard(trigger, plainText, html);
      toast.success(t("scanwordsReviewTemplateWordsCopied"));
    } catch (error) {
      console.error("Failed to copy scanword template words", error);
      toast.error(t("scanwordsReviewTemplateWordsCopyError"));
    }
  }

  const selectedSlotByNumber = useMemo(() => {
    const byNumber = new Map<number, number>();
    for (const slot of selectedTemplate?.slots ?? []) {
      const number = slot.numberedClue ?? selectedSlotById.get(slot.slotId)?.manualNumberedClue;
      if (number != null) byNumber.set(number, slot.slotId);
    }
    return byNumber;
  }, [selectedTemplate, selectedSlotById]);
  const selectedTemplateSlots = useMemo(() => {
    if (!selectedTemplate) return [];
    const ordered = [...selectedTemplate.slots];
    if (!templateSort) {
      return ordered.sort((a, b) => {
        const errorsA = validation.rowMessages.get(keyForRow(selectedTemplate.key, a.slotId))?.length ?? 0;
        const errorsB = validation.rowMessages.get(keyForRow(selectedTemplate.key, b.slotId))?.length ?? 0;
        return errorsB - errorsA;
      });
    }

    const direction = templateSort.direction === "asc" ? 1 : -1;
    if (templateSort.field === "slot") {
      return ordered.sort((a, b) => (a.slotId - b.slotId) * direction);
    }

    const collator = new Intl.Collator(toSupportedLanguage(selectedTemplate.language), { sensitivity: "base" });
    const sortText = (slot: FillReviewSlot) => {
      const row = selectedSlotById.get(slot.slotId);
      if (!row) return "";
      if (templateSort.field === "word") return normalizeWordInput(row.word);
      return String(slot.numberedClue ?? row.manualNumberedClue ?? getReviewDefinition(row));
    };

    return ordered.sort((a, b) => {
      const byText = collator.compare(sortText(a), sortText(b)) * direction;
      return byText || a.slotId - b.slotId;
    });
  }, [selectedSlotById, selectedTemplate, templateSort, validation.rowMessages]);
  const activeTextSort = reviewTab === "all" && allRowsTemplateSort ? allRowsTemplateSort.thenBy : allRowsTextSort;
  const allRowsTemplateSortDirection = allRowsTemplateSort?.direction ?? null;
  const allTemplateRows = useMemo(() => {
    if (reviewTab === "byTemplate") return [];

    const rows: FlatReviewRow[] = [];
    for (const template of templates) {
      const editableRows = slotsByTemplate[template.key] ?? [];
      const rowBySlotId = new Map(editableRows.map((row) => [row.slotId, row]));
      for (const slot of template.slots) {
        const row = rowBySlotId.get(slot.slotId);
        if (!row) continue;
        rows.push({ template, slot, row });
      }
    }

    const direction = activeTextSort?.direction === "desc" ? -1 : 1;
    const templateSortDirection =
      reviewTab === "all" ? allRowsTemplateSortDirection : proofreadingGroupByTemplate ? "asc" : null;
    const templateDirection = templateSortDirection === "desc" ? -1 : 1;
    const templateNumberByKey = templateSortDirection
      ? new Map(templates.map((template) => [template.key, resolveTemplatePageNumber(template)]))
      : null;
    const collator = new Intl.Collator("ru", { sensitivity: "base" });
    rows.sort((a, b) => {
      if (templateNumberByKey) {
        const templateNumberCmp =
          (templateNumberByKey.get(a.template.key) ?? 0) - (templateNumberByKey.get(b.template.key) ?? 0);
        if (templateNumberCmp !== 0) return templateNumberCmp * templateDirection;
      }
      if (!activeTextSort) return 0;

      const aWord = normalizeWordInput(a.row.word);
      const bWord = normalizeWordInput(b.row.word);
      const aDefinition = String(a.slot.numberedClue ?? a.row.manualNumberedClue ?? getReviewDefinition(a.row));
      const bDefinition = String(b.slot.numberedClue ?? b.row.manualNumberedClue ?? getReviewDefinition(b.row));

      const primaryA = activeTextSort.field === "word" ? aWord : aDefinition;
      const primaryB = activeTextSort.field === "word" ? bWord : bDefinition;
      const primaryCmp = collator.compare(primaryA, primaryB);
      if (primaryCmp !== 0) return primaryCmp * direction;

      const secondaryA = activeTextSort.field === "word" ? aDefinition : aWord;
      const secondaryB = activeTextSort.field === "word" ? bDefinition : bWord;
      const secondaryCmp = collator.compare(secondaryA, secondaryB);
      if (secondaryCmp !== 0) return secondaryCmp * direction;

      if (a.template.order !== b.template.order) return a.template.order - b.template.order;
      return a.slot.slotId - b.slot.slotId;
    });

    return rows;
  }, [
    activeTextSort,
    allRowsTemplateSortDirection,
    proofreadingGroupByTemplate,
    reviewTab,
    slotsByTemplate,
    templates,
  ]);
  const allRowsDuplicateIndex = useMemo(() => {
    const wordCounts = new Map<string, number>();
    const definitionCounts = new Map<string, number>();
    for (const item of allTemplateRows) {
      const word = normalizeWordInput(item.row.word);
      const definitionKey = normalizeDefinitionKey(getReviewDefinition(item.row));
      if (word) wordCounts.set(word, (wordCounts.get(word) ?? 0) + 1);
      if (definitionKey) definitionCounts.set(definitionKey, (definitionCounts.get(definitionKey) ?? 0) + 1);
    }

    const seenWords = new Set<string>();
    const seenDefinitions = new Set<string>();
    const duplicateRowKeys = new Set<string>();
    const duplicateFamilyRowKeys = new Set<string>();
    for (const item of allTemplateRows) {
      const rowKey = keyForRow(item.template.key, item.slot.slotId);
      const word = normalizeWordInput(item.row.word);
      const definitionKey = normalizeDefinitionKey(getReviewDefinition(item.row));
      const hasWordFamily = Boolean(word) && (wordCounts.get(word) ?? 0) > 1;
      const hasDefinitionFamily = Boolean(definitionKey) && (definitionCounts.get(definitionKey) ?? 0) > 1;
      const duplicateByWord = Boolean(word) && seenWords.has(word);
      const duplicateByDefinition = Boolean(definitionKey) && seenDefinitions.has(definitionKey);
      if (hasWordFamily || hasDefinitionFamily) duplicateFamilyRowKeys.add(rowKey);
      if (duplicateByWord || duplicateByDefinition) duplicateRowKeys.add(rowKey);
      if (word) seenWords.add(word);
      if (definitionKey) seenDefinitions.add(definitionKey);
    }
    return {
      rowKeys: duplicateRowKeys,
      familyRowKeys: duplicateFamilyRowKeys,
    };
  }, [allTemplateRows]);
  const allRowsErrorRowKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const [rowKey, messages] of validation.rowMessages.entries()) {
      if ((messages?.length ?? 0) > 0) keys.add(rowKey);
    }
    return keys;
  }, [validation.rowMessages]);
  const filteredAllTemplateRows = useMemo(() => {
    const normalizedQuery = allRowsSearchQuery.trim().toLocaleLowerCase();
    return allTemplateRows.filter((item) => {
      const rowKey = keyForRow(item.template.key, item.slot.slotId);
      const word = normalizeWordInput(item.row.word);
      const definition = String(item.slot.numberedClue ?? item.row.manualNumberedClue ?? getReviewDefinition(item.row));
      if (allRowsShowDuplicatesOnly && !allRowsDuplicateIndex.familyRowKeys.has(rowKey)) return false;
      if (allRowsShowErrorsOnly && !allRowsErrorRowKeys.has(rowKey)) return false;
      if (reviewTab === "all" && allRowsShowPhotoOnly && !isEffectivePhotoDefinition(item.template, item.slot)) {
        return false;
      }
      if (!normalizedQuery) return true;
      return (
        word.toLocaleLowerCase().includes(normalizedQuery) || definition.toLocaleLowerCase().includes(normalizedQuery)
      );
    });
  }, [
    allRowsDuplicateIndex,
    allRowsErrorRowKeys,
    allRowsSearchQuery,
    allRowsShowDuplicatesOnly,
    allRowsShowErrorsOnly,
    allRowsShowPhotoOnly,
    allTemplateRows,
    reviewTab,
  ]);
  const duplicateRowsCount = allRowsDuplicateIndex.familyRowKeys.size;
  const errorRowsCount = allRowsErrorRowKeys.size;
  const photoRowsCount = useMemo(
    () =>
      allTemplateRows.reduce((acc, item) => (isEffectivePhotoDefinition(item.template, item.slot) ? acc + 1 : acc), 0),
    [allTemplateRows],
  );
  const visibleBookmarkedRowIndexes = useMemo(() => {
    const indexes: number[] = [];
    for (let index = 0; index < filteredAllTemplateRows.length; index += 1) {
      if (filteredAllTemplateRows[index]?.row.bookmarked) indexes.push(index);
    }
    return indexes;
  }, [filteredAllTemplateRows]);
  const handleReviewTabChange = useCallback((tab: ReviewListTab) => {
    if (tab !== "proofreading") lastNavigatedBookmarkKeyRef.current = null;
    setReviewTab(tab);
  }, []);
  function updateReviewListFilter<T>(update: (value: T) => void, value: T) {
    update(value);
    if (listValidationDetailsRef.current) {
      listValidationDetailsRef.current.open = false;
    }
    if (dialogScrollParent) {
      dialogScrollParent.scrollTop = 0;
    } else {
      reviewListRef.current?.scrollTo({ top: 0 });
    }
  }
  const navigateToNextBookmark = useCallback(() => {
    if (visibleBookmarkedRowIndexes.length === 0) return;
    const previousKey = lastNavigatedBookmarkKeyRef.current;
    const previousPosition = visibleBookmarkedRowIndexes.findIndex((index) => {
      const item = filteredAllTemplateRows[index];
      return item ? keyForRow(item.template.key, item.slot.slotId) === previousKey : false;
    });
    const nextPosition = (previousPosition + 1) % visibleBookmarkedRowIndexes.length;
    const nextIndex = visibleBookmarkedRowIndexes[nextPosition] ?? visibleBookmarkedRowIndexes[0];
    const nextItem = nextIndex == null ? null : filteredAllTemplateRows[nextIndex];
    if (nextIndex == null || !nextItem) return;
    lastNavigatedBookmarkKeyRef.current = keyForRow(nextItem.template.key, nextItem.slot.slotId);
    reviewListRef.current?.scrollToIndex({
      index: nextIndex,
      align: "center",
      behavior: "smooth",
    });
  }, [filteredAllTemplateRows, visibleBookmarkedRowIndexes]);
  function toggleAllRowsSort(field: ReviewListSortField) {
    if (reviewTab === "all" && allRowsTemplateSort) {
      setAllRowsTemplateSort((previous) => {
        if (!previous) return previous;
        if (previous.thenBy?.field !== field) return { ...previous, thenBy: { field, direction: "asc" } };
        return { ...previous, thenBy: previous.thenBy.direction === "asc" ? { field, direction: "desc" } : null };
      });
      return;
    }
    setAllRowsTextSort((previous) => ({
      field,
      direction: previous.field === field && previous.direction === "asc" ? "desc" : "asc",
    }));
  }
  function toggleAllRowsTemplateSort() {
    setAllRowsTemplateSort((previous) => {
      if (!previous) return { direction: "asc", thenBy: null };
      return previous.direction === "asc" ? { ...previous, direction: "desc" } : null;
    });
  }
  const AllRowsTemplateSortIcon =
    allRowsTemplateSortDirection == null ? ArrowUpDown : allRowsTemplateSortDirection === "asc" ? ArrowUp : ArrowDown;
  const definitionUsageCountByKey = useMemo(() => {
    const usage = new Map<string, number>();
    for (const rows of Object.values(slotsByTemplate)) {
      for (const row of rows) {
        const text = getReviewDefinition(row);
        if (!text) continue;
        const key = normalizeDefinitionKey(text);
        usage.set(key, (usage.get(key) ?? 0) + 1);
      }
    }
    return usage;
  }, [slotsByTemplate]);
  const draftLoading = Boolean(reviewData) && templates.length > 0 && !draftHydrated;
  const reviewLoading = loading || draftLoading;

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!open) {
      setDialogScrollParent(null);
      return;
    }
    let rafId = 0;
    let attempts = 0;
    const resolveScrollParent = () => {
      const scrollParentId = reviewTab === "proofreading" ? "fill-review-dialog-scroll" : "fill-review-dialog-content";
      const nextParent = document.getElementById(scrollParentId);
      if (nextParent) {
        setDialogScrollParent(nextParent);
        return;
      }
      if (attempts >= 10) {
        setDialogScrollParent(null);
        return;
      }
      attempts += 1;
      rafId = window.requestAnimationFrame(resolveScrollParent);
    };
    resolveScrollParent();
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [open, reviewTab]);

  const requestCandidates = useCallback(
    async (template: FillReviewTemplate, slot: FillReviewSlot) => {
      const key = keyForRow(template.key, slot.slotId);
      try {
        setCandidateLoadingKey(key);
        const mask = buildMask(template, slot);
        const candidates = await onRequestCandidates({
          templateKey: template.key,
          slotId: slot.slotId,
          mask,
          limit: 120,
        });
        setCandidateMap((prev) => ({ ...prev, [key]: candidates }));
      } catch (err) {
        const { status } = getActionErrorMeta(err);
        toast.error(status === 403 ? t("forbidden") : t("scanwordsReviewCandidatesError"));
      } finally {
        setCandidateLoadingKey(null);
      }
    },
    [buildMask, onRequestCandidates, t],
  );

  const applyRowImageChange = useCallback(
    (templateKey: string, row: EditableSlot, { image, deletedId }: { image?: WordImageOption; deletedId?: string }) => {
      function updateImages(images: WordImageOption[]) {
        if (image && !images.some((item) => item.id === image.id)) return [image, ...images];
        if (deletedId) return images.filter((item) => item.id !== deletedId);
        return images;
      }

      setSlotsByTemplate((previous) =>
        Object.fromEntries(
          Object.entries(previous).map(([key, rows]) => [
            key,
            rows.map((current) => {
              if (current.wordId !== row.wordId) return current;
              const isSameRow =
                key === templateKey &&
                current.slotId === row.slotId &&
                current.opredId === row.opredId &&
                current.definition === row.definition;
              const selectedImageId = image && isSameRow ? image.id : current.selectedImageId;
              return {
                ...current,
                availableImages: updateImages(current.availableImages),
                selectedImageId: deletedId === selectedImageId ? null : selectedImageId,
              };
            }),
          ]),
        ),
      );
      setCandidateMap((previous) =>
        Object.fromEntries(
          Object.entries(previous).map(([key, candidates]) => [
            key,
            candidates.map((candidate) =>
              candidate.wordId === row.wordId
                ? { ...candidate, availableImages: updateImages(candidate.availableImages ?? []) }
                : candidate,
            ),
          ]),
        ),
      );
    },
    [],
  );

  const runRowImageOperation = useCallback(
    async (
      templateKey: string,
      row: EditableSlot,
      operation: { type: "upload" | "generate" | "delete"; url: string; init: RequestInit; deletedId?: string },
    ) => {
      if (!canManageImages || !row.wordId || imageMutationPendingRef.current) return;
      imageMutationPendingRef.current = true;
      imageMutationVersionRef.current += 1;
      const epoch = imageOperationEpochRef.current;
      const rowKey = keyForRow(templateKey, row.slotId);
      setImageBusyRowKey(rowKey);
      if (operation.type === "generate") setImageGeneratingRowKey(rowKey);
      setRowImageError(rowKey, null);

      const fallbackKey =
        operation.type === "delete"
          ? "scanwordsReviewImageDeleteError"
          : operation.type === "upload"
            ? "scanwordsReviewImageUploadError"
            : "scanwordsReviewImageGenerateError";
      try {
        const reviewQuery =
          !canWriteDictionary && reviewJobId
            ? new URLSearchParams({ reviewJobId, templateKey, slotId: String(row.slotId) })
            : null;
        const url = reviewQuery ? `${operation.url}?${reviewQuery}` : operation.url;
        const response = await fetch(url, operation.init);
        const payload = (await response.json().catch(() => ({}))) as WordImageUploadErrorPayload & {
          image?: WordImageOption;
        };
        if (epoch !== imageOperationEpochRef.current) return;
        if (!response.ok || (operation.type !== "delete" && !payload.image)) {
          const message =
            operation.type === "generate"
              ? formatWordImageGenerationError(response.status, payload.errorCode, t)
              : formatWordImageUploadError(payload, t, fallbackKey);
          setRowImageError(rowKey, message);
          toast.error(message);
          return;
        }
        applyRowImageChange(templateKey, row, { image: payload.image, deletedId: operation.deletedId });
      } catch {
        if (epoch !== imageOperationEpochRef.current) return;
        const message = t(fallbackKey);
        setRowImageError(rowKey, message);
        toast.error(message);
      } finally {
        imageMutationPendingRef.current = false;
        imageMutationVersionRef.current += 1;
        setImageBusyRowKey(null);
        setImageGeneratingRowKey(null);
      }
    },
    [applyRowImageChange, canManageImages, canWriteDictionary, reviewJobId, setRowImageError, t],
  );

  const applyNewWord = useCallback(
    (target: WordCreateTarget, payload: NewWordCreatedPayload) => {
      const normalizedWord = normalizeWordInput(payload.word);
      if (!wordMatchesFixedLetters(normalizedWord, target.fixedLetters)) {
        toast.error(t("scanwordsReviewValidationError"));
        return;
      }
      const nextOptions = payload.definitions
        .map((item) => ({
          text: item.text.trim(),
          difficulty: normalizeDefinitionDifficulty(item.difficulty),
        }))
        .filter((item) => item.text.length > 0)
        .map((item) => ({ opredId: null, text: item.text, difficulty: item.difficulty }));
      const template = templates.find((item) => item.key === target.templateKey);
      const pairedMaxLength = template
        ? getPairedDefinitionMaxLength(template, target.slotId, definitionLimits.maxPerCell)
        : null;
      const firstDefinition =
        pickReviewDefinition(nextOptions, { definition: "", opredId: null }, pairedMaxLength)?.text ?? "";

      for (const definition of nextOptions) {
        moderationCreatedRef.current.newWords.add(`${target.language}:${normalizedWord}:${definition.text}`);
      }

      updateSlot(target.templateKey, target.slotId, (slot) => ({
        ...slot,
        word: normalizedWord,
        wordId: null,
        definition: firstDefinition || slot.definition,
        opredId: null,
        definitionOptions: nextOptions.length > 0 ? nextOptions : slot.definitionOptions,
        availableImages: [],
        selectedImageId: null,
      }));
    },
    [definitionLimits.maxPerCell, t, templates, updateSlot],
  );

  const applyAddedDefinitions = useCallback(
    (target: DefinitionCreateTarget, payload: AddDefinitionCreatedPayload) => {
      const appended = payload.definitions
        .map((item) => ({
          text: item.text.trim(),
          difficulty: normalizeDefinitionDifficulty(item.difficulty),
        }))
        .filter((item) => item.text.length > 0);
      if (!appended.length) return;

      for (const definition of appended) {
        moderationCreatedRef.current.newDefinitions.add(`${target.wordId}:${definition.text}`);
      }

      updateSlot(target.templateKey, target.slotId, (slot) => {
        const nextOptions = [...slot.definitionOptions];
        for (const definition of appended) {
          if (!nextOptions.some((option) => option.text === definition.text)) {
            nextOptions.push({ opredId: null, text: definition.text, difficulty: definition.difficulty });
          }
        }
        return {
          ...slot,
          definition: appended[0]?.text ?? slot.definition,
          opredId: null,
          definitionOptions: nextOptions,
        };
      });
    },
    [updateSlot],
  );

  const applyEditedDefinition = useCallback(
    (target: DefinitionEditTarget, text: string) => {
      const nextDefinition = text.trim();
      if (!nextDefinition) return;
      moderationCreatedRef.current.newDefinitions.add(`${target.wordId}:${nextDefinition}`);
      updateSlot(target.templateKey, target.slotId, (slot) => {
        const nextOptions = [...slot.definitionOptions];
        const baseOption =
          nextOptions.find((option) => option.opredId === target.opredId) ??
          nextOptions.find((option) => option.text === target.definition);
        const nextDifficulty = baseOption?.difficulty ?? null;
        if (!nextOptions.some((option) => option.text === nextDefinition)) {
          nextOptions.push({ opredId: null, text: nextDefinition, difficulty: nextDifficulty });
        }
        return {
          ...slot,
          definition: nextDefinition,
          opredId: null,
          definitionOptions: nextOptions,
        };
      });
    },
    [updateSlot],
  );

  const sendModerationCards = useCallback(async () => {
    if (!reviewData) return;
    const requests: Array<Promise<Response>> = [];
    const newWordKeys = new Set<string>();
    const newDefKeys = new Set<string>();

    for (const template of reviewData.templates) {
      const rows = slotsByTemplate[template.key] ?? [];
      for (const row of rows) {
        const word = normalizeWordInput(row.word);
        const definition = getReviewDefinition(row);
        if (!word || !definition) continue;
        const selectedDefinitionOption =
          row.definitionOptions.find((option) => option.text === definition && option.opredId === row.opredId) ??
          row.definitionOptions.find((option) => option.text === definition);
        const definitionDifficulty = Number.isFinite(selectedDefinitionOption?.difficulty as number)
          ? Math.trunc(selectedDefinitionOption?.difficulty as number)
          : PENDING_DEFAULT_DEFINITION_DIFFICULTY;
        const definitionPayload = { definition, difficulty: definitionDifficulty };

        if (!row.wordId) {
          const key = `${template.language}:${word}:${definition}`;
          if (moderationCreatedRef.current.newWords.has(key)) continue;
          if (newWordKeys.has(key)) continue;
          newWordKeys.add(key);
          requests.push(
            fetch("/api/pending/create-new", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                word,
                language: template.language,
                definitions: [definitionPayload],
              }),
            }),
          );
          continue;
        }

        const knownDefinition = row.definitionOptions.some((option) => option.text === definition);
        if (!knownDefinition) {
          const key = `${row.wordId}:${definition}`;
          if (moderationCreatedRef.current.newDefinitions.has(key)) continue;
          if (newDefKeys.has(key)) continue;
          newDefKeys.add(key);
          requests.push(
            fetch("/api/pending/create", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                wordId: row.wordId,
                language: template.language,
                definitions: [definitionPayload],
              }),
            }),
          );
        }
      }
    }

    if (!requests.length) return;
    const results = await Promise.allSettled(requests);
    const failed = results.filter((result) => result.status === "rejected");
    const badResponses = await Promise.all(
      results
        .filter((result): result is PromiseFulfilledResult<Response> => result.status === "fulfilled")
        .map(async (result) => {
          if (result.value.ok) return null;
          return result.value.status;
        }),
    );
    const failedCount = failed.length + badResponses.filter((value) => value != null).length;
    if (failedCount > 0) {
      toast.error(t("scanwordsReviewModerationWarn", { count: failedCount }));
    }
  }, [reviewData, slotsByTemplate, t]);

  const handleFinalizeConfirmationOpenChange = useCallback((nextOpen: boolean) => {
    setFinalizeConfirmationOpen(nextOpen);
    if (!nextOpen) {
      setFinalizeConfirmationInput("");
    }
  }, []);

  const runFinalize = useCallback(async () => {
    if (!canFinalize || !reviewData) return;
    const payload = buildFinalizePayload(reviewData, slotsByTemplate, definitionLimits);

    setSubmitting(true);
    try {
      if (draftPersistTimeoutRef.current) {
        clearTimeout(draftPersistTimeoutRef.current);
        draftPersistTimeoutRef.current = null;
      }
      await sendModerationCards();
      await onFinalize(payload);
      if (reviewJobId) {
        await deleteServerReviewDraft(reviewJobId);
      }
      if (draftStorageKey && typeof window !== "undefined") {
        window.localStorage.removeItem(draftStorageKey);
      }
      toast.success(t("scanwordsReviewFinalizeSuccess"));
    } catch {
      // error toast is handled by hook
    } finally {
      setSubmitting(false);
    }
  }, [
    canFinalize,
    definitionLimits,
    onFinalize,
    reviewData,
    sendModerationCards,
    slotsByTemplate,
    draftStorageKey,
    reviewJobId,
    t,
  ]);

  const handleFinalize = useCallback(async () => {
    if (!reviewData) return;
    if (validation.messages.length > 0) {
      const firstTemplateWithErrors = templates.find(
        (template) => (validation.templateMessages.get(template.key)?.length ?? 0) > 0,
      );
      if (firstTemplateWithErrors?.key && firstTemplateWithErrors.key !== selectedTemplateKey) {
        setSelectedTemplateKey(firstTemplateWithErrors.key);
      }
      handleFinalizeConfirmationOpenChange(true);
      return;
    }
    await runFinalize();
  }, [
    handleFinalizeConfirmationOpenChange,
    reviewData,
    runFinalize,
    selectedTemplateKey,
    templates,
    validation.messages.length,
    validation.templateMessages,
  ]);

  const handleFinalizeWithWarnings = useCallback(async () => {
    if (!finalizeConfirmationMatched) return;
    handleFinalizeConfirmationOpenChange(false);
    await runFinalize();
  }, [finalizeConfirmationMatched, handleFinalizeConfirmationOpenChange, runFinalize]);
  const finalizeDisabled = reviewLoading || !reviewData || finalizing || submitting || imageBusyRowKey != null;
  const finalizeLabel = finalizing || submitting ? t("loading") : t("scanwordsReviewFinalize");

  const renderFinalizeButton = useCallback(
    () => (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            onClick={() => void handleFinalize()}
            disabled={finalizeDisabled}
            aria-label={t("scanwordsReviewFinalize")}
          >
            {finalizeLabel}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t("scanwordsReviewFinalize")}</TooltipContent>
      </Tooltip>
    ),
    [finalizeDisabled, finalizeLabel, handleFinalize, t],
  );

  const renderReviewRow = ({
    template,
    slot,
    row,
    showTemplateName,
    highlightDuplicate = false,
    compact = false,
  }: {
    template: FillReviewTemplate;
    slot: FillReviewSlot;
    row: EditableSlot;
    showTemplateName: boolean;
    highlightDuplicate?: boolean;
    compact?: boolean;
  }) => {
    const rowKey = keyForRow(template.key, slot.slotId);
    const numberedClue = slot.numberedClue ?? row.manualNumberedClue ?? undefined;
    const canAssignNumber =
      reviewTab === "byTemplate" && slot.numberedClue === undefined && canUseNumberedClue(slot, row);
    const editManualNumber =
      reviewTab === "byTemplate" && slot.numberedClue === undefined && numberedClue !== undefined;
    const numberedClueBadge = numberedClue !== undefined && (
      <span className="inline-flex size-6 items-center justify-center rounded bg-neutral-600 font-bold text-white">
        <span className="sr-only">{t("scanwordsNumberedClueReviewLabel", { number: numberedClue })}</span>
        <span aria-hidden>{numberedClue}</span>
      </span>
    );
    const isCandidateLoading = candidateLoadingKey === rowKey;
    const rowErrors = validation.rowMessages.get(rowKey);
    const rowHasError = rowErrors != null && rowErrors.length > 0;
    const rowErrorId = rowHasError ? `${rowErrorIdPrefix}-${encodeURIComponent(rowKey)}` : undefined;
    const rowErrorList = rowHasError && (
      <ul
        id={rowErrorId}
        className={cn(
          "grid gap-1 wrap-anywhere text-xs leading-snug font-medium text-destructive [contain:inline-size]",
          (compact || numberedClue !== undefined) && "mt-1",
        )}
      >
        {rowErrors.map((message) => (
          <li key={message} className="flex items-start gap-1.5">
            <CircleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span className="min-w-0">{message}</span>
          </li>
        ))}
      </ul>
    );
    const rowHighlightClass = cn(
      rowHasError ? "fill-review-error-row-bg" : highlightDuplicate ? "bg-orange-500/10" : "",
      compact && row.bookmarked && !rowHasError && "bg-amber-500/10 [box-shadow:inset_3px_0_0_rgb(245_158_11)]",
    );
    const rowMetaClass = rowHasError ? "text-[11px] font-medium text-destructive" : "text-[11px] text-muted-foreground";
    const candidates = candidateMap[rowKey] ?? [];
    const wordOptions = buildWordOptions(row, candidates);
    const currentWordValue = keyForWordOption(row.wordId, row.word);
    const selectedWordValue = wordOptions.some((option) => option.value === currentWordValue) ? currentWordValue : "";
    const selectedWordOption = wordOptions.find((option) => option.value === selectedWordValue) ?? null;
    const currentDefinition = (row.definition ?? "").trim();
    const currentDefinitionKey = normalizeDefinitionKey(currentDefinition);
    const pairedMaxLength = getPairedDefinitionMaxLength(template, slot.slotId, definitionLimits.maxPerCell);
    const filteredDefinitionOptions = row.definitionOptions.filter((option) => {
      const text = (option.text ?? "").trim();
      if (!text) return false;
      const key = normalizeDefinitionKey(text);
      const isCurrent = text === currentDefinition;
      if (isCurrent) return true;
      const totalUsed = definitionUsageCountByKey.get(key) ?? 0;
      const usedByCurrentRow = numberedClue === undefined && key === currentDefinitionKey ? 1 : 0;
      return totalUsed - usedByCurrentRow <= 0;
    });
    filteredDefinitionOptions.sort((a, b) => {
      const difficultyA = a.difficulty ?? Number.POSITIVE_INFINITY;
      const difficultyB = b.difficulty ?? Number.POSITIVE_INFINITY;
      if (difficultyA !== difficultyB) return difficultyA - difficultyB;
      return a.text.trim().length - b.text.trim().length;
    });
    const pairedDefinitionWarning =
      pairedMaxLength != null &&
      currentDefinition.length > 0 &&
      currentDefinition.length < PAIRED_DEFINITION_MIN_LENGTH;
    const hasPreferredPairedDefinition =
      pairedMaxLength != null &&
      filteredDefinitionOptions.some((option) => isPreferredPairedDefinition(option.text, pairedMaxLength));
    const selectedDefIndex = filteredDefinitionOptions.findIndex(
      (option) => option.text === row.definition && option.opredId === row.opredId,
    );
    const selectedDefIndexByText =
      selectedDefIndex >= 0
        ? selectedDefIndex
        : filteredDefinitionOptions.findIndex((option) => option.text === row.definition);
    const selectedDefinitionDifficulty = normalizeDefinitionDifficulty(
      selectedDefIndexByText >= 0 ? filteredDefinitionOptions[selectedDefIndexByText]?.difficulty : null,
    );
    const intersectionIndexes = new Set(slot.intersections.map((item) => item.index));
    const fixedLetters = buildFixedLetters(template, slot);
    const templateLang = toSupportedLanguage(template.language);
    const { definitionImages, wordImages } = getReviewSlotImageGroups(row, slot.photoAreaBounds);
    const imageGroups = [
      { label: "scanwordsReviewImagesOfDefinition", images: definitionImages },
      { label: "scanwordsReviewImagesOfWord", images: wordImages },
    ];
    const resolvedSelectedImageId = resolveReviewSlotImageId(row, slot.photoAreaBounds);
    const selectedImage = [...definitionImages, ...wordImages].find((image) => image.id === resolvedSelectedImageId);
    const imageScopeKey = `${reviewJobId ?? ""}:${rowKey}:${row.opredId ?? ""}`;
    const imageScope = row.opredId ? (imageScopeByDefinition[imageScopeKey] ?? "definition") : "word";
    const imageCollectionUrl = row.wordId
      ? rowImageCollectionUrl(row.wordId, imageScope === "definition" ? row.opredId : null)
      : null;
    const photoAreaSize = getPhotoAreaSize(slot.photoAreaBounds);
    const imageUploadArea = canManageImages ? photoAreaSize : null;
    const imageError = imageErrorByRowKey[rowKey] ?? null;
    const imageBusy = imageBusyRowKey != null;
    const fileInputId = `${rowKey}-image-upload`;
    const compactBookmarkControl = compact ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className={cn(
              "size-10 shrink-0 md:size-6",
              row.bookmarked ? "text-amber-600 hover:text-amber-700 dark:text-amber-400" : "text-muted-foreground",
            )}
            onClick={() =>
              updateSlot(template.key, slot.slotId, (prev) => ({
                ...prev,
                bookmarked: !prev.bookmarked,
              }))
            }
            aria-label={row.bookmarked ? t("scanwordsReviewRemoveBookmark") : t("scanwordsReviewAddBookmark")}
            aria-pressed={row.bookmarked}
          >
            <Bookmark className={cn("size-3.5", row.bookmarked && "fill-current")} aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {row.bookmarked ? t("scanwordsReviewRemoveBookmark") : t("scanwordsReviewAddBookmark")}
        </TooltipContent>
      </Tooltip>
    ) : null;

    return (
      <tr
        key={rowKey}
        className={cn(
          "grid min-w-0 border-b last:border-b-0 md:table-row md:border-0",
          compact && "grid-cols-[auto_minmax(0,1fr)]",
          rowHighlightClass,
        )}
      >
        {compact && (
          <td className="block w-10 min-w-10 self-center align-top py-0.5 pl-1 md:table-cell">
            {compactBookmarkControl}
          </td>
        )}
        {compact && (
          <td className="block self-center align-top px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground md:table-cell md:w-16 md:min-w-16 md:px-1 md:text-center">
            <span className="md:hidden">{t("scanwordsReviewTemplateNumber")} </span>
            {resolveTemplatePageNumber(template)}
          </td>
        )}
        <td
          className={cn(
            "block min-w-0 align-top px-2 py-2 md:table-cell",
            compact && "col-span-full md:w-[220px] md:min-w-[220px] md:py-0.5",
            showTemplateName && "md:w-[280px] md:min-w-[280px]",
          )}
        >
          <div className={cn("grid", compact ? "gap-0" : "gap-2")}>
            {showTemplateName && !compact && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                <span className="min-w-0 wrap-anywhere">
                  {t("scanwordsReviewWordTemplate", { name: template.sourceName ?? template.name })}
                </span>
                {rowHasError && (
                  <Badge variant="destructive" size="sm" className="px-1.5 text-[10px]">
                    {t("scanwordsTemplateError")}
                  </Badge>
                )}
                {highlightDuplicate && (
                  <Badge
                    variant="outline"
                    size="sm"
                    className="border-orange-400/70 bg-orange-500/10 px-1.5 text-[10px] text-orange-500"
                  >
                    {t("scanwordsReviewDuplicateBadge")}
                  </Badge>
                )}
              </div>
            )}
            {!compact && (
              <div className={rowMetaClass}>
                #{slot.slotId} · {slot.dir} · {slot.r}:{slot.c} · {t("scanwordsReviewLength", { count: slot.len })}
              </div>
            )}
            {numberedClue !== undefined ? (
              <span className="wrap-anywhere px-2 py-0.5 text-sm font-medium">{row.word}</span>
            ) : (
              <div className={cn("flex items-center gap-2", compact && "gap-1.5")}>
                <Select
                  value={selectedWordValue ?? ""}
                  disabled={isCandidateLoading || finalizing || submitting}
                  onOpenChange={(isOpen) => {
                    if (!isOpen) return;
                    if (isCandidateLoading) return;
                    void requestCandidates(template, slot);
                  }}
                  onValueChange={(value) => {
                    if (!value) return;
                    const selectedOption = wordOptions.find((option) => option.value === value);
                    if (!selectedOption) return;
                    if (!wordMatchesFixedLetters(selectedOption.word, fixedLetters)) return;
                    updateSlot(template.key, slot.slotId, (prev) => {
                      const nextDefinitions = selectedOption.definitions;
                      const unusedDefinitions = nextDefinitions.filter((option) => {
                        const key = normalizeDefinitionKey(option.text);
                        return (
                          (definitionUsageCountByKey.get(key) ?? 0) -
                            (key === normalizeDefinitionKey(prev.definition) ? 1 : 0) <=
                          0
                        );
                      });
                      const selectedDefinition =
                        pickReviewDefinition(
                          pairedMaxLength == null ? nextDefinitions : unusedDefinitions,
                          prev,
                          pairedMaxLength,
                        ) ?? pickReviewDefinition(nextDefinitions, prev, null);
                      return {
                        ...prev,
                        word: selectedOption.word,
                        wordId: selectedOption.wordId,
                        definition: selectedDefinition?.text ?? "",
                        opredId: selectedDefinition?.opredId ?? null,
                        definitionOptions: nextDefinitions,
                        availableImages: selectedOption.availableImages,
                        selectedImageId: prev.wordId === selectedOption.wordId ? prev.selectedImageId : null,
                      };
                    });
                    if (selectedOption.wordId && isEffectivePhotoDefinition(template, slot)) {
                      const selectedWordId = selectedOption.wordId;
                      const epoch = imageOperationEpochRef.current;
                      const version = imageMutationVersionRef.current;
                      void loadReviewWordImages(selectedWordId).then((images) => {
                        if (
                          !images ||
                          epoch !== imageOperationEpochRef.current ||
                          version !== imageMutationVersionRef.current ||
                          imageMutationPendingRef.current
                        )
                          return;
                        updateSlot(template.key, slot.slotId, (current) =>
                          current.wordId === selectedWordId ? { ...current, availableImages: images } : current,
                        );
                      });
                    }
                  }}
                >
                  <SelectTrigger
                    size={compact ? "xs" : "default"}
                    className={cn(
                      "min-w-0 flex-1 px-2 text-sm",
                      compact
                        ? "data-[size=xs]:h-auto min-h-10 md:min-h-6 data-[size=xs]:py-1 text-[13px]"
                        : "data-[size=default]:h-auto min-h-10 md:min-h-8 py-1",
                      rowHasError && "border-destructive/60 ring-1 ring-destructive/30",
                    )}
                  >
                    {isCandidateLoading ? (
                      <span className="inline-flex items-center gap-2 text-muted-foreground">
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                        <span>{t("loading")}</span>
                      </span>
                    ) : selectedWordOption ? (
                      <span
                        className={cn(
                          "inline-flex min-w-0 flex-wrap font-sans text-[12px] tracking-[0.12em]",
                          compact && "text-[11px]",
                        )}
                      >
                        {Array.from({ length: slot.len }, (_, index) => {
                          const letter = selectedWordOption.word[index] ?? ".";
                          const cell = slot.cells[index];
                          const letterKey = `${selectedWordOption.value}:${cell?.[0] ?? slot.r}:${cell?.[1] ?? slot.c}`;
                          return (
                            <span
                              key={letterKey}
                              className={
                                intersectionIndexes.has(index)
                                  ? "font-bold text-blue-600 dark:text-blue-400"
                                  : "font-normal"
                              }
                            >
                              {letter}
                            </span>
                          );
                        })}
                      </span>
                    ) : (
                      <span className="whitespace-normal text-left text-muted-foreground">
                        {t("scanwordsReviewSelectCandidate")}
                      </span>
                    )}
                  </SelectTrigger>
                  <SelectContent>
                    {isCandidateLoading && (
                      <SelectItem value={`${rowKey}:loading`} disabled>
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="size-3.5 animate-spin" aria-hidden />
                          <span>{t("loading")}</span>
                        </span>
                      </SelectItem>
                    )}
                    {wordOptions.map((option) => (
                      <SelectItem
                        key={option.value}
                        value={option.value}
                        disabled={!wordMatchesFixedLetters(option.word, fixedLetters)}
                      >
                        <span
                          className={cn(
                            "inline-flex font-sans text-[12px] tracking-[0.12em]",
                            compact && "text-[11px]",
                          )}
                        >
                          {Array.from({ length: slot.len }, (_, index) => {
                            const letter = option.word[index] ?? ".";
                            const cell = slot.cells[index];
                            const letterKey = `${option.value}:${cell?.[0] ?? slot.r}:${cell?.[1] ?? slot.c}`;
                            return (
                              <span
                                key={letterKey}
                                className={
                                  intersectionIndexes.has(index)
                                    ? "font-bold text-blue-600 dark:text-blue-400"
                                    : "font-normal"
                                }
                              >
                                {letter}
                              </span>
                            );
                          })}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {canWriteDictionary && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        className={cn("size-10 shrink-0", compact ? "md:size-6" : "md:size-8")}
                        onClick={() => {
                          const mask = buildMask(template, slot);
                          const fixedLetters = Array.from(mask)
                            .map((letter, index) => {
                              if (letter === ".") return null;
                              return { index, letter };
                            })
                            .filter((item): item is { index: number; letter: string } => item != null);
                          setWordCreateTarget({
                            templateKey: template.key,
                            slotId: slot.slotId,
                            language: template.language,
                            length: slot.len,
                            fixedLetters,
                          });
                        }}
                        aria-label={t("new")}
                      >
                        <CirclePlus className={cn(compact ? "size-3.5" : "size-4")} aria-hidden />
                        <span className="sr-only">{t("new")}</span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t("new")}</TooltipContent>
                  </Tooltip>
                )}
              </div>
            )}
          </div>
        </td>
        <td
          className={cn(
            "col-span-full block min-w-0 align-top px-2 pb-3 md:table-cell",
            compact ? "md:py-0.5" : "md:py-2",
          )}
        >
          {numberedClue !== undefined && !editManualNumber ? (
            <>
              {numberedClueBadge}
              {rowErrorList}
            </>
          ) : (
            <div className={cn("grid", compact ? "gap-0" : "gap-2")}>
              {showTemplateName && !compact && (
                <div aria-hidden className="invisible hidden flex-wrap items-center gap-2 text-[11px] md:flex">
                  <span className="min-w-0 wrap-anywhere">
                    {t("scanwordsReviewWordTemplate", { name: template.sourceName ?? template.name })}
                  </span>
                  {rowHasError && (
                    <Badge variant="destructive" size="sm" className="px-1.5 text-[10px]">
                      {t("scanwordsTemplateError")}
                    </Badge>
                  )}
                  {highlightDuplicate && (
                    <Badge
                      variant="outline"
                      size="sm"
                      className="border-orange-400/70 bg-orange-500/10 px-1.5 text-[10px] text-orange-500"
                    >
                      {t("scanwordsReviewDuplicateBadge")}
                    </Badge>
                  )}
                </div>
              )}
              {!compact && numberedClue === undefined && (
                <div className={cn("flex items-center gap-2", rowMetaClass)}>
                  <span>
                    {pairedMaxLength == null
                      ? t("scanwordsReviewDefinitionLen", { count: row.definition.trim().length })
                      : t("scanwordsReviewPairedDefinitionLength", {
                          count: currentDefinition.length,
                          max: pairedMaxLength,
                        })}
                  </span>
                  {isEffectivePhotoDefinition(template, slot) && (
                    <span
                      className="inline-flex size-3.5 shrink-0 items-center justify-center rounded border border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                      role="img"
                      title={t("scanwordsReviewPhotoDefinition")}
                      aria-label={t("scanwordsReviewPhotoDefinition")}
                    >
                      <Image className="size-3" aria-hidden />
                    </span>
                  )}
                </div>
              )}
              <div className={cn("flex flex-wrap items-start gap-2 md:flex-nowrap", compact && "gap-1.5")}>
                {numberedClue === undefined && (
                  <>
                    <Select
                      value={selectedDefIndexByText >= 0 ? String(selectedDefIndexByText) : ""}
                      disabled={isCandidateLoading || finalizing || submitting}
                      onValueChange={(value) => {
                        if (!value) return;
                        const index = Number.parseInt(value, 10);
                        if (!Number.isFinite(index) || index < 0) return;
                        const option = filteredDefinitionOptions[index];
                        if (!option) return;
                        updateSlot(template.key, slot.slotId, (prev) => ({
                          ...prev,
                          definition: option.text,
                          opredId: option.opredId,
                        }));
                      }}
                    >
                      <SelectTrigger
                        size={compact ? "xs" : "default"}
                        aria-label={t("scanwordsReviewChooseDefinition")}
                        aria-describedby={rowErrorId}
                        className={cn(
                          "w-full min-w-0 items-start px-2 text-sm md:w-auto md:flex-1",
                          compact
                            ? "data-[size=xs]:h-auto min-h-10 md:min-h-6 data-[size=xs]:py-1 text-[13px]"
                            : "data-[size=default]:h-auto min-h-10 md:min-h-8 py-1.5",
                          rowHasError && "border-destructive/60 ring-1 ring-destructive/30",
                        )}
                      >
                        {isCandidateLoading ? (
                          <span className="inline-flex items-center gap-2 text-muted-foreground">
                            <Loader2 className="size-3.5 animate-spin" aria-hidden />
                            <span>{t("loading")}</span>
                          </span>
                        ) : (
                          <span
                            className={cn(
                              "flex w-full min-w-0 items-start gap-2 whitespace-normal text-left leading-snug",
                              compact && "gap-1.5 leading-tight",
                              row.definition ? "" : "text-muted-foreground",
                            )}
                          >
                            <span className="min-w-0 flex-1 wrap-anywhere">{row.definition || t("definition")}</span>
                            {compact && selectedDefinitionDifficulty != null && (
                              <Badge variant="outline" size="sm" className="shrink-0 px-1 text-[9px] font-normal">
                                {`${t("difficultyFilterLabel")} ${selectedDefinitionDifficulty}`}
                              </Badge>
                            )}
                          </span>
                        )}
                      </SelectTrigger>
                      <SelectContent className="max-w-(--radix-select-content-available-width) [&_[data-slot=select-item]>span:last-child]:min-w-0 [&_[data-slot=select-item]>span:last-child]:flex-1">
                        {isCandidateLoading && (
                          <SelectItem value={`${rowKey}:definition-loading`} disabled>
                            <span className="inline-flex items-center gap-2">
                              <Loader2 className="size-3.5 animate-spin" aria-hidden />
                              <span>{t("loading")}</span>
                            </span>
                          </SelectItem>
                        )}
                        {filteredDefinitionOptions.length === 0 && (
                          <SelectItem value={`${rowKey}:definition-empty`} disabled>
                            {t("noData")}
                          </SelectItem>
                        )}
                        {filteredDefinitionOptions.map((option, index) => {
                          const definitionLength = option.text.trim().length;
                          return (
                            <SelectItem key={`${option.opredId ?? "custom"}:${option.text}`} value={String(index)}>
                              <div className="flex w-full min-w-0 items-start gap-2 pr-1">
                                <span className="min-w-0 flex-1 wrap-anywhere leading-snug">{option.text}</span>
                                <div className="flex shrink-0 flex-wrap justify-end gap-1">
                                  <Badge
                                    variant="secondary"
                                    size="sm"
                                    className="px-1.5 text-[10px] font-normal"
                                    title={t("scanwordsReviewDefinitionLen", { count: definitionLength })}
                                  >
                                    {t("scanwordsReviewLength", { count: definitionLength })}
                                  </Badge>
                                  {Number.isFinite(option.difficulty as number) && (
                                    <Badge variant="outline" size="sm" className="px-1.5 text-[10px] font-normal">
                                      {`${t("difficultyFilterLabel")} ${option.difficulty}`}
                                    </Badge>
                                  )}
                                </div>
                              </div>
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                    {canWriteDictionary && (
                      <>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              className={cn("size-10 shrink-0", compact ? "md:size-6" : "md:size-8")}
                              onClick={(event) => {
                                if (!row.wordId) return;
                                const buttonRect = event.currentTarget.getBoundingClientRect();
                                const existing = row.definitionOptions.map((option, index) => ({
                                  id: option.opredId ?? `custom-${slot.slotId}-${index}`,
                                  text: option.text,
                                  ...(templateLang ? { lang: templateLang } : {}),
                                }));
                                setDefinitionCreateTarget({
                                  templateKey: template.key,
                                  slotId: slot.slotId,
                                  wordId: row.wordId,
                                  word: row.word,
                                  language: template.language,
                                  existing,
                                  openAnchor: {
                                    x: buttonRect.left,
                                    y: buttonRect.top,
                                  },
                                });
                              }}
                              disabled={!row.wordId}
                              aria-label={t("addDefinition")}
                            >
                              <CirclePlus className={cn(compact ? "size-3.5" : "size-4")} aria-hidden />
                              <span className="sr-only">{t("addDefinition")}</span>
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>{t("addDefinition")}</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              className={cn("size-10 shrink-0", compact ? "md:size-6" : "md:size-8")}
                              onClick={() => {
                                if (!row.opredId || !row.wordId) return;
                                setDefinitionEditTarget({
                                  templateKey: template.key,
                                  slotId: slot.slotId,
                                  wordId: row.wordId,
                                  opredId: row.opredId,
                                  definition: row.definition,
                                });
                              }}
                              disabled={!row.opredId || !row.wordId}
                              aria-label={t("editDefinition")}
                            >
                              <SquarePen className={cn(compact ? "size-3.5" : "size-4")} aria-hidden />
                              <span className="sr-only">{t("editDefinition")}</span>
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>{t("editDefinition")}</TooltipContent>
                        </Tooltip>
                      </>
                    )}
                  </>
                )}
                {(canAssignNumber || editManualNumber) && (
                  <ReviewNumberPicker
                    number={numberedClue}
                    slotId={slot.slotId}
                    usedNumbers={selectedSlotByNumber}
                    canAssign={canAssignNumber}
                    disabled={isCandidateLoading || finalizing || submitting}
                    errorId={rowErrorId}
                    onChange={(number) => {
                      updateSlot(template.key, slot.slotId, (prev) => ({ ...prev, manualNumberedClue: number }));
                    }}
                  />
                )}
              </div>
              {rowErrorList}
              {pairedDefinitionWarning && (
                <output className="flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                  <CircleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
                  <span>
                    {t(
                      hasPreferredPairedDefinition
                        ? "scanwordsReviewPairedDefinitionShort"
                        : "scanwordsReviewPairedDefinitionUnavailable",
                      { min: PAIRED_DEFINITION_MIN_LENGTH, max: pairedMaxLength },
                    )}
                  </span>
                </output>
              )}
              {!compact && isEffectivePhotoDefinition(template, slot) && (
                <div className="rounded-md border bg-muted/20 p-3">
                  {imageUploadArea ? (
                    <div className="mb-3">
                      <PhotoImageSizeHint area={imageUploadArea} />
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {imageUploadArea ? null : (
                      <div className="text-xs text-muted-foreground">
                        {photoAreaSize
                          ? t("scanwordsReviewImageArea", {
                              width: photoAreaSize.width,
                              height: photoAreaSize.height,
                            })
                          : t("scanwordsReviewImageAreaUnknown")}
                      </div>
                    )}
                    {canManageImages && (
                      <div className="ml-auto flex flex-wrap items-center gap-2">
                        {row.wordId && row.opredId && (
                          <Select
                            value={imageScope}
                            onValueChange={(value) => {
                              if (value === "definition" || value === "word") {
                                setImageScopeByDefinition((previous) => ({ ...previous, [imageScopeKey]: value }));
                              }
                            }}
                            disabled={imageBusy || finalizing || submitting}
                          >
                            <SelectTrigger size="sm" aria-label={t("scanwordsReviewImageScope")}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="definition">{t("scanwordsReviewImageToDefinition")}</SelectItem>
                              <SelectItem value="word">{t("scanwordsReviewImageToWord")}</SelectItem>
                            </SelectContent>
                          </Select>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={
                            !imageCollectionUrl ||
                            !row.definition.trim() ||
                            !photoAreaSize ||
                            imageBusy ||
                            finalizing ||
                            submitting
                          }
                          onClick={() => {
                            if (!imageCollectionUrl || !photoAreaSize) return;
                            void runRowImageOperation(template.key, row, {
                              type: "generate",
                              url: `${imageCollectionUrl}/generate`,
                              init: {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  ...(imageScope === "word" ? { definition: row.definition } : {}),
                                  targetWidth: photoAreaSize.width,
                                  targetHeight: photoAreaSize.height,
                                }),
                              },
                            });
                          }}
                        >
                          {imageGeneratingRowKey === rowKey
                            ? t("scanwordsReviewImageGenerating")
                            : t("scanwordsReviewImageGenerate")}
                        </Button>
                        <Input
                          id={fileInputId}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="hidden"
                          disabled={!row.wordId || imageBusy || finalizing || submitting}
                          onChange={(event) => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = "";
                            if (!file || !imageCollectionUrl) return;
                            const form = new FormData();
                            form.append("file", file, file.name);
                            if (photoAreaSize) {
                              form.append("targetWidth", String(photoAreaSize.width));
                              form.append("targetHeight", String(photoAreaSize.height));
                            }
                            void runRowImageOperation(template.key, row, {
                              type: "upload",
                              url: imageCollectionUrl,
                              init: { method: "POST", body: form },
                            });
                          }}
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!row.wordId || imageBusy || finalizing || submitting}
                          onClick={() => {
                            const input = document.getElementById(fileInputId) as HTMLInputElement | null;
                            input?.click();
                          }}
                        >
                          {imageBusy ? t("loading") : t("scanwordsReviewImageUpload")}
                        </Button>
                      </div>
                    )}
                  </div>
                  {!row.wordId && (
                    <div className="mt-2 text-xs text-muted-foreground">{t("scanwordsReviewImageWordRequired")}</div>
                  )}
                  {selectedImage && (
                    <div className="mt-3 grid gap-2">
                      <div className="overflow-hidden rounded border bg-background">
                        <NextImage
                          src={selectedImage.url}
                          alt={selectedImage.fileName}
                          width={selectedImage.width}
                          height={selectedImage.height}
                          className="h-32 w-full object-contain"
                          unoptimized
                        />
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t("scanwordsReviewImageMeta", {
                          width: selectedImage.width,
                          height: selectedImage.height,
                        })}
                      </div>
                    </div>
                  )}
                  {imageGroups.some(({ images }) => images.length) && (
                    <div className="mt-3 grid gap-3">
                      <div className="text-xs font-medium">{t("scanwordsReviewImageChoose")}</div>
                      {imageGroups
                        .filter(({ images }) => images.length)
                        .map(({ label, images }) => (
                          <fieldset key={label} className="grid min-w-0 gap-2">
                            <legend className="mb-2 text-xs text-muted-foreground">{t(label)}</legend>
                            <div className="grid gap-2 sm:grid-cols-2">
                              {images.map((image) => {
                                const active = resolvedSelectedImageId === image.id;
                                return (
                                  <div
                                    key={image.id}
                                    className={cn(
                                      "grid gap-2 rounded border p-2",
                                      active ? "border-sky-500 bg-sky-500/10" : "border-border",
                                    )}
                                  >
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      aria-pressed={active}
                                      className="h-auto overflow-hidden rounded border bg-background p-0 hover:bg-background dark:hover:bg-background"
                                      onClick={() =>
                                        updateSlot(template.key, slot.slotId, (prev) => ({
                                          ...prev,
                                          selectedImageId: image.id,
                                        }))
                                      }
                                      disabled={imageBusy || finalizing || submitting}
                                    >
                                      <NextImage
                                        src={image.url}
                                        alt={image.fileName}
                                        width={image.width}
                                        height={image.height}
                                        className="h-24 w-full object-contain"
                                        unoptimized
                                      />
                                    </Button>
                                    <div className="flex items-center justify-between gap-2">
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        className={cn(
                                          "block h-auto min-w-0 shrink wrap-anywhere p-0 text-left text-xs whitespace-normal hover:bg-transparent dark:hover:bg-transparent",
                                          active ? "font-medium text-foreground" : "font-normal text-muted-foreground",
                                        )}
                                        onClick={() =>
                                          updateSlot(template.key, slot.slotId, (prev) => ({
                                            ...prev,
                                            selectedImageId: image.id,
                                          }))
                                        }
                                        disabled={imageBusy || finalizing || submitting}
                                      >
                                        {image.fileName}
                                      </Button>
                                      {canManageImages && (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          className="h-7 px-2 text-destructive"
                                          onClick={() => {
                                            if (!row.wordId) return;
                                            const url = image.opredId
                                              ? image.url
                                              : `${rowImageCollectionUrl(row.wordId, null)}/${encodeURIComponent(image.id)}`;
                                            void runRowImageOperation(template.key, row, {
                                              type: "delete",
                                              url,
                                              init: { method: "DELETE" },
                                              deletedId: image.id,
                                            });
                                          }}
                                          disabled={imageBusy || finalizing || submitting}
                                        >
                                          {t("delete")}
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </fieldset>
                        ))}
                    </div>
                  )}
                  {imageError && <div className="mt-2 text-xs text-destructive">{imageError}</div>}
                </div>
              )}
            </div>
          )}
        </td>
      </tr>
    );
  };

  const templateSortAriaDirection = templateSort?.direction === "asc" ? "ascending" : "descending";
  const renderTemplateSortButton = (field: TemplateSortField) => {
    const active = templateSort?.field === field;
    const ascending = templateSort?.direction === "asc";
    const SortIcon = active ? (ascending ? ArrowUp : ArrowDown) : ArrowUpDown;
    const label = t(TEMPLATE_SORT_LABELS[field]);
    const button = (
      <Button
        type="button"
        variant="ghost"
        className="h-auto gap-1 p-0 text-xs font-medium has-[>svg]:px-0 hover:bg-transparent hover:text-foreground"
        aria-label={field === "slot" ? label : undefined}
        aria-pressed={active}
        aria-description={active ? t(ascending ? "scanwordsReviewSortAsc" : "scanwordsReviewSortDesc") : undefined}
        disabled={finalizing || submitting}
        onClick={() =>
          setTemplateSort((previous) => ({
            field,
            direction: previous?.field === field && previous.direction === "asc" ? "desc" : "asc",
          }))
        }
      >
        {field === "slot" ? "№" : label}
        <SortIcon className={cn("size-3", !active && "opacity-60")} aria-hidden />
      </Button>
    );

    if (field !== "slot") return button;
    return (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    );
  };

  const validationMessageList = (
    <>
      <ul className="mt-1 grid gap-1">
        {visibleValidationMessages.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
      {hiddenValidationMessagesCount > 0 && (
        <div className="mt-1 text-[11px] text-destructive/80">
          {t("scanwordsReviewErrorsMore", { count: hiddenValidationMessagesCount })}
        </div>
      )}
    </>
  );

  return (
    <TooltipProvider>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className={cn(
            "max-h-[calc(100dvh-1rem)] max-w-[calc(100%-1rem)] grid-cols-1 overflow-y-auto p-3 sm:w-[calc(100%-2rem)] sm:max-h-[calc(100dvh-2rem)] sm:max-w-[1240px] sm:p-6",
            reviewTab === "proofreading" &&
              "h-[calc(100dvh-1rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-h-[calc(100dvh-1rem)] sm:max-w-[1360px] sm:p-3",
          )}
          aria-describedby={undefined}
          id="fill-review-dialog-content"
        >
          <DialogHeader className={cn("text-left", reviewTab === "proofreading" && "gap-0 px-1")}>
            <DialogTitle className="pr-8 leading-tight">{t("scanwordsReviewTitle")}</DialogTitle>
            {reviewTab !== "proofreading" && (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <DialogDescription className="flex-1">{t("scanwordsReviewDescription")}</DialogDescription>
                {canFinalize ? <div className="shrink-0 max-sm:[&>button]:w-full">{renderFinalizeButton()}</div> : null}
              </div>
            )}
          </DialogHeader>

          <div
            id="fill-review-dialog-scroll"
            className={cn("pr-1", reviewTab === "proofreading" && "min-h-0 overflow-y-auto pr-0")}
          >
            {reviewLoading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                <span>{t("loading")}</span>
              </div>
            )}
            {!reviewLoading && !reviewData && <div className="text-sm text-muted-foreground">{t("noData")}</div>}
            {!reviewLoading && reviewData && (
              <div className={cn("grid gap-3", reviewTab === "proofreading" && "gap-2")}>
                {staleDraftCount > 0 && (
                  <output className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
                    {t("scanwordsReviewStaleDraftWarning", { count: staleDraftCount })}
                  </output>
                )}
                <div
                  className={cn(
                    "-mx-1 flex flex-wrap items-center gap-2 border-b bg-background px-1 pb-2 xl:sticky xl:-top-6 xl:z-30 xl:h-12 xl:flex-nowrap xl:pb-0",
                    reviewTab === "proofreading" && "mx-0 xl:top-0 xl:h-10",
                  )}
                >
                  <div className="inline-flex max-w-full flex-wrap items-center rounded-md border p-0.5 xl:shrink-0">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant={reviewTab === "byTemplate" ? "secondary" : "ghost"}
                          className="h-9 px-2 text-xs md:h-7"
                          onClick={() => handleReviewTabChange("byTemplate")}
                        >
                          {t("scanwordsReviewTabByTemplate")}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{t("scanwordsReviewTabByTemplate")}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant={reviewTab === "all" ? "secondary" : "ghost"}
                          className="h-9 px-2 text-xs md:h-7"
                          onClick={() => handleReviewTabChange("all")}
                        >
                          {t("scanwordsReviewTabAll")}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{t("scanwordsReviewTabAll")}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant={reviewTab === "proofreading" ? "secondary" : "ghost"}
                          className="h-9 px-2 text-xs md:h-7"
                          onClick={() => handleReviewTabChange("proofreading")}
                        >
                          {t("scanwordsReviewTabProofreading")}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{t("scanwordsReviewTabProofreading")}</TooltipContent>
                    </Tooltip>
                  </div>

                  {reviewTab !== "byTemplate" && (
                    <div className="flex w-full min-w-0 flex-wrap items-center gap-2 xl:flex-1 xl:flex-nowrap xl:justify-end-safe xl:overflow-x-auto">
                      {reviewTab === "proofreading" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 shrink-0 gap-1.5 px-2 text-xs"
                          onClick={navigateToNextBookmark}
                          disabled={
                            reviewLoading || finalizing || submitting || visibleBookmarkedRowIndexes.length === 0
                          }
                        >
                          <Bookmark className="size-3.5 fill-current" aria-hidden />
                          <span>
                            {t("scanwordsReviewGoToBookmark", {
                              count: visibleBookmarkedRowIndexes.length,
                            })}
                          </span>
                        </Button>
                      )}
                      <Input
                        value={allRowsSearchQuery}
                        onChange={(event) => updateReviewListFilter(setAllRowsSearchQuery, event.target.value)}
                        placeholder={t("scanwordsReviewSearchPlaceholder")}
                        aria-label={t("scanwordsReviewSearchAria")}
                        className="h-9 w-full sm:w-[220px] xl:h-8 xl:shrink-0"
                        disabled={reviewLoading || finalizing || submitting}
                      />
                      <Label
                        htmlFor="scanwords-review-show-duplicates-only"
                        className="inline-flex text-xs font-normal text-muted-foreground xl:shrink-0"
                      >
                        <Checkbox
                          id="scanwords-review-show-duplicates-only"
                          checked={allRowsShowDuplicatesOnly}
                          onCheckedChange={(checked) =>
                            updateReviewListFilter(setAllRowsShowDuplicatesOnly, checked === true)
                          }
                          disabled={reviewLoading || finalizing || submitting}
                          aria-label={t("scanwordsReviewShowDuplicatesOnlyAria")}
                        />
                        <span>{t("scanwordsReviewShowDuplicatesOnly", { count: duplicateRowsCount })}</span>
                      </Label>
                      <Label
                        htmlFor="scanwords-review-show-errors-only"
                        className="inline-flex text-xs font-normal text-muted-foreground xl:shrink-0"
                      >
                        <Checkbox
                          id="scanwords-review-show-errors-only"
                          checked={allRowsShowErrorsOnly}
                          onCheckedChange={(checked) =>
                            updateReviewListFilter(setAllRowsShowErrorsOnly, checked === true)
                          }
                          disabled={reviewLoading || finalizing || submitting}
                          aria-label={t("scanwordsReviewShowErrorsOnlyAria")}
                        />
                        <span>{t("scanwordsReviewShowErrorsOnly", { count: errorRowsCount })}</span>
                      </Label>
                      {reviewTab === "all" && (
                        <Label
                          htmlFor="scanwords-review-show-photo-only"
                          className="inline-flex text-xs font-normal text-muted-foreground xl:shrink-0"
                        >
                          <Checkbox
                            id="scanwords-review-show-photo-only"
                            checked={allRowsShowPhotoOnly}
                            onCheckedChange={(checked) =>
                              updateReviewListFilter(setAllRowsShowPhotoOnly, checked === true)
                            }
                            disabled={reviewLoading || finalizing || submitting}
                            aria-label={t("scanwordsReviewShowPhotoOnlyAria")}
                          />
                          <span>{t("scanwordsReviewShowPhotoOnly", { count: photoRowsCount })}</span>
                        </Label>
                      )}
                    </div>
                  )}
                </div>

                {reviewTab !== "byTemplate" && (
                  <output className="text-xs text-muted-foreground">
                    {t("scanwordsReviewRowsShown", {
                      shown: filteredAllTemplateRows.length,
                      total: allTemplateRows.length,
                    })}
                  </output>
                )}

                {reviewTab === "byTemplate" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="basis-full text-xs text-muted-foreground sm:basis-auto">
                      {t("scanwordsReviewTemplate")}
                    </span>
                    <Select
                      value={selectedTemplate?.key ?? ""}
                      onValueChange={(value) => setSelectedTemplateKey(value)}
                      disabled={reviewLoading || finalizing || submitting}
                    >
                      <SelectTrigger
                        aria-label={t("scanwordsReviewTemplate")}
                        className="min-w-0 flex-1 px-2 text-sm sm:w-56 sm:flex-none"
                      >
                        {selectedTemplate ? (
                          <span className="inline-flex w-full min-w-0 items-center gap-2">
                            {selectedTemplateHasErrors ? (
                              <CircleAlert className="size-4 shrink-0 text-amber-600" aria-hidden />
                            ) : (
                              <CircleCheckBig className="size-4 shrink-0 text-emerald-500" aria-hidden />
                            )}
                            <span className="truncate">{selectedTemplate.sourceName ?? selectedTemplate.name}</span>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{t("scanwordsReviewTemplate")}</span>
                        )}
                      </SelectTrigger>
                      <SelectContent className="max-w-(--radix-select-content-available-width) [&_[data-slot=select-item]>span:last-child]:min-w-0">
                        {templates.map((template) => {
                          const hasErrors = (validation.templateMessages.get(template.key)?.length ?? 0) > 0;
                          return (
                            <SelectItem key={template.key} value={template.key}>
                              <span className="inline-flex w-full items-center gap-2">
                                {hasErrors ? (
                                  <CircleAlert className="size-4 shrink-0 text-amber-600" aria-hidden />
                                ) : (
                                  <CircleCheckBig className="size-4 shrink-0 text-emerald-500" aria-hidden />
                                )}
                                <span className="min-w-0 wrap-anywhere">{template.sourceName ?? template.name}</span>
                              </span>
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          aria-label={t("scanwordsReviewCopyTemplateWords")}
                          onClick={(event) => void copyTemplateWords(event.currentTarget)}
                          disabled={!selectedSlots.some((row) => row.word.trim())}
                        >
                          <Copy aria-hidden />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{t("scanwordsReviewCopyTemplateWords")}</TooltipContent>
                    </Tooltip>
                  </div>
                )}

                {error && (
                  <div className="fill-review-error-panel-bg wrap-anywhere rounded border border-destructive/40 p-2 text-xs text-destructive">
                    {error}
                  </div>
                )}
                {visibleValidationMessages.length > 0 && (
                  <div className="fill-review-error-panel-bg wrap-anywhere rounded border border-destructive/40 p-2 text-xs text-destructive">
                    {reviewTab === "byTemplate" ? (
                      <>
                        <div className="font-medium">{t("scanwordsReviewErrorsTitle")}</div>
                        {validationMessageList}
                      </>
                    ) : (
                      <details ref={listValidationDetailsRef}>
                        <summary className="cursor-pointer font-medium">
                          {t("scanwordsReviewErrorsTitle")} ({validationMessagesForCurrentView.length})
                        </summary>
                        {validationMessageList}
                      </details>
                    )}
                  </div>
                )}

                {reviewTab === "byTemplate" && selectedTemplate && (
                  <div className="overflow-x-clip rounded border">
                    <table className="block w-full text-xs md:table">
                      <thead className="block bg-muted/40 text-left md:table-header-group">
                        <tr className="flex flex-wrap md:table-row">
                          <th
                            scope="col"
                            aria-sort={templateSort?.field === "word" ? templateSortAriaDirection : undefined}
                            className="bg-muted px-2 py-2 font-medium xl:sticky xl:top-6 xl:z-20"
                          >
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              {renderTemplateSortButton("slot")}
                              {renderTemplateSortButton("word")}
                            </div>
                          </th>
                          <th
                            scope="col"
                            aria-sort={templateSort?.field === "definition" ? templateSortAriaDirection : undefined}
                            className="bg-muted px-2 py-2 font-medium xl:sticky xl:top-6 xl:z-20"
                          >
                            {renderTemplateSortButton("definition")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="block md:table-row-group">
                        {selectedTemplateSlots.map((slot) => {
                          const row = selectedSlotById.get(slot.slotId);
                          if (!row) return null;
                          return renderReviewRow({
                            template: selectedTemplate,
                            slot,
                            row,
                            showTemplateName: false,
                          });
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {reviewTab !== "byTemplate" && (
                  <div className="overflow-x-clip rounded border">
                    <table
                      className={cn(
                        "block w-full bg-background text-xs md:table xl:sticky xl:z-20",
                        reviewTab === "proofreading" ? "md:table-fixed xl:top-10" : "xl:top-6",
                      )}
                    >
                      {reviewTab === "proofreading" && (
                        <colgroup className="hidden md:table-column-group">
                          <col className="w-10" />
                          <col className="w-16" />
                          <col className="w-[220px]" />
                          <col />
                        </colgroup>
                      )}
                      <thead className="block bg-muted/40 text-left md:table-header-group">
                        <tr className="flex flex-wrap items-center md:table-row">
                          {reviewTab === "proofreading" && (
                            <th className="hidden w-10 min-w-10 px-1 py-1 md:table-cell" aria-hidden />
                          )}
                          {reviewTab === "proofreading" && (
                            <th className="relative px-2 py-1 text-center font-medium md:w-16 md:min-w-16 md:px-0">
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="mr-1 inline-flex align-middle md:absolute md:top-1/2 md:left-0 md:mr-0 md:-translate-y-1/2">
                                    <Checkbox
                                      id="scanwords-review-group-by-template"
                                      checked={proofreadingGroupByTemplate}
                                      onCheckedChange={(checked) => setProofreadingGroupByTemplate(checked === true)}
                                      disabled={reviewLoading || finalizing || submitting}
                                      aria-label={t("scanwordsReviewGroupByTemplateAria")}
                                    />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>{t("scanwordsReviewGroupByTemplate")}</TooltipContent>
                              </Tooltip>
                              <span className="text-[11px] leading-none">{t("scanwordsReviewTemplateNumber")}</span>
                            </th>
                          )}
                          <th
                            className={cn(
                              "px-2 font-medium",
                              reviewTab === "proofreading"
                                ? "py-1 md:w-[220px] md:min-w-[220px]"
                                : "py-2 md:w-[280px] md:min-w-[280px]",
                            )}
                          >
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              {reviewTab === "all" && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      className="h-auto gap-1 p-0 text-xs font-medium has-[>svg]:px-0 hover:bg-transparent hover:text-foreground"
                                      onClick={toggleAllRowsTemplateSort}
                                      disabled={reviewLoading || finalizing || submitting}
                                      aria-label={t("scanwordsReviewSortByTemplateNumber")}
                                      aria-pressed={allRowsTemplateSortDirection !== null}
                                      aria-description={
                                        allRowsTemplateSortDirection
                                          ? t(
                                              allRowsTemplateSortDirection === "asc"
                                                ? "scanwordsReviewSortAsc"
                                                : "scanwordsReviewSortDesc",
                                            )
                                          : undefined
                                      }
                                    >
                                      {t("scanwordsReviewTemplateNumber")}
                                      <AllRowsTemplateSortIcon
                                        className={cn("size-3", !allRowsTemplateSortDirection && "opacity-60")}
                                        aria-hidden
                                      />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>{t("scanwordsReviewSortByTemplateNumber")}</TooltipContent>
                                </Tooltip>
                              )}
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    className={cn(
                                      "h-auto gap-1 p-0 text-xs font-medium hover:bg-transparent hover:text-foreground",
                                      reviewTab === "all" && "has-[>svg]:px-0",
                                    )}
                                    onClick={() => toggleAllRowsSort("word")}
                                    disabled={reviewLoading || finalizing || submitting}
                                    aria-pressed={activeTextSort?.field === "word"}
                                  >
                                    <span>{t("word")}</span>
                                    {activeTextSort?.field === "word" ? (
                                      activeTextSort.direction === "asc" ? (
                                        <ArrowUp className="size-3" aria-hidden />
                                      ) : (
                                        <ArrowDown className="size-3" aria-hidden />
                                      )
                                    ) : (
                                      <ArrowUpDown className="size-3 opacity-60" aria-hidden />
                                    )}
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>{t("word")}</TooltipContent>
                              </Tooltip>
                            </div>
                          </th>
                          <th className={cn("px-2 font-medium", reviewTab === "proofreading" ? "py-1" : "py-2")}>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  className="h-auto gap-1 p-0 text-xs font-medium hover:bg-transparent hover:text-foreground"
                                  onClick={() => toggleAllRowsSort("definition")}
                                  disabled={reviewLoading || finalizing || submitting}
                                  aria-pressed={activeTextSort?.field === "definition"}
                                >
                                  <span>{t("definition")}</span>
                                  {activeTextSort?.field === "definition" ? (
                                    activeTextSort.direction === "asc" ? (
                                      <ArrowUp className="size-3" aria-hidden />
                                    ) : (
                                      <ArrowDown className="size-3" aria-hidden />
                                    )
                                  ) : (
                                    <ArrowUpDown className="size-3 opacity-60" aria-hidden />
                                  )}
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent>{t("definition")}</TooltipContent>
                            </Tooltip>
                          </th>
                        </tr>
                      </thead>
                    </table>
                    {filteredAllTemplateRows.length === 0 ? (
                      <div className="px-2 py-4 text-xs text-muted-foreground">{t("noData")}</div>
                    ) : (
                      <Virtuoso
                        ref={reviewListRef}
                        data={filteredAllTemplateRows}
                        initialItemCount={Math.min(filteredAllTemplateRows.length, 120)}
                        customScrollParent={dialogScrollParent ?? undefined}
                        style={
                          dialogScrollParent ? undefined : { height: reviewTab === "proofreading" ? "60dvh" : "70dvh" }
                        }
                        computeItemKey={(index, item) =>
                          item ? keyForRow(item.template.key, item.slot.slotId) : `missing-row:${index}`
                        }
                        itemContent={(_, item) => {
                          if (!item) return null;
                          const rowKey = keyForRow(item.template.key, item.slot.slotId);
                          return (
                            <table
                              className={cn(
                                "block w-full text-xs md:table",
                                reviewTab === "proofreading" && "md:table-fixed",
                              )}
                            >
                              {reviewTab === "proofreading" && (
                                <colgroup className="hidden md:table-column-group">
                                  <col className="w-10" />
                                  <col className="w-16" />
                                  <col className="w-[220px]" />
                                  <col />
                                </colgroup>
                              )}
                              <tbody className="block md:table-row-group">
                                {renderReviewRow({
                                  template: item.template,
                                  slot: item.slot,
                                  row: item.row,
                                  showTemplateName: reviewTab === "all",
                                  highlightDuplicate: allRowsDuplicateIndex.rowKeys.has(rowKey),
                                  compact: reviewTab === "proofreading",
                                })}
                              </tbody>
                            </table>
                          );
                        }}
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {canWriteDictionary && (
            <>
              <NewWordModal
                open={wordCreateTarget != null}
                onOpenChange={(nextOpen) => {
                  if (!nextOpen) setWordCreateTarget(null);
                }}
                languageOverride={wordCreateTarget?.language}
                wordConstraint={wordCreateConstraint}
                onCreated={(payload) => {
                  if (!wordCreateTarget) return;
                  applyNewWord(wordCreateTarget, payload);
                }}
              />
              <AddDefinitionModal
                wordId={definitionCreateTarget?.wordId ?? ""}
                open={definitionCreateTarget != null}
                onOpenChange={(nextOpen) => {
                  if (!nextOpen) setDefinitionCreateTarget(null);
                }}
                wordText={definitionCreateTarget?.word}
                existing={definitionCreateTarget?.existing}
                languageOverride={definitionCreateTarget?.language}
                openAnchor={definitionCreateTarget?.openAnchor}
                onCreated={(payload) => {
                  if (!definitionCreateTarget) return;
                  applyAddedDefinitions(definitionCreateTarget, payload);
                }}
              />
              <EditDefinitionModal
                open={definitionEditTarget != null}
                onOpenChange={(nextOpen) => {
                  if (!nextOpen) setDefinitionEditTarget(null);
                }}
                defId={definitionEditTarget?.opredId ?? ""}
                initialValue={definitionEditTarget?.definition ?? ""}
                pendingOnly
                onSaved={({ pendingCreated, text }) => {
                  if (pendingCreated && definitionEditTarget) {
                    applyEditedDefinition(definitionEditTarget, text);
                    toast.success(t("definitionChangeQueued"));
                  }
                  setDefinitionEditTarget(null);
                }}
              />
            </>
          )}

          <DialogFooter className={cn(reviewTab === "proofreading" && "border-t pt-2")}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={finalizing || submitting}
                >
                  {t("close")}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("close")}</TooltipContent>
            </Tooltip>
            {canFinalize ? renderFinalizeButton() : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={canFinalize && finalizeConfirmationOpen} onOpenChange={handleFinalizeConfirmationOpenChange}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{t("scanwordsReviewFinalizeConfirmTitle")}</DialogTitle>
            <DialogDescription>{t("scanwordsReviewFinalizeConfirmDescription")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="scanwords-review-finalize-confirm">
              {t("typeToConfirm", { keyword: finalizeConfirmKeyword })}
            </Label>
            <Input
              id="scanwords-review-finalize-confirm"
              value={finalizeConfirmationInput}
              onChange={(event) => setFinalizeConfirmationInput(event.target.value)}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              disabled={submitting || finalizing}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleFinalizeConfirmationOpenChange(false)}
              disabled={submitting || finalizing}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleFinalizeWithWarnings()}
              disabled={!finalizeConfirmationMatched || submitting || finalizing}
            >
              {t("scanwordsReviewFinalizeConfirmAction")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
