const REFINEMENT_PROBE_MAX_MS = 1250;

/** Share one short-probe budget across alternatives and reserve the stock probe. */
export async function probeTemplateRefinements<T, ProbeResult>(
  stock: T,
  refinements: readonly T[],
  deadline: number,
  stockProbeMs: number,
  probe: (candidate: T, maxMs: number, deadline: number, speculative: boolean) => Promise<ProbeResult | undefined>,
): Promise<ProbeResult | undefined> {
  const refinementDeadline = Math.min(deadline - stockProbeMs, Date.now() + stockProbeMs);
  for (const refinement of refinements) {
    const maxMs = Math.min(REFINEMENT_PROBE_MAX_MS, refinementDeadline - Date.now());
    if (maxMs <= 0) break;
    const result = await probe(refinement, maxMs, refinementDeadline, true);
    if (result !== undefined) return result;
  }
  return probe(stock, stockProbeMs, deadline, false);
}
