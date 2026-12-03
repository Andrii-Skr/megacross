import { createHash } from "node:crypto";
import { getPhotoAreaSize, isPhotoImageRatioAllowed } from "@megacross/cross-clues";
import { solveCspNativeAsync } from "../utils/nativeDlx";
import {
  buildDefinitionClueGroups,
  buildSolvedGridFromSlots,
  convertReviewSlotToSlot,
  type DefinitionLengthLimits,
  type FinalSlotState,
  imageMatchesFinalSlot,
  normalizeDefinitionLengthLimits,
  validateTemplateDefinitions,
} from "./fillFinalizeService";
import {
  normalizeDefinitionKey,
  type ReviewSlot,
  type ReviewTemplate,
  type ReviewWordSelection,
} from "./fillJobReviewService";
import type { ReviewWordImageOption } from "./fillWordImageService";

type SelectDefinitionRequest = {
  usedDefinitions: Set<string>;
  imageableWords: ReadonlySet<string>;
  allowDefinition: (word: string, definition: string) => boolean;
};

type Options = {
  dict: Map<number, string[]>;
  imageableDict: Map<number, string[]>;
  priorityByWord: Map<string, number>;
  blockedWords: ReadonlySet<string>;
  protectedTemplates: ReadonlySet<string>;
  shuffle: boolean;
  lcv: boolean;
  maxNodes?: number;
  maxMs?: number;
  definitionLimits?: DefinitionLengthLimits;
  minimumDefinitionLength?: ReadonlyMap<string, number>;
  doNotIntroduceWords?: ReadonlySet<string>;
  selectDefinitions: (
    template: ReviewTemplate, words: string[], request: SelectDefinitionRequest,
  ) => Promise<Map<string, ReviewWordSelection>>;
  loadImages: (wordIds: bigint[]) => Promise<Map<string, ReviewWordImageOption[]>>;
};

type Move = { slotId: number; originalWord: string; word: string };
type Proposal = { template: ReviewTemplate; moves: Move[]; regionSize: number };

const REPAIR_TIME_BUDGET_MS = 10_000;
const REGION_TIME_BUDGET_MS = 200;
const REGION_NODE_BUDGET = 2_500;
const PRIORITY_FIRST_LCV_SLACK = 1_000_000;

function changeCount(counts: Map<string, number>, key: string, delta: number) {
  if (!key) return;
  const next = (counts.get(key) ?? 0) + delta;
  if (next > 0) counts.set(key, next);
  else counts.delete(key);
}

function canChange(slot: ReviewSlot): boolean {
  return (slot.numberedClue ?? slot.manualNumberedClue) == null && !slot.selectedImageId && Boolean(slot.definition);
}

function oversizedSlots(template: ReviewTemplate, limits: DefinitionLengthLimits): Set<number> {
  const byId = new Map(template.slots.map(slot => [slot.slotId, slot]));
  const oversized = new Set<number>();
  for (const group of buildDefinitionClueGroups(template)) {
    const shared = group.slotIds.length > 1;
    const max = shared ? limits.maxPerHalfCell : limits.maxPerCell * (group.areaCellCount ?? 1);
    const sum = group.slotIds.reduce((length, id) => length + (byId.get(id)?.definition.length ?? 0), 0);
    for (const id of group.slotIds) {
      if ((shared && sum > limits.maxPerCell) || (byId.get(id)?.definition.length ?? 0) > max) oversized.add(id);
    }
  }
  return oversized;
}

