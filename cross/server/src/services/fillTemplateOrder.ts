import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { buildPhotoAreaBoundsBySlotId } from "@megacross/cross-clues";
import { fillSolverSearchProfile } from "../utils/fillSolverProfile";
import { solveCspNativeAsync } from "../utils/nativeDlx";
import { buildSolveRows } from "./fillJobTemplateSetupService";
import type { TemplateEntry } from "./fillJobTemplateService";

const ORDER_PROBE_MAX_NODES = 1024;
const ORDER_PROBE_PRIORITY_SLACK = 1_000_000;

type OrderEntry = Pick<TemplateEntry, "grid" | "slots" | "lenCounts">;
type Dictionary = Map<number, string[]>;

type OrderOptions<T> = {
  seedKey: (entry: T) => string;
  isProtected: (entry: T) => boolean;
  wordPriority?: Map<string, number>;
  imageableDict?: Dictionary;
  maxNodes?: number;
  maxMs?: number;
};

type WordPool = {
  count: number;
  letters: Map<string, number>[];
  key: string;
};

function incrementLengthCount(counts: Map<number, number>, length: number, amount = 1) {
  counts.set(length, (counts.get(length) ?? 0) + amount);
}

function buildWordPool(words: readonly string[], fixed: string[], key: string): WordPool {
  const letters = fixed.map(() => new Map<string, number>());
  let count = 0;
  for (const word of words) {
    const chars = [...word];
    if (chars.length !== fixed.length || !fixed.every((value, pos) => !value || chars[pos] === value)) continue;
    count++;
    for (const [index, char] of chars.entries()) {
      const histogram = letters[index];
      histogram.set(char, (histogram.get(char) ?? 0) + 1);
    }
  }
  return { count, letters, key };
}

function crossingLogProbability(left: WordPool, leftPosition: number, right: WordPool, rightPosition: number) {
  if (!left.count || !right.count) return Number.NEGATIVE_INFINITY;
  let matches = 0;
  for (const [letter, frequency] of left.letters[leftPosition]) {
    matches += frequency * (right.letters[rightPosition].get(letter) ?? 0);
  }
  return Math.log(matches / (left.count * right.count));
}

function sampleDepletedDictionary(dictionary: Dictionary, demand: Map<number, number>): Dictionary {
  return new Map([...dictionary].map(([length, words]) => {
    // Simulate a partially filled issue without modifying the real dictionary.
    const remove = Math.min(Math.floor(words.length * 0.875), Math.floor((demand.get(length) ?? 0) * 0.7));
    if (remove === 0) return [length, words];
    const hashes = words.map((word, index) => ({
      index,
      hash: createHash("sha256").update(`fill-order-sample-v1|${word}`).digest("hex"),
    }));
    hashes.sort((a, b) => a.hash > b.hash ? 1 : a.hash < b.hash ? -1 : a.index - b.index);
    const blocked = new Set(hashes.slice(0, remove).map(({ index }) => index));
    return [length, words.filter((_, index) => !blocked.has(index))];
  }));
}

function scoreTemplates<T extends OrderEntry>(
  templates: { entry: T; photos: ReadonlySet<number>; index: number }[],
  dictionary: Dictionary,
  imageable: Dictionary | undefined,
  demand: Map<number, number>,
  photoDemand: Map<number, number>,
) {
  const wordsByLength = new Map([...dictionary].map(([length, words]) => [length, [...new Set(words)]]));
  const photoWordsByLength = new Map<number, string[]>();
  for (const [length, words] of imageable ?? []) {
    const available = new Set(wordsByLength.get(length));
    photoWordsByLength.set(length, [...new Set(words)].filter(word => available.has(word)));
  }
  const pools = new Map<string, WordPool>();
  const crossingScores = new Map<string, number>();

  return templates.map(({ entry, photos, index }) => {
    const domains = entry.slots.map(slot => {
      const fixed = slot.cells.map(([row, col]) => {
        const char = entry.grid.data[row]?.[col] ?? "";
        return /^\p{L}$/u.test(char) ? char.toUpperCase() : "";
      });
      const photo = photos.has(slot.id);
      const key = JSON.stringify([photo, slot.len, fixed]);
      const cached = pools.get(key);
      if (cached) return cached;
      const words = (photo ? photoWordsByLength : wordsByLength).get(slot.len) ?? [];
      const pool = buildWordPool(words, fixed, key);
      pools.set(key, pool);
      return pool;
    });

    const neighbors = entry.slots.map(() => new Set<number>());
    const positionsByCell = new Map<string, [number, number][]>();
    const crossings: [number, number, number, number][] = [];
    for (const [i, slot] of entry.slots.entries()) {
      for (const [p, [row, col]] of slot.cells.entries()) {
        const key = `${row},${col}`;
        const previous = positionsByCell.get(key) ?? [];
        for (const [j, q] of previous) {
          if (i === j) continue;
          crossings.push([i, p, j, q]);
          neighbors[i].add(j);
          neighbors[j].add(i);
        }
        previous.push([i, p]);
        positionsByCell.set(key, previous);
      }
    }

    // Strip tree branches to estimate difficulty in the cyclic part of the grid.
    const degrees = neighbors.map(slots => slots.size);
    const core = new Set(entry.slots.keys());
    const leaves = degrees.flatMap((degree, i) => degree < 2 ? [i] : []);
    for (const i of leaves) {
      if (!core.delete(i)) continue;
      for (const j of neighbors[i]) {
        if (!core.has(j)) continue;
        degrees[j] -= 1;
        if (degrees[j] === 1) leaves.push(j);
      }
    }
    const scored = core.size ? core : new Set(entry.slots.keys());

    let margin = 0;
    let depletion = 0;
    for (const i of scored) {
      const { id, len } = entry.slots[i];
      margin += Math.log(domains[i].count);
      const total = demand.get(len) ?? 0;
      const pictured = photoDemand.get(len) ?? 0;
      const supply = Math.max(1, wordsByLength.get(len)?.length ?? 0);
      const photoSupply = Math.max(1, photoWordsByLength.get(len)?.length ?? 0);
      const pressure = photos.has(id) ? (total - pictured) / supply + pictured / photoSupply : total / supply;
      depletion += Math.log1p(pressure);
    }
    for (const [i, p, j, q] of crossings) {
      if (!scored.has(i) || !scored.has(j)) continue;
      const left = domains[i];
      const right = domains[j];
      const key = JSON.stringify([left.key, p, right.key, q]);
      let score = crossingScores.get(key);
      if (score === undefined) {
        score = crossingLogProbability(left, p, right, q);
        crossingScores.set(key, score);
      }
      margin += score;
    }

    return { entry, photos, index, margin: (margin - depletion) / Math.max(1, scored.size) };
  });
}

