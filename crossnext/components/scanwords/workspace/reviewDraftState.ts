import { getPhotoAreaSize, isNumberedClueNumber, isPhotoImageRatioAllowed } from "@megacross/cross-clues";
import type {
  FillDefinitionLimits,
  FillFinalizePayload,
  FillPhotoAreaBounds,
  FillReviewDefinitionOption,
  FillReviewPayload,
  FillReviewSlot,
  FillReviewTemplate,
  TemplateSetupPayload,
  WordImageOption,
} from "./model";

export type PersistedReviewRow = {
  templateKey: string;
  slotId: number;
  manualNumberedClue?: number | null;
  word: string;
  baseWord?: string;
  definition: string;
  wordId: string | null;
  opredId: string | null;
  imageId: string | null;
  bookmarked: boolean;
};

export type EditableReviewSlotState = {
  slotId: number;
  manualNumberedClue?: number | null;
  word: string;
  definition: string;
  wordId: string | null;
  opredId: string | null;
  definitionOptions: FillReviewDefinitionOption[];
  availableImages: WordImageOption[];
  selectedImageId: string | null;
  bookmarked: boolean;
};

export type EditableReviewTemplateState = {
  key: string;
  slots: EditableReviewSlotState[];
};

export type FixedSlotLetter = {
  index: number;
  letter: string;
};

function normalizeDefinitionDifficulty(value: number | null | undefined): number | null {
  if (!Number.isFinite(value as number)) return null;
  return Math.trunc(value as number);
}