function* growRegion(
  template: ReviewTemplate, target: ReviewSlot, counts: Map<string, number>, includeSharedClues: boolean,
): Generator<ReviewSlot[]> {
  const byId = new Map(template.slots.filter(canChange).map(slot => [slot.slotId, slot]));
  const sharedSlots = new Map<number, number[]>();
  if (includeSharedClues) for (const group of buildDefinitionClueGroups(template)) {
    if (group.slotIds.length > 1) for (const id of group.slotIds) sharedSlots.set(id, group.slotIds);
  }
  const tried = new Set<string>();
  for (const prioritizeLooseBoundary of [false, true]) {
    const region = new Set<number>([target.slotId]);
    const frontier = new Map<number, ReviewSlot>();
    const enqueueNeighbors = (slot: ReviewSlot) => {
      for (const id of [...(sharedSlots.get(slot.slotId) ?? []), ...slot.intersections.map(crossing => crossing.slotId)]) {
        const neighbor = byId.get(id);
        if (neighbor && !region.has(neighbor.slotId)) frontier.set(neighbor.slotId, neighbor);
      }
    };
    enqueueNeighbors(target);
    for (const size of [1, 4, 8, 12, 18, 24, 32]) {
      while (region.size < size && frontier.size) {
        let next: ReviewSlot | undefined;
        let best = Number.NEGATIVE_INFINITY;
        for (const slot of frontier.values()) {
          if (!prioritizeLooseBoundary) {
            next = slot;
            break;
          }
          const internal = slot.intersections.filter(crossing => region.has(crossing.slotId)).length;
          const external = slot.intersections.length - internal;
          const score = 4 * internal - 3 * external + Math.min(slot.len, 7) + ((counts.get(slot.word) ?? 0) > 1 ? 8 : 0);
          if (score > best) {
            best = score;
            next = slot;
          }
        }
        if (!next) break;
        frontier.delete(next.slotId);
        region.add(next.slotId);
        enqueueNeighbors(next);
      }
      const key = [...region].sort((a, b) => a - b).join(",");
      if (!tried.has(key)) {
        tried.add(key);
        yield [...region].map(slotId => byId.get(slotId)!);
      }
      if (!frontier.size) break;
    }
  }
}

function prepareRegion(
  template: ReviewTemplate, target: ReviewSlot, region: readonly ReviewSlot[], counts: Map<string, number>,
  options: Options, limits: DefinitionLengthLimits, imageable: Map<number, Set<string>>,
) {
  const regionIds = new Set(region.map(slot => slot.slotId));
  const regionCounts = new Map<string, number>();
  const rows = template.grid.data.map(line => Array.from(line, char => /^\p{L}$/u.test(char) ? char.toUpperCase() : char));
  for (const slot of template.slots) {
    if (regionIds.has(slot.slotId)) {
      changeCount(regionCounts, slot.word, 1);
    } else {
      slot.cells.forEach(([row, col], index) => {
        rows[row][col] = slot.word[index];
      });
    }
  }
  const caps = new Map<number, number>();
  if (options.minimumDefinitionLength) {
    const byId = new Map(template.slots.map(slot => [slot.slotId, slot]));
    for (const group of buildDefinitionClueGroups(template)) {
      const shared = group.slotIds.length > 1;
      const fixed = group.slotIds.filter(id => !regionIds.has(id))
        .reduce((total, id) => total + (byId.get(id)?.definition.length ?? 0), 0);
      const cap = shared ? Math.min(limits.maxPerHalfCell, limits.maxPerCell - fixed)
        : limits.maxPerCell * (group.areaCellCount ?? 1);
      for (const id of group.slotIds) caps.set(id, cap);
    }
  }
  const allowedWordsBySlot = new Map<number, Set<string>>();
  const dictionary = new Map<number, Set<string>>();
  for (const slot of region) {
    const letters = slot.cells.map(([row, col]) => {
      const value = rows[row][col];
      return /^\p{L}$/u.test(value) ? value : null;
    });
    const allowed = new Set((options.dict.get(slot.len) ?? []).filter(word =>
      (counts.get(word) ?? 0) <= (regionCounts.get(word) ?? 0) &&
      (word === slot.word || !options.doNotIntroduceWords?.has(word)) &&
      (!options.minimumDefinitionLength || (
        (slot.slotId !== target.slotId || word !== target.word) &&
        (word === slot.word || (options.minimumDefinitionLength.get(word) ?? Number.POSITIVE_INFINITY) <=
          (caps.get(slot.slotId) ?? Number.POSITIVE_INFINITY))
      )) &&
      !options.blockedWords.has(word) && (!slot.isPhotoDefinition || imageable.get(slot.len)?.has(word)) &&
      word.length === slot.len && letters.every((letter, index) => letter === null || letter === word[index]),
    ));
    if (!allowed.size) return null;
    allowedWordsBySlot.set(slot.slotId, allowed);
    const words = dictionary.get(slot.len) ?? new Set<string>();
    for (const word of allowed) words.add(word);
    dictionary.set(slot.len, words);
  }
  return { rows: rows.map(row => row.join("")), allowedWordsBySlot, dict: new Map([...dictionary].map(([length, words]) => [length, [...words]])) };
}