/** Preflight for sequential CSP fills that reserve words across templates. */
export async function orderTemplatesWithProbes<T extends OrderEntry>(
  entries: T[],
  dictionary: Dictionary,
  options: OrderOptions<T>,
): Promise<T[]> {
  const protectedEntries = new Set(entries.filter(entry => options.isProtected(entry)));
  const maxNodes = Math.min(options.maxNodes ?? ORDER_PROBE_MAX_NODES, ORDER_PROBE_MAX_NODES);
  if (entries.length - protectedEntries.size < 2 || maxNodes <= 0 || (options.maxMs ?? 1) <= 0) {
    return entries;
  }

  const demand = new Map<number, number>();
  const photoDemand = new Map<number, number>();
  const templates = entries.map((entry, index) => {
    const photos = new Set(options.imageableDict
      ? buildPhotoAreaBoundsBySlotId(entry.grid, entry.slots, entry.grid.data, new Map()).keys()
      : []);
    for (const [length, count] of entry.lenCounts) incrementLengthCount(demand, length, count);
    for (const slot of entry.slots) {
      if (photos.has(slot.id)) incrementLengthCount(photoDemand, slot.len);
    }
    return { entry, index, photos };
  });
  const eligible = templates.filter(({ entry }) => !protectedEntries.has(entry));
  const scored = scoreTemplates(eligible, dictionary, options.imageableDict, demand, photoDemand);
  scored.sort((a, b) => a.margin === b.margin ? a.index - b.index : a.margin < b.margin ? -1 : 1);

  const depleted = sampleDepletedDictionary(dictionary, demand);
  const photoWordsByLength = new Map<number, ReadonlySet<string>>();
  for (const [length, words] of options.imageableDict ?? []) {
    photoWordsByLength.set(length, new Set(words));
  }
  const diagnostics = { recordFailure: false };
  const assess = async ({ entry, photos }: (typeof scored)[number]) => {
    const allowedWordsBySlot = new Map<number, ReadonlySet<string>>();
    for (const slot of entry.slots) {
      if (photos.has(slot.id)) allowedWordsBySlot.set(slot.id, photoWordsByLength.get(slot.len) ?? new Set());
    }
    const rows = buildSolveRows(entry.grid.data, new Map());
    const probeOptions = {
      ...fillSolverSearchProfile("csp", true),
      allowedWordsBySlot,
      wordPriority: options.wordPriority,
      seed: createHash("sha256").update(`estimate|${options.seedKey(entry)}`).digest().readUInt32LE(0),
      shuffle: true,
      lcv: true,
      lcvPrioritySlack: ORDER_PROBE_PRIORITY_SLACK,
      splitComponents: true,
      uniqueWords: true,
      maxNodes,
      maxMs: options.maxMs,
      restarts: 1,
      parallelRestarts: 1,
    };
    const thin = await solveCspNativeAsync(rows, entry.slots, depleted, probeOptions, diagnostics);
    if (thin === undefined) return undefined;
    // Candidates solved on the depleted sample can wait. Keep the static order within each group.
    if (thin) return { entry, priority: 0 };
    const rich = await solveCspNativeAsync(rows, entry.slots, dictionary, probeOptions, diagnostics);
    return rich === undefined ? undefined : { entry, priority: rich ? 1 : 2 };
  };
  const ranked: { entry: T; priority: number }[] = [];
  // CPU contention would affect the ranks of wall-clock-limited probes.
  const lanes = options.maxMs === undefined ? Math.min(4, availableParallelism()) : 1;
  for (let offset = 0; offset < scored.length; offset += lanes) {
    const results = await Promise.all(scored.slice(offset, offset + lanes).map(assess));
    for (const result of results) {
      if (!result) return entries;
      ranked.push(result);
    }
  }
  ranked.sort((a, b) => b.priority - a.priority);

  let cursor = 0;
  return entries.map(entry => protectedEntries.has(entry) ? entry : ranked[cursor++].entry);
}