export function normalizeWordInput(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function normalizeDefinitionKey(value: string | null | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase("ru");
}

export function normalizeDefinitionOptions(
  options: Array<Omit<FillReviewDefinitionOption, "difficulty"> & { difficulty?: number | null }> | null | undefined,
): FillReviewDefinitionOption[] {
  if (!Array.isArray(options)) return [];
  const byText = new Map<string, FillReviewDefinitionOption>();
  for (const option of options) {
    const text = (option.text ?? "").trim();
    if (!text) continue;
    const next: FillReviewDefinitionOption = {
      opredId: option.opredId ?? null,
      text,
      difficulty: normalizeDefinitionDifficulty(option.difficulty),
    };
    const key = normalizeDefinitionKey(text);
    const current = byText.get(key);
    if (!current) {
      byText.set(key, next);
      continue;
    }
    const currentHasOpredId = Boolean(current.opredId);
    const nextHasOpredId = Boolean(next.opredId);
    const currentHasDifficulty = Number.isFinite(current.difficulty as number);
    const nextHasDifficulty = Number.isFinite(next.difficulty as number);
    if (nextHasOpredId && !currentHasOpredId) {
      byText.set(key, next);
      continue;
    }
    if (!nextHasOpredId && currentHasOpredId) {
      continue;
    }
    if (nextHasDifficulty && !currentHasDifficulty) {
      byText.set(key, next);
    }
  }
  return [...byText.values()];
}

export function filterSlotImages(
  images: WordImageOption[] | null | undefined,
  bounds?: FillPhotoAreaBounds | null,
): WordImageOption[] {
  const safeImages = Array.isArray(images) ? images : [];
  const size = getPhotoAreaSize(bounds);
  return size ? safeImages.filter((image) => isPhotoImageRatioAllowed(image, size)) : safeImages;
}

export function resolveSelectedImageId(
  images: WordImageOption[] | null | undefined,
  preferredImageId?: string | null,
  bounds?: FillPhotoAreaBounds | null,
): string | null {
  const safeImages = filterSlotImages(images, bounds);
  if (preferredImageId && safeImages.some((image) => image.id === preferredImageId)) {
    return preferredImageId;
  }
  return safeImages.length === 1 ? (safeImages[0]?.id ?? null) : null;
}

export function getReviewSlotImageGroups(
  slot: Pick<EditableReviewSlotState, "wordId" | "opredId" | "availableImages">,
  bounds?: FillPhotoAreaBounds | null,
) {
  const definitionImages: WordImageOption[] = [];
  const wordImages: WordImageOption[] = [];
  for (const image of filterSlotImages(slot.availableImages, bounds)) {
    if (image.wordId !== slot.wordId) continue;
    if (image.opredId == null) wordImages.push(image);
    else if (image.opredId === slot.opredId) definitionImages.push(image);
  }
  return { definitionImages, wordImages };
}

export function resolveReviewSlotImageId(
  slot: Pick<EditableReviewSlotState, "wordId" | "opredId" | "availableImages" | "selectedImageId">,
  bounds?: FillPhotoAreaBounds | null,
): string | null {
  const { definitionImages, wordImages } = getReviewSlotImageGroups(slot, bounds);
  if (slot.selectedImageId && [...definitionImages, ...wordImages].some((image) => image.id === slot.selectedImageId)) {
    return slot.selectedImageId;
  }
  return definitionImages[0]?.id ?? resolveSelectedImageId(wordImages);
}

export function buildSlotFixedLetters(
  slot: FillReviewSlot,
  rowsBySlotId: Map<number, Pick<EditableReviewSlotState, "word">>,
): FixedSlotLetter[] {
  const byIndex = new Map<number, string>();
  for (const intersection of slot.intersections) {
    const other = rowsBySlotId.get(intersection.slotId);
    const otherWord = normalizeWordInput(other?.word ?? "");
    const letter = otherWord[intersection.otherIndex];
    if (!letter) continue;
    byIndex.set(intersection.index, letter);
  }
  return [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([index, letter]) => ({ index, letter }));
}

export function buildSlotIntersectionMask(
  slot: FillReviewSlot,
  rowsBySlotId: Map<number, Pick<EditableReviewSlotState, "word">>,
): string {
  const mask = Array.from({ length: slot.len }, () => ".");
  for (const fixed of buildSlotFixedLetters(slot, rowsBySlotId)) {
    mask[fixed.index] = fixed.letter;
  }
  return mask.join("");
}

export function wordMatchesFixedLetters(word: string, fixedLetters: FixedSlotLetter[]): boolean {
  const normalizedWord = normalizeWordInput(word);
  for (const fixed of fixedLetters) {
    if (normalizedWord[fixed.index] !== fixed.letter) return false;
  }
  return true;
}

export function buildInitialTemplateState(template: FillReviewTemplate): EditableReviewSlotState[] {
  return template.slots.map((slot) => ({
    slotId: slot.slotId,
    ...(slot.manualNumberedClue !== undefined && { manualNumberedClue: slot.manualNumberedClue }),
    word: normalizeWordInput(slot.word),
    definition: slot.definition,
    wordId: slot.wordId ?? null,
    opredId: slot.opredId ?? null,
    definitionOptions: normalizeDefinitionOptions(slot.definitionOptions),
    availableImages: Array.isArray(slot.availableImages) ? slot.availableImages : [],
    selectedImageId: slot.selectedImageId ?? null,
    bookmarked: false,
  }));
}

export function mergeTemplateStateWithTemplateSetup(
  templateKey: string,
  initialRows: EditableReviewSlotState[],
  templateSetup: TemplateSetupPayload | null | undefined,
): EditableReviewSlotState[] {
  const setupTemplate = templateSetup?.templates.find((template) => template.templateKey === templateKey) ?? null;
  if (!setupTemplate?.fixedSlots.length) return initialRows;

  const fixedBySlotId = new Map(setupTemplate.fixedSlots.map((slot) => [slot.slotId, slot]));

  return initialRows.map((initialRow) => {
    const fixedSlot = fixedBySlotId.get(initialRow.slotId);
    if (!fixedSlot) return initialRow;
    if (fixedSlot.wordId !== initialRow.wordId) return initialRow;
    return {
      ...initialRow,
      selectedImageId: fixedSlot.imageId ?? initialRow.selectedImageId ?? null,
    };
  });
}

export function normalizePersistedSlot(value: unknown): PersistedReviewRow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as {
    templateKey?: unknown;
    slotId?: unknown;
    manualNumberedClue?: unknown;
    word?: unknown;
    baseWord?: unknown;
    definition?: unknown;
    wordId?: unknown;
    opredId?: unknown;
    imageId?: unknown;
    bookmarked?: unknown;
  };
  if (typeof row.templateKey !== "string" || !row.templateKey) return null;
  const slotId = typeof row.slotId === "number" ? row.slotId : Number.NaN;
  if (!Number.isFinite(slotId)) return null;
  const word = typeof row.word === "string" ? normalizeWordInput(row.word) : "";
  const definition = typeof row.definition === "string" ? row.definition : "";
  const wordId = typeof row.wordId === "string" && row.wordId.length > 0 ? row.wordId : null;
  const opredId = typeof row.opredId === "string" && row.opredId.length > 0 ? row.opredId : null;
  const imageId = typeof row.imageId === "string" && row.imageId.length > 0 ? row.imageId : null;
  const bookmarked = row.bookmarked === true;
  return {
    templateKey: row.templateKey,
    slotId,
    ...(row.manualNumberedClue === null || isNumberedClueNumber(row.manualNumberedClue)
      ? { manualNumberedClue: row.manualNumberedClue }
      : {}),
    word,
    ...(typeof row.baseWord === "string" ? { baseWord: normalizeWordInput(row.baseWord) } : {}),
    definition,
    wordId,
    opredId,
    imageId,
    bookmarked,
  };
}