async function collectProposals(
  templates: ReviewTemplate[], counts: Map<string, number>, options: Options, limits: DefinitionLengthLimits, deadline: number,
) {
  const imageable = new Map([...options.imageableDict].map(([length, words]) => [length, new Set(words)]));
  const proposals: Proposal[] = [];
  const affectedTemplates = templates
    .filter(template => !template.keyword && template.langId !== null && !options.protectedTemplates.has(template.key))
    .map(template => {
      const oversized = options.minimumDefinitionLength ? oversizedSlots(template, limits) : null;
      const targets = template.slots.filter(slot => canChange(slot) && (
        oversized ? oversized.has(slot.slotId) : (counts.get(slot.word) ?? 0) > 1
      ));
      return { template, targets };
    })
    .sort((a, b) => b.targets.length - a.targets.length);
  for (const { template, targets } of affectedTemplates) {
    for (const target of targets) {
      for (const region of growRegion(template, target, counts, Boolean(options.minimumDefinitionLength))) {
        if (performance.now() >= deadline) return proposals;
        const input = prepareRegion(template, target, region, counts, options, limits, imageable);
        if (!input) continue;
        const remainingMs = Math.floor(deadline - performance.now());
        if (remainingMs <= 0) return proposals;
        const seed = createHash("sha256").update(`region|${template.name}|${region.map(slot => slot.slotId).join(",")}`)
          .digest().readUInt32LE(0);
        const existingWords = new Set(region.map(slot => slot.word));
        const wordPriority = new Map<string, number>();
        for (const words of input.dict.values()) for (const word of words) {
          wordPriority.set(word, 2 * (options.priorityByWord.get(word) ?? 0) + Number(!existingWords.has(word)));
        }
        const solved = await solveCspNativeAsync(input.rows, region.map(convertReviewSlotToSlot), input.dict, {
          allowedWordsBySlot: input.allowedWordsBySlot, seed,
          shuffle: options.shuffle, lcv: options.lcv, firstSolution: false, uniqueWords: true, strongPropagation: true,
          wordPriority, lcvPrioritySlack: PRIORITY_FIRST_LCV_SLACK,
          maxNodes: Math.min(options.maxNodes ?? REGION_NODE_BUDGET, REGION_NODE_BUDGET),
          maxMs: Math.min(options.maxMs ?? REGION_TIME_BUDGET_MS, REGION_TIME_BUDGET_MS, remainingMs), restarts: 1,
        }, { recordFailure: false });
        if (!solved) continue;
        const moves = region.map(slot => ({
          slotId: slot.slotId, originalWord: slot.word,
          word: slot.cells.map(([row, col]) => solved[row][col]).join(""),
        })).filter(({ word, originalWord }) => word !== originalWord);
        if (moves.some(move => move.slotId === target.slotId)) proposals.push({ template, moves, regionSize: region.length });
        break;
      }
    }
  }
  return proposals;
}

function statesFor(template: ReviewTemplate): Map<number, FinalSlotState> {
  return new Map(template.slots.map(slot => [slot.slotId, {
    slotId: slot.slotId, len: slot.len, word: slot.word, definition: slot.manualNumberedClue == null ? slot.definition : "",
    wordId: slot.wordId === null ? null : BigInt(slot.wordId),
    opredId: slot.opredId === null ? null : BigInt(slot.opredId), imageId: slot.selectedImageId,
  }]));
}

