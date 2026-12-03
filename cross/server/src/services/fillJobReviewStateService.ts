import {
  normalizeDefinitionKey,
  type FillReviewPayload,
  type ReviewTemplate,
} from "./fillJobReviewService";

export type ReviewTemplateStatusRow = {
  key?: string | null;
  name: string;
  status: "pending" | "running" | "done" | "error";
  error?: string | null;
  order?: number | null;
  sourceName?: string | null;
};

export type ReviewSlotOverrideInput = {
  slotId: number;
  manualNumberedClue?: number | null;
  word?: string | null;
  definition?: string | null;
  wordId?: string | null;
  opredId?: string | null;
  imageId?: string | null;
};

export type ReviewTemplateOverrideInput = {
  key: string;
  slots?: ReviewSlotOverrideInput[] | null;
};

export type ReviewUsageState = {
  solvedWordsByTemplate: Map<string, Set<string>>;
  usedWordsByTemplate: Map<string, Map<string, number>>;
  usedWordsInJob: Set<string>;
  usedWordCountInJob: Map<string, number>;
  usedDefinitionKeys: Set<string>;
};

function normalizeWordKey(word: string | null | undefined): string {
  return (word ?? "").trim().toUpperCase();
}

function normalizeDefinitionText(value: string | null | undefined): string {
  return (value ?? "").trim();
}

function normalizeNullableString(value: string | null | undefined, fallback: string | null): string | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function sortReviewTemplates(templates: ReviewTemplate[]): ReviewTemplate[] {
  return [...templates].sort((left, right) => {
    if (left.order !== right.order) return left.order - right.order;
    return left.name.localeCompare(right.name, "ru");
  });
}

export function buildFillReviewPayload(
  issue: FillReviewPayload["issue"],
  options: FillReviewPayload["options"],
  templates: ReviewTemplate[],
): FillReviewPayload {
  return {
    version: 1,
    issue: { ...issue },
    options: { ...options },
    templates: sortReviewTemplates(templates),
  };
}

export function applyReviewTemplateOverrides(
  review: FillReviewPayload,
  overrides: ReviewTemplateOverrideInput[],
): FillReviewPayload {
  if (!overrides.length) return review;
  const overridesByTemplate = new Map<string, Map<number, ReviewSlotOverrideInput>>();
  for (const template of overrides) {
    if (!template?.key) continue;
    const slotMap = new Map<number, ReviewSlotOverrideInput>();
    for (const slot of template.slots ?? []) {
      if (!slot || !Number.isFinite(slot.slotId)) continue;
      slotMap.set(Math.trunc(slot.slotId), slot);
    }
    overridesByTemplate.set(template.key, slotMap);
  }
  if (!overridesByTemplate.size) return review;

  return {
    ...review,
    templates: review.templates.map((template) => {
      const slotOverrides = overridesByTemplate.get(template.key);
      if (!slotOverrides?.size) return template;
      return {
        ...template,
        slots: template.slots.map((slot) => {
          const override = slotOverrides.get(slot.slotId);
          if (!override || slot.numberedClue !== undefined) return slot;
          return {
            ...slot,
            ...(override.manualNumberedClue !== undefined && { manualNumberedClue: override.manualNumberedClue }),
            word: override.word === undefined ? slot.word : normalizeWordKey(override.word),
            definition:
              override.definition === undefined ? slot.definition : normalizeDefinitionText(override.definition),
            wordId: normalizeNullableString(override.wordId, slot.wordId),
            opredId: normalizeNullableString(override.opredId, slot.opredId),
            selectedImageId: normalizeNullableString(override.imageId, slot.selectedImageId),
          };
        }),
      };
    }),
  };
}

export function collectReviewUsageState(
  review: FillReviewPayload,
  excludeTemplateKey?: string,
): ReviewUsageState {
  const solvedWordsByTemplate = new Map<string, Set<string>>();
  const usedWordsByTemplate = new Map<string, Map<string, number>>();
  const usedWordsInJob = new Set<string>();
  const usedWordCountInJob = new Map<string, number>();
  const usedDefinitionKeys = new Set<string>();

  for (const template of review.templates) {
    if (excludeTemplateKey && template.key === excludeTemplateKey) continue;
    const wordsInTemplate = new Set<string>();
    const slotsByWord = new Map<string, number>();
    for (const slot of template.slots) {
      const word = normalizeWordKey(slot.word);
      if (word) {
        wordsInTemplate.add(word);
        if (!slotsByWord.has(word)) slotsByWord.set(word, slot.slotId);
        usedWordsInJob.add(word);
        usedWordCountInJob.set(word, (usedWordCountInJob.get(word) ?? 0) + 1);
      }
      const definitionKey = slot.manualNumberedClue == null ? normalizeDefinitionKey(slot.definition) : "";
      if (definitionKey) {
        usedDefinitionKeys.add(definitionKey);
      }
    }
    solvedWordsByTemplate.set(template.key, wordsInTemplate);
    usedWordsByTemplate.set(template.key, slotsByWord);
  }

  return {
    solvedWordsByTemplate,
    usedWordsByTemplate,
    usedWordsInJob,
    usedWordCountInJob,
    usedDefinitionKeys,
  };
}

export function applyRegeneratedTemplate(
  review: FillReviewPayload,
  templatesState: ReviewTemplateStatusRow[],
  nextTemplate: ReviewTemplate,
): { review: FillReviewPayload; templatesState: ReviewTemplateStatusRow[] } {
  const otherTemplates = review.templates.filter((template) => template.key !== nextTemplate.key);
  return {
    review: buildFillReviewPayload(review.issue, review.options, [...otherTemplates, nextTemplate]),
    templatesState: templatesState.map((row) =>
      row.key === nextTemplate.key ? { ...row, status: "done", error: null } : row,
    ),
  };
}
