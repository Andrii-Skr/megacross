import type { Grid, Slot } from "../types";

function capitalizeFirstLetter(value: string): string {
  return value.replace(/\p{L}/u, (letter) => letter.toLocaleUpperCase("ru"));
}

function formatClue(value: string): string {
  const clue = capitalizeFirstLetter(value.replace(/\s+/gu, " ").trim());
  return clue && !/[.!?…]$/u.test(clue) ? `${clue}.` : clue;
}

export function formatAnswerLine(answers: readonly string[]): string {
  return answers.map((answer) => `${answer}.`).join(" ");
}

export function isCrosswordTemplate(grid: Grid): boolean {
  return grid.templateTypeCode === "0" || grid.templateTypeCode === "<";
}

export function buildStartNumberByCell(slots: readonly Slot[]): Map<string, number> {
  const starts = new Map<string, { row: number; col: number }>();
  for (const slot of slots) {
    const key = `${slot.r},${slot.c}`;
    if (!starts.has(key)) starts.set(key, { row: slot.r, col: slot.c });
  }

  const ordered = [...starts.values()].sort((a, b) => a.row - b.row || a.col - b.col);
  return new Map(ordered.map((start, index) => [`${start.row},${start.col}`, index + 1]));
}

export function buildCrosswordTextFiles(
  grid: Grid,
  slots: readonly Slot[],
  solved: readonly string[],
  definitions: ReadonlyMap<string, string>,
): { words: string; clues: string } | null {
  if (!isCrosswordTemplate(grid)) return null;

  const numberByCell = buildStartNumberByCell(slots);
  const entries = slots.map((slot) => {
    const word = slot.cells.map(([row, col]) => solved[row]?.[col] ?? "").join("");
    return {
      number: numberByCell.get(`${slot.r},${slot.c}`) ?? 0,
      direction: slot.dir.dr === 0 ? "right" : "down",
      word: capitalizeFirstLetter(word.toLocaleLowerCase("ru")),
      clue: formatClue(definitions.get(word.toUpperCase()) ?? ""),
    };
  });

  const section = (direction: "right" | "down", heading: string) => {
    const ordered = entries.filter((entry) => entry.direction === direction).sort((a, b) => a.number - b.number);
    const answers = formatAnswerLine(ordered.map(({ number, word }) => `${number}. ${word}`));
    const clues = ordered.map(({ number, clue }) => (clue ? `${number}. ${clue}` : `${number}.`));
    return {
      words: answers ? `${heading}\n${answers}` : heading,
      clues: [heading, ...clues].join("\n"),
    };
  };

  const across = section("right", "По горизонтали:");
  const down = section("down", "По вертикали:");
  return { words: `${across.words}\n\n${down.words}\n`, clues: `${across.clues}\n\n${down.clues}\n` };
}