export function normalizePersistedRows(value: unknown): PersistedReviewRow[] {
  if (!Array.isArray(value)) return [];
  const rows: PersistedReviewRow[] = [];
  for (const rowRaw of value) {
    const row = normalizePersistedSlot(rowRaw);
    if (!row) continue;
    rows.push(row);
  }
  return rows;
}

export function mapPersistedRowsByTemplate(rows: PersistedReviewRow[]): Map<string, Map<number, PersistedReviewRow>> {
  const result = new Map<string, Map<number, PersistedReviewRow>>();
  for (const row of rows) {
    const bySlotId = result.get(row.templateKey) ?? new Map<number, PersistedReviewRow>();
    bySlotId.set(row.slotId, row);
    result.set(row.templateKey, bySlotId);
  }
  return result;
}

export function mergeTemplateStateWithDraft(
  initialRows: EditableReviewSlotState[],
  draftRowsBySlotId: Map<number, PersistedReviewRow> | undefined,
  template?: FillReviewTemplate,
  onStaleDraft?: (slotId: number) => void,
): EditableReviewSlotState[] {
  if (!draftRowsBySlotId?.size) return initialRows;
  const staleSlotIds = new Set<number>();
  const numberedSlotIds = new Set(
    template?.slots.filter((slot) => slot.numberedClue !== undefined).map((slot) => slot.slotId),
  );
  const initialBySlotId = new Map(initialRows.map((row) => [row.slotId, row]));
  const candidateRows = new Map(initialRows.map((row) => [row.slotId, { word: row.word }]));
  for (const row of initialRows) {
    const draft = draftRowsBySlotId.get(row.slotId);
    if (!draft || numberedSlotIds.has(row.slotId)) continue;
    if (draft.baseWord != null && normalizeWordInput(draft.baseWord) !== row.word) {
      staleSlotIds.add(row.slotId);
    } else {
      candidateRows.set(row.slotId, { word: normalizeWordInput(draft.word) || row.word });
    }
  }
  // Legacy drafts have no base identity. Keep jointly compatible edits, and
  // reject conflicting replacements until the remaining crossings are stable.
  if (template) {
    let changed = true;
    while (changed) {
      changed = false;
      const rejected: number[] = [];
      for (const slot of template.slots) {
        const draft = draftRowsBySlotId.get(slot.slotId);
        if (!draft || draft.baseWord != null || staleSlotIds.has(slot.slotId) || numberedSlotIds.has(slot.slotId))
          continue;
        const initialWord = initialBySlotId.get(slot.slotId)?.word;
        const word = candidateRows.get(slot.slotId)?.word ?? "";
        if (word === initialWord) continue;
        if (word.length !== slot.len || !wordMatchesFixedLetters(word, buildSlotFixedLetters(slot, candidateRows))) {
          rejected.push(slot.slotId);
        }
      }
      for (const slotId of rejected) {
        staleSlotIds.add(slotId);
        candidateRows.set(slotId, { word: initialBySlotId.get(slotId)?.word ?? "" });
        changed = true;
      }
    }
  }
  return initialRows.map((initialRow) => {
    const draft = draftRowsBySlotId.get(initialRow.slotId);
    if (!draft) return initialRow;
    if (numberedSlotIds.has(initialRow.slotId)) return { ...initialRow, bookmarked: draft.bookmarked };
    if (staleSlotIds.has(initialRow.slotId)) {
      onStaleDraft?.(initialRow.slotId);
      return { ...initialRow, bookmarked: draft.bookmarked };
    }
    const nextWord = normalizeWordInput(draft.word);
    const nextDefinitionOptions = [...initialRow.definitionOptions];
    const nextDefinition = draft.definition ?? "";
    const hasDefinitionInOptions =
      !nextDefinition ||
      nextDefinitionOptions.some(
        (option) => option.text === nextDefinition && option.opredId === (draft.opredId ?? null),
      ) ||
      nextDefinitionOptions.some((option) => option.text === nextDefinition);
    if (!hasDefinitionInOptions && nextDefinition) {
      const knownOption = nextDefinitionOptions.find((option) => option.text === nextDefinition);
      nextDefinitionOptions.push({
        opredId: draft.opredId ?? null,
        text: nextDefinition,
        difficulty: knownOption?.difficulty ?? null,
      });
    }

    return {
      ...initialRow,
      ...(draft.manualNumberedClue !== undefined && { manualNumberedClue: draft.manualNumberedClue }),
      word: nextWord || initialRow.word,
      definition: nextDefinition,
      wordId: draft.wordId ?? null,
      opredId: draft.opredId ?? null,
      selectedImageId: draft.imageId ?? initialRow.selectedImageId ?? null,
      bookmarked: draft.bookmarked,
      definitionOptions: nextDefinitionOptions,
    };
  });
}

