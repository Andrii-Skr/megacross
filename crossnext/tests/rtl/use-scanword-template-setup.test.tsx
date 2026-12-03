import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useScanwordTemplateSetup } from "@/components/scanwords/workspace/hooks/useScanwordTemplateSetup";
import type { TemplateSetupPreviewPayload } from "@/components/scanwords/workspace/model";

const { load, save } = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("@/app/actions/scanwords", () => ({
  getScanwordTemplateSetupPreviewAction: load,
  saveScanwordTemplateSetupAction: save,
}));

function preview(issueId: string): TemplateSetupPreviewPayload {
  return { issueId, templates: [], templateSetup: null, updatedAt: "2026-12-02T00:00:00.000Z" };
}

afterEach(() => {
  vi.useRealTimers();
  load.mockReset();
  save.mockReset();
});

it("saves pending numbered clues to their own issue while another issue loads", async () => {
  vi.useFakeTimers();
  const otherIssue = Promise.withResolvers<TemplateSetupPreviewPayload>();
  load.mockImplementation(({ issueId }: { issueId: string }) =>
    issueId === "1" ? Promise.resolve(preview("1")) : otherIssue.promise,
  );
  save.mockResolvedValue(undefined);
  const { result, rerender } = renderHook(
    ({ selectedIssueId }) => useScanwordTemplateSetup({ selectedIssueId, reloadToken: "initial" }),
    { initialProps: { selectedIssueId: "1" } },
  );
  await act(async () => {});
  const numberedClues = { enabled: true, words: [{ number: 1, wordId: "19", word: "КОТ" }] };
  act(() => result.current.setNumberedClues("shared-filename", numberedClues));
  rerender({ selectedIssueId: "2" });
  expect(result.current.loading).toBe(true);
  expect(result.current.ready).toBe(false);
  expect(result.current.templateSetup).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(701));
  expect(save).toHaveBeenCalledExactlyOnceWith({
    issueId: "1",
    templateSetup: {
      version: 1,
      templates: [{ templateKey: "shared-filename", keyword: null, fixedSlots: [], numberedClues }],
    },
  });
  await act(async () => otherIssue.resolve(preview("2")));
  expect(result.current.templateSetup).toBeNull();
  expect(result.current.ready).toBe(true);
});

it("serializes writes for the same issue when edits arrive during a save", async () => {
  vi.useFakeTimers();
  const firstSave = Promise.withResolvers<void>();
  load.mockResolvedValue(preview("1"));
  save.mockReturnValueOnce(firstSave.promise).mockResolvedValue(undefined);
  const { result } = renderHook(() => useScanwordTemplateSetup({ selectedIssueId: "1", reloadToken: "initial" }));
  await act(async () => {});
  act(() => result.current.setKeyword("one", "КОТ"));
  await act(() => vi.advanceTimersByTimeAsync(701));
  act(() => result.current.setKeyword("one", "КИТ"));
  await act(() => vi.advanceTimersByTimeAsync(701));
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => firstSave.resolve());
  await act(() => vi.advanceTimersByTimeAsync(701));
  expect(save.mock.calls.map(([request]) => request.templateSetup.templates[0].keyword)).toEqual(["КОТ", "КИТ"]);
});

it("loads a fresh preview before allowing edits after quickly leaving and returning to the same issue", async () => {
  vi.useFakeTimers();
  const otherIssue = Promise.withResolvers<TemplateSetupPreviewPayload>();
  const returning = Promise.withResolvers<TemplateSetupPreviewPayload>();
  load
    .mockResolvedValueOnce(preview("1"))
    .mockReturnValueOnce(otherIssue.promise)
    .mockReturnValueOnce(returning.promise);
  save.mockResolvedValue(undefined);
  const { result, rerender } = renderHook(
    ({ selectedIssueId }) => useScanwordTemplateSetup({ selectedIssueId, reloadToken: "initial" }),
    { initialProps: { selectedIssueId: "1" } },
  );
  await act(async () => {});
  expect(result.current.ready).toBe(true);

  rerender({ selectedIssueId: "2" });
  rerender({ selectedIssueId: "1" });
  expect(result.current.loading).toBe(true);
  expect(result.current.ready).toBe(false);
  act(() => result.current.setKeyword("one", "КОТ"));
  await act(() => vi.advanceTimersByTimeAsync(701));
  expect(save).not.toHaveBeenCalled();

  await act(async () => returning.resolve(preview("1")));
  expect(result.current.ready).toBe(true);
  act(() => result.current.setKeyword("one", "КИТ"));
  await act(() => vi.advanceTimersByTimeAsync(701));
  expect(save.mock.calls.map(([request]) => [request.issueId, request.templateSetup.templates[0].keyword])).toEqual([
    ["1", "КИТ"],
  ]);
});

it("keeps a background save error visible for its issue without marking the preview unavailable", async () => {
  vi.useFakeTimers();
  load.mockImplementation(({ issueId }) => Promise.resolve(preview(issueId)));
  save.mockRejectedValueOnce(new Error("Could not persist setup"));
  const { result, rerender } = renderHook(
    ({ selectedIssueId }) => useScanwordTemplateSetup({ selectedIssueId, reloadToken: "initial" }),
    { initialProps: { selectedIssueId: "1" } },
  );
  await act(async () => {});
  act(() => result.current.setKeyword("one", "КИТ"));
  rerender({ selectedIssueId: "2" });
  await act(() => vi.advanceTimersByTimeAsync(701));
  expect(result.current.error).toBeNull();

  rerender({ selectedIssueId: "1" });
  await act(async () => {});
  expect(result.current.ready).toBe(true);
  expect(result.current.templateMap.get("one")?.keyword).toBe("КИТ");
  expect(result.current.error).toBe("Could not persist setup");
});

it("does not mark a failed preview ready", async () => {
  load.mockRejectedValueOnce(new Error("Could not load setup"));
  const { result } = renderHook(() => useScanwordTemplateSetup({ selectedIssueId: "1", reloadToken: "initial" }));
  await act(async () => {});
  expect(result.current.loading).toBe(false);
  expect(result.current.ready).toBe(false);
  expect(result.current.error).toBe("Could not load setup");
});