async function applyProposal(
  template: ReviewTemplate, moves: Move[], definitionCounts: Map<string, number>,
  limits: DefinitionLengthLimits, options: Options,
) {
  const slotsById = new Map(template.slots.map(slot => [slot.slotId, slot]));
  const bySlotId = new Map(moves.map(move => [move.slotId, move]));
  const states = statesFor(template);
  const beforeErrors = new Set(validateTemplateDefinitions(template, states, limits));
  for (const move of moves) {
    const slot = slotsById.get(move.slotId)!;
    const clashesWithGivenLetter = slot.cells.some(([row, col], index) => {
      const given = template.grid.data[row]?.[col];
      return given && /^\p{L}$/u.test(given) && given.toUpperCase() !== move.word[index];
    });
    if (clashesWithGivenLetter) return null;
    states.get(move.slotId)!.word = move.word;
  }
  let solved: string[];
  try {
    solved = buildSolvedGridFromSlots(template, states);
  } catch {
    return null;
  }
  const caps = new Map<string, number>();
  const clueGroups = buildDefinitionClueGroups(template);
  for (const group of clueGroups) {
    const shared = group.slotIds.length > 1;
    const remaining = limits.maxPerCell - group.slotIds.filter(id => !bySlotId.has(id))
      .reduce((sum, id) => sum + (slotsById.get(id)?.definition.length ?? 0), 0);
    for (const id of group.slotIds) {
      const move = bySlotId.get(id);
      if (move) caps.set(move.word, shared ? Math.min(limits.maxPerHalfCell, remaining) : limits.maxPerCell * (group.areaCellCount ?? 1));
    }
  }
  const prospectiveDefinitions = new Map(definitionCounts);
  for (const { slotId } of moves) changeCount(prospectiveDefinitions, normalizeDefinitionKey(slotsById.get(slotId)!.definition), -1);
  const selections = await options.selectDefinitions(template, moves.map(move => move.word), {
    usedDefinitions: new Set(prospectiveDefinitions.keys()),
    imageableWords: new Set(moves.filter(move => slotsById.get(move.slotId)?.isPhotoDefinition).map(move => move.word)),
    allowDefinition: (word, definition) => definition.length <= (caps.get(word) ?? Number.POSITIVE_INFINITY),
  });
  for (const { slotId, word } of moves) {
    const selection = selections.get(word);
    if (!selection?.definition || selection.opredId === null) return null;
    const definitionKey = normalizeDefinitionKey(selection.definition);
    if (!definitionKey || prospectiveDefinitions.has(definitionKey)) return null;
    changeCount(prospectiveDefinitions, definitionKey, 1);
    Object.assign(states.get(slotId)!, { definition: selection.definition, wordId: selection.wordId, opredId: selection.opredId });
  }
  const afterErrors = validateTemplateDefinitions(template, states, limits);
  if (afterErrors.some(error => !beforeErrors.has(error))) return null;
  for (const group of clueGroups) {
    if (group.slotIds.length < 2 || !group.slotIds.some(id => bySlotId.has(id))) continue;
    const total = group.slotIds.reduce((sum, id) => sum + (states.get(id)?.definition.length ?? 0), 0);
    if (total > limits.maxPerCell) return null;
  }
  const removedLengthErrors = beforeErrors.size - afterErrors.length;
  if (options.minimumDefinitionLength && removedLengthErrors < 1) return null;
  const images = await options.loadImages([...selections.values()].map(selection => selection.wordId));
  for (const { slotId } of moves) {
    const slot = slotsById.get(slotId)!;
    const photoSize = slot.isPhotoDefinition ? getPhotoAreaSize(slot.photoAreaBounds) : null;
    if (!photoSize) continue;
    const state = states.get(slotId)!;
    const hasCompatibleImage = images.get(String(state.wordId))?.some(image =>
      imageMatchesFinalSlot(image, state) && isPhotoImageRatioAllowed(image, photoSize),
    );
    if (!hasCompatibleImage) return null;
  }
  const slots = template.slots.map(slot => {
    const move = bySlotId.get(slot.slotId);
    if (!move) return slot;
    const selection = selections.get(move.word)!;
    const wordId = String(selection.wordId);
    return {
      ...slot, word: move.word, wordId, definition: selection.definition, opredId: selection.opredId?.toString() ?? null,
      definitionOptions: selection.definitions.map(({ opredId, text }) => ({ opredId: opredId?.toString() ?? null, text })),
      availableImages: images.get(wordId) ?? [],
      intersections: slot.intersections.map(crossing => ({ ...crossing, letter: solved[crossing.row][crossing.col] })),
    };
  });
  return { slots, removedLengthErrors };
}

