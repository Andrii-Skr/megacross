import type { TemplateGenerationRequest } from "./types";

export type SearchOrientation = "requested" | "transposed";

export function supportsOrientationRace(request: TemplateGenerationRequest): boolean {
  if (request.generatorMode !== "optimal" || request.fixedGeometry || request.puzzleType === "crossword") return false;
  const short = Math.min(request.rows, request.cols);
  const long = Math.max(request.rows, request.cols);
  const area = short * long;
  return short !== long && (area >= 600 || (area >= 300 && long >= 2 * short));
}

export function transposeOrientationRequest(request: TemplateGenerationRequest): TemplateGenerationRequest {
  const { pictures } = request;
  return {
    ...request, rows: request.cols, cols: request.rows,
    pictures: pictures.mode === "manual"
      ? { mode: "manual", items: pictures.items.map(({ width, height }) => ({ width: height, height: width })) }
      : pictures,
  };
}

export async function raceOrientations<T>(
  signal: AbortSignal,
  run: (orientation: SearchOrientation, signal: AbortSignal) => Promise<T | undefined>,
): Promise<T | undefined> {
  if (signal.aborted) return undefined;
  const requested = new AbortController();
  const transposed = new AbortController();
  let winner: T | undefined;
  const requestedErrors: unknown[] = [];

  const start = async (orientation: SearchOrientation, lane: AbortController, other: AbortController) => {
    const laneSignal = AbortSignal.any([signal, lane.signal]);
    try {
      const result = await run(orientation, laneSignal);
      if (result === undefined || winner !== undefined || laneSignal.aborted) return;
      winner = result;
      other.abort();
    } catch (error) {
      if (!laneSignal.aborted && orientation === "requested") requestedErrors.push(error);
    }
  };

  // A losing native proof may already be running its bounded short check.
  // Drain it before launching another pair to cap concurrent work per job.
  try {
    await Promise.all([start("requested", requested, transposed), start("transposed", transposed, requested)]);
    if (signal.aborted) return undefined;
    if (winner === undefined && requestedErrors.length) throw requestedErrors[0];
    return winner;
  } finally {
    requested.abort();
    transposed.abort();
  }
}