export function buildEditableTemplateStates(
  templates: FillReviewTemplate[],
  draftRowsByTemplate?: Map<string, Map<number, PersistedReviewRow>> | null,
): EditableReviewTemplateState[] {
  return templates.map((template) => ({
    key: template.key,
    slots: mergeTemplateStateWithDraft(
      buildInitialTemplateState(template),
      draftRowsByTemplate?.get(template.key),
      template,
    ),
  }));
}

export function buildPersistedRows(
  templates: FillReviewTemplate[],
  slotsByTemplate: Record<string, EditableReviewSlotState[]>,
): PersistedReviewRow[] {
  const rows: PersistedReviewRow[] = [];
  for (const template of templates) {
    const initialRows = buildInitialTemplateState(template);
    const initialBySlotId = new Map(initialRows.map((row) => [row.slotId, row]));
    const currentRows = slotsByTemplate[template.key] ?? [];
    for (const currentRow of currentRows) {
      const initialRow = initialBySlotId.get(currentRow.slotId);
      if (!initialRow) continue;
      const currentWord = normalizeWordInput(currentRow.word);
      const initialWord = normalizeWordInput(initialRow.word);
      const currentWordId = currentRow.wordId ?? null;
      const initialWordId = initialRow.wordId ?? null;
      const currentDefinition = currentRow.definition ?? "";
      const initialDefinition = initialRow.definition ?? "";
      const currentOpredId = currentRow.opredId ?? null;
      const initialOpredId = initialRow.opredId ?? null;
      const currentImageId = currentRow.selectedImageId ?? null;
      const initialImageId = initialRow.selectedImageId ?? null;
      const bookmarked = currentRow.bookmarked === true;
      const unchanged =
        (currentRow.manualNumberedClue ?? null) === (initialRow.manualNumberedClue ?? null) &&
        currentWord === initialWord &&
        currentWordId === initialWordId &&
        currentDefinition === initialDefinition &&
        currentOpredId === initialOpredId &&
        currentImageId === initialImageId &&
        !bookmarked;
      if (unchanged) continue;
      rows.push({
        templateKey: template.key,
        slotId: currentRow.slotId,
        ...(currentRow.manualNumberedClue !== undefined && { manualNumberedClue: currentRow.manualNumberedClue }),
        word: currentWord,
        baseWord: initialWord,
        definition: currentDefinition,
        wordId: currentWordId,
        opredId: currentOpredId,
        imageId: currentImageId,
        bookmarked,
      });
    }
  }
  return rows;
}

export function buildFinalizePayload(
  reviewData: FillReviewPayload,
  slotsByTemplate: Record<string, EditableReviewSlotState[]>,
  definitionLimits: FillDefinitionLimits,
): FillFinalizePayload {
  return {
    templates: reviewData.templates.map((template) => ({
      key: template.key,
      slots: (slotsByTemplate[template.key] ?? []).map((slot) => ({
        slotId: slot.slotId,
        ...(slot.manualNumberedClue !== undefined && { manualNumberedClue: slot.manualNumberedClue }),
        word: normalizeWordInput(slot.word),
        definition: (slot.definition ?? "").trim(),
        wordId: slot.wordId ?? null,
        opredId: slot.opredId ?? null,
        imageId: (() => {
          const bounds = template.slots.find((item) => item.slotId === slot.slotId)?.photoAreaBounds;
          return bounds
            ? resolveReviewSlotImageId(slot, bounds)
            : (slot.selectedImageId ?? resolveReviewSlotImageId(slot));
        })(),
      })),
    })),
    definitionLimits: {
      maxPerCell: Math.max(1, Math.trunc(definitionLimits.maxPerCell)),
      maxPerHalfCell: Math.max(1, Math.trunc(definitionLimits.maxPerHalfCell)),
    },
  };
}

export function removeTemplateRows(rows: PersistedReviewRow[], templateKey: string): PersistedReviewRow[] {
  return rows.filter((row) => row.templateKey !== templateKey);
}
