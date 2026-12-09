import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFillOverrides,
  localizeFillError,
  useScanwordFill,
} from "@/components/scanwords/workspace/hooks/useScanwordFill";
import { DEFAULT_FILL_SETTINGS } from "@/components/scanwords/workspace/model";

const mocked = vi.hoisted(() => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
  getScanwordEditionSvgLayoutSettingsAction: vi.fn(),
  getScanwordFillArchivesAction: vi.fn(),
  getScanwordFillSettingsAction: vi.fn(),
  getScanwordIssueSvgSettingsAction: vi.fn(),
  listScanwordSvgFontsAction: vi.fn(),
  saveScanwordFillSettingsAction: vi.fn(),
  saveScanwordEditionSvgLayoutSettingsAction: vi.fn(),
  saveScanwordIssueSvgSettingsAction: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: mocked.toast }));
vi.mock("@/app/actions/scanwords", () => ({
  getScanwordEditionSvgLayoutSettingsAction: (...args: unknown[]) =>
    mocked.getScanwordEditionSvgLayoutSettingsAction(...args),
  getScanwordFillArchivesAction: (...args: unknown[]) => mocked.getScanwordFillArchivesAction(...args),
  getScanwordFillSettingsAction: (...args: unknown[]) => mocked.getScanwordFillSettingsAction(...args),
  getScanwordIssueSvgSettingsAction: (...args: unknown[]) => mocked.getScanwordIssueSvgSettingsAction(...args),
  listScanwordSvgFontsAction: (...args: unknown[]) => mocked.listScanwordSvgFontsAction(...args),
  saveScanwordFillSettingsAction: (...args: unknown[]) => mocked.saveScanwordFillSettingsAction(...args),
  saveScanwordEditionSvgLayoutSettingsAction: (...args: unknown[]) =>
    mocked.saveScanwordEditionSvgLayoutSettingsAction(...args),
  saveScanwordIssueSvgSettingsAction: (...args: unknown[]) => mocked.saveScanwordIssueSvgSettingsAction(...args),
}));

class MockEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();

  constructor(public url: string) {}
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeReviewPayload(
  definitionOptions: Array<{ opredId: string | null; text: string; difficulty?: number | null }> = [
    { opredId: null, text: "Кот", difficulty: null },
  ],
) {
  return {
    version: 1,
    issue: {
      issueId: "1",
      editionId: 1,
      editionCode: "E1",
      issueLabel: "42",
    },
    options: {
      style: "corel",
      writeCrw: false,
      usageStats: true,
    },
    templates: [
      {
        key: "tpl-1",
        name: "8",
        sourceName: "8.fsh",
        order: 0,
        path: "sample/8.fsh",
        language: "ru",
        langId: 1,
        grid: { rows: 1, cols: 1, data: ["*"], marker: "000", codes: [[1]] },
        slots: [
          {
            slotId: 1,
            r: 0,
            c: 0,
            dir: "right",
            len: 3,
            cells: [[0, 0]],
            word: "КОТ",
            wordId: "10",
            opredId: null,
            definition: "Кот",
            definitionOptions,
            isPhotoDefinition: false,
            intersections: [],
            clueCell: null,
            startNumber: 1,
          },
        ],
        clueGroups: [],
        startPositions: [],
      },
    ],
  };
}

