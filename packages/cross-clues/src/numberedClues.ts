export const NUMBERED_CLUE_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

export function isNumberedClueNumber(value: unknown): value is number {
  return NUMBERED_CLUE_NUMBERS.some((number) => number === value);
}

export type NumberedClueWord = {
  number: number;
  wordId: string;
  word: string;
};

export type NumberedClueSetup = {
  enabled: boolean;
  words: NumberedClueWord[];
};

export function normalizeNumberedClueSetup(value: unknown): NumberedClueSetup | undefined {
  if (!value || typeof value !== "object" || !("enabled" in value) || typeof value.enabled !== "boolean") {
    return undefined;
  }
  const words = new Map<number, NumberedClueWord>();
  if ("words" in value && Array.isArray(value.words)) {
    for (const item of value.words) {
      if (!item || typeof item !== "object") continue;
      const number = NUMBERED_CLUE_NUMBERS.find((candidate) => candidate === item.number);
      const wordId = typeof item.wordId === "string" ? item.wordId.trim() : "";
      const word = typeof item.word === "string" ? item.word.trim().toUpperCase() : "";
      if (number === undefined || !/^[1-9]\d{0,18}$/.test(wordId) ||
          BigInt(wordId) > 9223372036854775807n || !/^\p{L}+$/u.test(word)) continue;
      words.set(number, { number, wordId, word });
    }
  }
  return { enabled: value.enabled, words: [...words.values()].sort((a, b) => a.number - b.number) };
}

export function getMissingNumberedClueNumbers(setup: NumberedClueSetup): number[] {
  const selected = new Set(setup.words.map(({ number }) => number));
  return NUMBERED_CLUE_NUMBERS.filter((number) => !selected.has(number));
}

export function hasDuplicateNumberedClueWords(setup: NumberedClueSetup): boolean {
  const ids = new Set(setup.words.map(({ wordId }) => wordId));
  const words = new Set(setup.words.map(({ word }) => word));
  return ids.size !== setup.words.length || words.size !== setup.words.length;
}