/** Refill anchored regions on a copy, leaving the completed issue intact on failure. */
export async function repairReviewAnswerConflicts(templates: ReviewTemplate[], options: Options) {
  const deadline = performance.now() + REPAIR_TIME_BUDGET_MS;
  const counts = new Map<string, number>();
  for (const template of templates) for (const slot of template.slots) changeCount(counts, slot.word, 1);
  const unchanged = { templates, removedRepeats: 0, removedLengthErrors: 0, changedSlotCount: 0, changedTemplateKeys: new Set<string>() };
  if (!options.minimumDefinitionLength && ![...counts.values()].some(count => count > 1)) return unchanged;
  const limits = normalizeDefinitionLengthLimits(options.definitionLimits);
  // Leave room to validate and apply proposals even when the search uses most of the allowance.
  const proposals = await collectProposals(templates, counts, options, limits, deadline - 1_000);
  if (!proposals.length) return unchanged;

  const gain = (moves: readonly Move[]) => moves.filter(move => (counts.get(move.originalWord) ?? 0) > 1).length;
  const score = (moves: readonly Move[]) => moves.reduce((sum, move) =>
    sum + (options.priorityByWord.get(move.word) ?? 0) - (options.priorityByWord.get(move.originalWord) ?? 0), 0);
  proposals.sort((a, b) => gain(b.moves) - gain(a.moves) || a.moves.length - b.moves.length ||
    a.regionSize - b.regionSize || score(a.moves) - score(b.moves));
  const definitionCounts = new Map<string, number>();
  for (const template of templates) for (const slot of template.slots) {
    if (slot.manualNumberedClue == null) changeCount(definitionCounts, normalizeDefinitionKey(slot.definition), 1);
  }
  const repaired = new Map(templates.map(template => [template.key, template]));
  let removedRepeats = 0;
  let removedLengthErrors = 0;
  let changedSlotCount = 0;
  const changedTemplateKeys = new Set<string>();
  for (const { template: source, moves } of proposals) {
    if (performance.now() >= deadline) break;
    const template = repaired.get(source.key)!;
    const slotsById = new Map(template.slots.map(slot => [slot.slotId, slot]));
    const increase = gain(moves);
    if ((!increase && !options.minimumDefinitionLength) || moves.some(move => slotsById.get(move.slotId)?.word !== move.originalWord)) continue;
    if (new Set(moves.map(move => move.word)).size !== moves.length) continue;
    const originalWords = new Set(moves.map(move => move.originalWord));
    if (moves.some(move => (counts.get(move.word) ?? 0) > Number(originalWords.has(move.word)))) continue;
    const applied = await applyProposal(template, moves, definitionCounts, limits, options);
    if (!applied) continue;
    const { slots } = applied;
    const nextSlots = new Map(slots.map(slot => [slot.slotId, slot]));
    for (const move of moves) {
      changeCount(definitionCounts, normalizeDefinitionKey(slotsById.get(move.slotId)!.definition), -1);
      changeCount(counts, move.originalWord, -1);
    }
    for (const move of moves) {
      changeCount(definitionCounts, normalizeDefinitionKey(nextSlots.get(move.slotId)!.definition), 1);
      changeCount(counts, move.word, 1);
    }
    removedRepeats += increase;
    removedLengthErrors += applied.removedLengthErrors;
    changedSlotCount += moves.length;
    changedTemplateKeys.add(template.key);
    repaired.set(template.key, { ...template, slots });
  }
  return { templates: [...repaired.values()], removedRepeats, removedLengthErrors, changedSlotCount, changedTemplateKeys };
}
