import {
  buildDefinitionClueGroups,
  type DefinitionLengthLimits,
  normalizeDefinitionLengthLimits,
} from "./fillFinalizeService";
import { normalizeDefinitionKey, type ReviewSlot, type ReviewTemplate } from "./fillJobReviewService";

type Candidate = { opredId: string; text: string };

type ClueBudget = { total: number; maxTotal: number; maxPerSlot: number };

type Assignment = {
  slot: ReviewSlot;
  editable: boolean;
  budget?: ClueBudget;
};

type Move = {
  assignment: Assignment;
  candidate: Candidate;
  previous: Move | null;
};

const MAX_BUDGET_SEARCH_STATES = 10_000;

function fitsClueBudgets(moves: Move): boolean {
  const totals = new Map<ClueBudget, number>();
  for (let move: Move | null = moves; move; move = move.previous) {
    const { budget, slot } = move.assignment;
    if (!budget) continue;
    const total = totals.get(budget) ?? budget.total;
    totals.set(budget, total - slot.definition.length + move.candidate.text.length);
  }
  return [...totals].every(([budget, total]) => total <= budget.maxTotal);
}

function includesAssignment(moves: Move, assignment: Assignment): boolean {
  for (let move: Move | null = moves; move; move = move.previous) {
    if (move.assignment === assignment) return true;
  }
  return false;
}

function findMoves(
  duplicate: Set<Assignment>,
  ownersByText: Map<string, Set<Assignment>>,
  candidatesByWordId: ReadonlyMap<string, readonly Candidate[]>,
): Move | null {
  // Try to move one of the colliding slots first. Every further step frees
  // its definition by moving the slot that owns the next candidate.
  const roots = [...duplicate].reverse().filter((assignment) => assignment.editable);
  let rejectedForBudget = false;
  // An alternative path can reach the same owner with a different shared-cell total.
  // Keep the linear search for ordinary conflicts and revisit paths only after a budget rejection.
  for (const revisitOwners of [false, true]) {
    const visited = revisitOwners ? null : new Set(roots);
    const queue = roots.map((assignment): { assignment: Assignment; previous: Move | null } => ({
      assignment, previous: null,
    }));
    for (let index = 0; index < queue.length; index++) {
      const { assignment, previous } = queue[index];
      for (const candidate of candidatesByWordId.get(assignment.slot.wordId ?? "") ?? []) {
        const key = normalizeDefinitionKey(candidate.text);
        const owners = ownersByText.get(key);
        if (!key || (owners?.size ?? 0) > 1) continue;
        if (assignment.budget && candidate.text.length > assignment.budget.maxPerSlot) continue;
        const move = { assignment, candidate, previous };
        if (!owners?.size) {
          if (fitsClueBudgets(move)) return move;
          rejectedForBudget = true;
          continue;
        }
        const [owner] = owners;
        if (!owner.editable || (visited?.has(owner) ?? includesAssignment(move, owner))) continue;
        if (revisitOwners && queue.length >= MAX_BUDGET_SEARCH_STATES) continue;
        visited?.add(owner);
        queue.push({ assignment: owner, previous: move });
      }
    }
    if (!rejectedForBudget) break;
  }
  return null;
}

export async function resolveDefinitionConflicts(
  templates: readonly ReviewTemplate[],
  loadCandidates: (wordIds: readonly string[]) => Promise<ReadonlyMap<string, readonly Candidate[]>>,
  limitsInput?: DefinitionLengthLimits | null,
  canEdit: (template: ReviewTemplate, slot: ReviewSlot) => boolean = () => true,
  repairLengths = false,
): Promise<number> {
  const limits = normalizeDefinitionLengthLimits(limitsInput);
  const ownersByText = new Map<string, Set<Assignment>>();
  const editableWordIds = new Set<string>();
  const needsShorter = ({ slot, budget }: Assignment) => Boolean(budget && (
    slot.definition.length > budget.maxPerSlot || budget.total > budget.maxTotal
  ));
  const oversized: Assignment[] = [];
  for (const template of templates) {
    const slotsById = new Map(template.slots.map((slot) => [slot.slotId, slot]));
    const words = new Set<string>();
    const repeatedWords = new Set<string>();
    for (const slot of template.slots) {
      if (words.has(slot.word)) repeatedWords.add(slot.word);
      words.add(slot.word);
    }
    const budgetBySlotId = new Map<number, ClueBudget>();
    for (const group of buildDefinitionClueGroups(template)) {
      const shared = group.slotIds.length > 1;
      const maxTotal = limits.maxPerCell * (shared ? 1 : group.areaCellCount ?? 1);
      const budget = {
        total: group.slotIds.reduce((sum, id) => {
          const slot = slotsById.get(id);
          return sum + (slot && slot.manualNumberedClue == null ? slot.definition.length : 0);
        }, 0),
        maxTotal,
        maxPerSlot: shared ? limits.maxPerHalfCell : maxTotal,
      };
      for (const id of group.slotIds) budgetBySlotId.set(id, budget);
    }
    for (const slot of template.slots) {
      const key = normalizeDefinitionKey(slot.definition);
      if (!key || (slot.numberedClue ?? slot.manualNumberedClue) != null) continue;
      const editable = Boolean(slot.wordId) && !repeatedWords.has(slot.word) &&
        !slot.selectedImageId?.startsWith("definition:") && canEdit(template, slot);
      if (editable && slot.wordId) editableWordIds.add(slot.wordId);
      const owners = ownersByText.get(key) ?? new Set<Assignment>();
      const assignment = { slot, editable, budget: budgetBySlotId.get(slot.slotId) };
      owners.add(assignment);
      if (repairLengths && editable && needsShorter(assignment)) oversized.push(assignment);
      ownersByText.set(key, owners);
    }
  }
  const duplicates = [...ownersByText.values()].filter(
    (owners) => owners.size > 1 && [...owners].some((owner) => owner.editable),
  );
  if (!duplicates.length && !oversized.length) return 0;
  const candidatesByWordId = await loadCandidates([...editableWordIds]);
  const commit = (moves: Move) => {
    for (let move: Move | null = moves; move; move = move.previous) {
      const { assignment, candidate } = move;
      const { slot, budget } = assignment;
      ownersByText.get(normalizeDefinitionKey(slot.definition))?.delete(assignment);
      const key = normalizeDefinitionKey(candidate.text);
      ownersByText.set(key, new Set([assignment]));
      if (budget) budget.total += candidate.text.length - slot.definition.length;
      slot.definition = candidate.text;
      slot.opredId = candidate.opredId;
      const option = { text: candidate.text, opredId: candidate.opredId };
      const optionIndex = slot.definitionOptions.findIndex((option) => normalizeDefinitionKey(option.text) === key);
      if (optionIndex < 0) slot.definitionOptions.push(option);
      else slot.definitionOptions[optionIndex] = option;
    }
  };
  let resolved = 0;
  let progress: boolean;
  do {
    progress = false;
    for (const duplicate of duplicates) {
      while (duplicate.size > 1) {
        const moves = findMoves(duplicate, ownersByText, candidatesByWordId);
        if (!moves) break;
        commit(moves);
        resolved++;
        progress = true;
      }
    }
    for (const assignment of oversized) {
      if (!needsShorter(assignment)) continue;
      const moves = findMoves(new Set([assignment]), ownersByText, candidatesByWordId);
      if (!moves) continue;
      commit(moves);
      resolved++;
      progress = true;
    }
  } while (progress);
  return resolved;
}