describe("useScanwordFill", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("EventSource", MockEventSource);
    mocked.getScanwordFillArchivesAction.mockResolvedValue([]);
    mocked.getScanwordEditionSvgLayoutSettingsAction.mockResolvedValue(null);
    mocked.getScanwordFillSettingsAction.mockResolvedValue(null);
    mocked.getScanwordIssueSvgSettingsAction.mockResolvedValue(null);
    mocked.listScanwordSvgFontsAction.mockResolvedValue([]);
    mocked.saveScanwordFillSettingsAction.mockResolvedValue(null);
    mocked.saveScanwordEditionSvgLayoutSettingsAction.mockResolvedValue(null);
    mocked.saveScanwordIssueSvgSettingsAction.mockResolvedValue(null);
  });

  it("loads latest job and sorts template list with errors first", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/api/fill/latest?issueId=1")) {
          return jsonResponse({
            id: "job-1",
            issueId: "1",
            status: "done",
            progress: 100,
            templates: [
              { key: "b", name: "11", sourceName: "11.fsh", status: "done", order: 2 },
              { key: "a", name: "8", sourceName: "8.fsh", status: "error", order: 1, error: "boom" },
              { key: "c", name: "9", sourceName: "9.fsh", status: "done", order: 0 },
            ],
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const { result } = renderHook(() =>
      useScanwordFill({
        selectedEditionId: 10,
        selectedIssueId: "1",
        selectedTemplateId: 7,
        filesSignature: "files",
        crossApiBase: "http://cross",
        templateSetup: null,
        t: ((key: string) => key) as never,
      }),
    );

    await waitFor(() => expect(result.current.fillJob?.id).toBe("job-1"));
    expect(result.current.templateList.map((item) => item.sourceName ?? item.name)).toEqual([
      "8.fsh",
      "9.fsh",
      "11.fsh",
    ]);
  });

  it.each([true, false])("autoloads review with server-provided difficulty: %s", async (withDifficulty) => {
    const loadDifficulty = vi.fn((_body: unknown) => jsonResponse({ items: [{ id: "12", difficulty: 3 }] }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/fill/latest?issueId=1")) {
          return jsonResponse({
            id: "101",
            issueId: "1",
            status: "review",
            progress: 100,
            templates: [{ key: "tpl-1", name: "8", sourceName: "8.fsh", status: "done", order: 0 }],
          });
        }
        if (url.endsWith("/api/fill/101/review?includeDefinitionDifficulty=1")) {
          return jsonResponse(
            makeReviewPayload([
              { opredId: "12", text: "Кот", ...(withDifficulty ? { difficulty: 3 } : {}) },
              { opredId: "13", text: "Другое", difficulty: null },
            ]),
          );
        }
        if (url === "/api/dictionary/definitions-difficulty") {
          return loadDifficulty(JSON.parse(String(init?.body)));
        }
        if (url.includes("/api/fill/101")) {
          return jsonResponse({
            id: "101",
            issueId: "1",
            status: "review",
            progress: 100,
            templates: [{ key: "tpl-1", name: "8", sourceName: "8.fsh", status: "done", order: 0 }],
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const { result } = renderHook(() =>
      useScanwordFill({
        selectedEditionId: 10,
        selectedIssueId: "1",
        selectedTemplateId: 7,
        filesSignature: "files",
        crossApiBase: "http://cross",
        templateSetup: null,
        t: ((key: string) => key) as never,
      }),
    );

    await waitFor(() => expect(result.current.reviewData?.templates).toHaveLength(1));
    expect(result.current.reviewData?.templates[0].slots[0].definitionOptions).toEqual([
      { opredId: "12", text: "Кот", difficulty: 3 },
      { opredId: "13", text: "Другое", difficulty: null },
    ]);
    if (withDifficulty) {
      expect(loadDifficulty).not.toHaveBeenCalled();
    } else {
      expect(loadDifficulty).toHaveBeenCalledExactlyOnceWith({ ids: ["12"] });
    }
    expect(result.current.reviewOpen).toBe(false);

    act(() => result.current.setReviewOpen(true));
    expect(result.current.reviewOpen).toBe(true);

    act(() => result.current.setReviewOpen(false));
    expect(result.current.reviewOpen).toBe(false);
  });

  it("finalizeReview proxies through next route and updates fillJob", async () => {
    mocked.getScanwordIssueSvgSettingsAction.mockResolvedValue({ fontId: "42" });
    mocked.getScanwordEditionSvgLayoutSettingsAction.mockResolvedValue({
      templateCellSizeMm: 12,
      answerCellSizeMm: 9.75,
      type0CellSizeMm: 8.25,
    });
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/fill/latest?issueId=1")) {
        return jsonResponse({
          id: "202",
          issueId: "1",
          status: "review",
          progress: 100,
          templates: [{ key: "tpl-1", name: "8", sourceName: "8.fsh", status: "done", order: 0 }],
        });
      }
      if (url.includes("/api/fill/202/review")) {
        return jsonResponse(makeReviewPayload());
      }
      if (url === "/api/scanwords/fill/finalize") {
        expect(init?.method).toBe("POST");
        const requestBody = JSON.parse(String(init?.body)) as {
          payload?: { svgLayout?: Record<string, number>; svgTypography?: { fontId?: string } };
        };
        expect(requestBody.payload?.svgLayout).toEqual({
          templateCellSizeMm: 12,
          answerCellSizeMm: 9.75,
          type0CellSizeMm: 8.25,
        });
        expect(requestBody.payload?.svgTypography?.fontId).toBe("42");
        return jsonResponse({
          id: "202",
          issueId: "1",
          status: "done",
          progress: 100,
          templates: [{ key: "tpl-1", name: "8", sourceName: "8.fsh", status: "done", order: 0 }],
        });
      }
      if (url.includes("/api/fill/202")) {
        return jsonResponse({
          id: "202",
          issueId: "1",
          status: "review",
          progress: 100,
          templates: [{ key: "tpl-1", name: "8", sourceName: "8.fsh", status: "done", order: 0 }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useScanwordFill({
        selectedEditionId: 10,
        selectedIssueId: "1",
        selectedTemplateId: 7,
        filesSignature: "files",
        crossApiBase: "http://cross",
        templateSetup: null,
        t: ((key: string) => key) as never,
      }),
    );

    await waitFor(() => {
      expect(result.current.fillJob?.id).toBe("202");
      expect(result.current.fillSettings.templateCellSizeMm).toBe(12);
    });
    await act(async () => {
      await result.current.finalizeReview({
        templates: [
          {
            key: "tpl-1",
            slots: [{ slotId: 1, word: "КОТ", definition: "Кот", wordId: "10", opredId: null }],
          },
        ],
      });
    });

    expect(result.current.fillJob?.status).toBe("done");
    expect(fetchMock).toHaveBeenCalledWith("/api/scanwords/fill/finalize", expect.objectContaining({ method: "POST" }));
  });

  it("saves independent SVG cell sizes for the selected edition", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({}, 404)),
    );

    const { result } = renderHook(() =>
      useScanwordFill({
        selectedEditionId: 10,
        selectedIssueId: "1",
        selectedTemplateId: 7,
        filesSignature: "files",
        crossApiBase: "http://cross",
        templateSetup: null,
        t: ((key: string) => key) as never,
      }),
    );

    await waitFor(() => expect(mocked.getScanwordIssueSvgSettingsAction).toHaveBeenCalledWith({ issueId: "1" }));
    expect(mocked.getScanwordEditionSvgLayoutSettingsAction).toHaveBeenCalledWith({ editionId: 10 });
    act(() => {
      result.current.handleTemplateCellSizeMmChange(12.3456);
      result.current.handleAnswerCellSizeMmChange(9.75);
      result.current.handleType0CellSizeMmChange(7.125);
    });
    await act(async () => {
      await result.current.handleSettingsSave();
    });

    expect(mocked.saveScanwordIssueSvgSettingsAction).not.toHaveBeenCalledWith(
      expect.objectContaining({ templateCellSizeMm: expect.any(Number) }),
    );
    expect(mocked.saveScanwordEditionSvgLayoutSettingsAction).toHaveBeenCalledWith(
      expect.objectContaining({
        editionId: 10,
        templateCellSizeMm: 12.346,
        answerCellSizeMm: 9.75,
        type0CellSizeMm: 7.125,
      }),
    );
  });

  it("regenerates a single template through next route and resets cached review data", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/fill/latest?issueId=1")) {
        return jsonResponse({
          id: "303",
          issueId: "1",
          status: "review",
          progress: 100,
          templates: [{ key: "tpl-1", name: "8", sourceName: "8.fsh", status: "done", order: 0 }],
        });
      }
      if (url.includes("/api/fill/303/review")) {
        return jsonResponse(makeReviewPayload());
      }
      if (url === "/api/scanwords/fill/regenerate-template") {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toMatchObject({
          jobId: "303",
          templateKey: "tpl-1",
          templateSetup: {
            version: 1,
            templates: [
              {
                templateKey: "tpl-1",
                keyword: null,
                fixedSlots: [{ slotId: 1, wordId: "44", word: "АББА" }],
              },
            ],
          },
        });
        return jsonResponse({
          id: "303",
          issueId: "1",
          status: "review",
          progress: 100,
          templates: [{ key: "tpl-1", name: "8", sourceName: "8.fsh", status: "error", order: 0, error: "boom" }],
        });
      }
      if (url.includes("/api/fill/303")) {
        return jsonResponse({
          id: "303",
          issueId: "1",
          status: "review",
          progress: 100,
          templates: [{ key: "tpl-1", name: "8", sourceName: "8.fsh", status: "done", order: 0 }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useScanwordFill({
        selectedEditionId: 10,
        selectedIssueId: "1",
        selectedTemplateId: 7,
        filesSignature: "files",
        crossApiBase: "http://cross",
        templateSetup: {
          version: 1,
          templates: [
            {
              templateKey: "tpl-1",
              keyword: null,
              fixedSlots: [{ slotId: 1, wordId: "44", word: "АББА" }],
            },
          ],
        },
        t: ((key: string) => key) as never,
      }),
    );

    await waitFor(() => expect(result.current.reviewData?.templates).toHaveLength(1));
    await act(async () => {
      await result.current.regenerateTemplate("tpl-1");
    });

    expect(result.current.fillJob?.templates?.[0]?.status).toBe("error");
    expect(result.current.regeneratingTemplateKey).toBeNull();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/scanwords/fill/regenerate-template",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("builds fill overrides from settings defaults", () => {
    expect(buildFillOverrides(DEFAULT_FILL_SETTINGS, 9)).toMatchObject({
      maxNodes: 200_000,
      shuffle: true,
      unique: true,
      lcv: true,
      style: "corel",
      explainFail: true,
      noDefs: true,
      requireNative: true,
      definitionLimits: { maxPerCell: 30, maxPerHalfCell: 15 },
      filterTemplateId: 9,
    });
  });

  it("maps generator error codes and parameterized messages to translations", () => {
    const translate = ((key: string, values?: Record<string, string>) =>
      values ? `${key}:${JSON.stringify(values)}` : key) as never;

    expect(localizeFillError("No templates were solved", translate)).toBe("scanwordsFillErrorNoTemplatesSolved");
    expect(localizeFillError("aborted (maxMs)", translate)).toBe("scanwordsFillErrorTimeLimit");
    expect(localizeFillError("Template 12: fixed word КОТ is not available in dictionary", translate)).toBe(
      'scanwordsFillErrorFixedWordMissing:{"template":"12","word":"КОТ"}',
    );
    expect(localizeFillError("Template 55: Slot 43: image is required for photo definition", translate)).toBe(
      'scanwordsFillErrorPhotoRequired:{"template":"55","slot":"43"}',
    );
  });

  it("keeps unknown upstream error details under a localized heading", () => {
    const translate = ((key: string, values?: Record<string, string>) =>
      key === "scanwordsFillErrorUnknownDetails" ? `Ошибка генерации: ${values?.error}` : key) as never;

    expect(localizeFillError("Unexpected internal solver failure", translate)).toBe(
      "Ошибка генерации: Unexpected internal solver failure",
    );
  });
});
