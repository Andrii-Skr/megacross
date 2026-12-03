import { TEMPLATE_ANSWER_LENGTHS } from "./lengths";

const EMPIRICAL_SHARE: Readonly<Record<number, number>> = {
  2: 0.001,
  // 621 valid `2XY` scanword templates from megacross/temp.  Non-scanword
  // legacy markers and malformed FSH files are intentionally excluded.
  3: 0.16271,
  4: 0.25192,
  5: 0.25588,
  6: 0.14609,
  7: 0.09042,
  8: 0.04209,
  9: 0.01684,
  10: 0.0153,
  11: 0.004,
};

// Keep the existing forecast. Longer answers participate in supply checks and
// can appear in valid grids, but have no target share.
const FORECAST_LENGTHS = TEMPLATE_ANSWER_LENGTHS.filter((length) => length <= 11);

export const DEFAULT_DICTIONARY_COUNTS: Readonly<Record<number, number>> = {
  2: 96,
  3: 721,
  4: 1979,
  5: 3393,
  6: 3817,
  7: 3497,
  8: 2758,
  9: 2041,
  10: 0,
  11: 996,
};

export function calculateLengthWeights(dictionaryCounts: Readonly<Record<number, number>>): Record<number, number> {
  const maxDictionaryCount = Math.max(1, ...FORECAST_LENGTHS.map((length) => dictionaryCounts[length] ?? 0));
  const raw: Record<number, number> = {};
  let total = 0;
  for (const length of FORECAST_LENGTHS) {
    const count = Math.max(0, dictionaryCounts[length] ?? 0);
    // Dictionary supply dominates; corpus preferences stay soft so scarce
    // short answers cannot outweigh plentiful five-to-eight-letter words.
    const weight = Math.sqrt(Math.max(EMPIRICAL_SHARE[length] ?? 0, length === 2 ? 0.001 : 0.01)) * (count / maxDictionaryCount) ** 1.5;
    raw[length] = weight;
    total += weight;
  }
  if (!(total > 0)) return Object.fromEntries(FORECAST_LENGTHS.map((length) => [length, 0]));
  return Object.fromEntries(Object.entries(raw).map(([length, weight]) => [Number(length), weight / total]));
}

export function countDictionaryByLength(dictionary: ReadonlyMap<number, readonly string[]>): Record<number, number> {
  return Object.fromEntries(TEMPLATE_ANSWER_LENGTHS.map((length) => [length, dictionary.get(length)?.length ?? 0]));
}

/** The same supply constraints guide mask repair and gate candidate acceptance. */
export function templateSupplyDeficit(distribution: Readonly<Record<string, number>>, slotCount: number, counts?: Readonly<Record<number, number>>, weights?: Readonly<Record<number, number>>): number {
  if (!counts) return 0;
  const scarceShort = weights && (counts[3] ?? 0) < Math.max(...FORECAST_LENGTHS.map((length) => counts[length] ?? 0)) / 2;
  const shortLimit = scarceShort ? Math.ceil(slotCount * Math.max(0.06, (weights[3] ?? 0) * 2 + 0.03)) + 1 : Infinity;
  return Object.entries(distribution).reduce((sum, [length, count]) =>
    sum + Math.max(0, count - Math.min(counts[Number(length)] ?? 0, Number(length) === 3 ? shortLimit : Infinity)), 0);
}
