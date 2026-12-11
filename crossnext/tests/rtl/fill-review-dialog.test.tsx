import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren, ReactNode } from "react";
import { toast } from "sonner";
import { vi } from "vitest";
import { AddDefinitionModal } from "@/components/dictionary/AddDefinitionModal";
import { FillReviewDialog } from "@/components/scanwords/workspace/FillReviewDialog";
import type { FillReviewPayload } from "@/components/scanwords/workspace/model";

const { virtuosoScrollToIndexMock } = vi.hoisted(() => ({
  virtuosoScrollToIndexMock: vi.fn(),
}));

vi.mock("next-intl", async (importOriginal) => {
  const { createTranslator } = await importOriginal<typeof import("next-intl")>();
  const { default: messages } = await import("@/messages/ru.json");
  const translate = createTranslator({ locale: "ru", messages });

  return {
    useTranslations: () => (key: string, values?: Record<string, string | number>) => {
      if (key === "scanwordsNumberedClueReviewLabel") return `Clue ${values?.number}`;
      if (key === "scanwordsTemplateSetupImageRequirements" || key === "scanwordsTemplateSetupImageRecommended") {
        return translate(key, values);
      }
      if (key === "scanwordsReviewRowsShown" || key === "scanwordsReviewShowDuplicatesOnly") {
        return translate(key, values);
      }
      return key;
    },
  };
});

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data = [],
    itemContent,
    ref,
  }: {
    data?: unknown[];
    itemContent: (index: number, item: unknown) => ReactNode;
    ref?: { current: { scrollToIndex: typeof virtuosoScrollToIndexMock } | null };
  }) => {
    if (ref) {
      Object.assign(ref, {
        current: { scrollToIndex: virtuosoScrollToIndexMock },
      });
    }
    return data.length > 0 ? itemContent(0, data[0]) : null;
  },
}));

vi.mock("react-rnd", () => ({
  Rnd: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));

vi.mock("@/components/admin/pending/DefinitionCarousel", () => ({
  DefinitionCarousel: ({ items }: { items: Array<{ node: ReactNode }> }) => <div>{items[0]?.node ?? null}</div>,
}));

vi.mock("@/lib/useDifficulties", () => ({
  useDifficulties: () => ({ data: [1, 2, 3] }),
}));

vi.mock("@/lib/useGenerateDefinition", () => ({
  useGenerateDefinition: () => ({
    generate: vi.fn(),
    loading: false,
  }),
}));

vi.mock("@/components/dictionary/EditDefinitionModal", () => ({
  EditDefinitionModal: () => null,
}));

vi.mock("@/components/dictionary/NewWordModal", () => ({
  NewWordModal: () => null,
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeReviewPayload(): FillReviewPayload {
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
        grid: { rows: 1, cols: 3, data: ["***"], marker: "000", codes: [[1, 1, 1]] },
        slots: [
          {
            slotId: 1,
            r: 0,
            c: 0,
            dir: "right",
            len: 3,
            cells: [
              [0, 0],
              [0, 1],
              [0, 2],
            ],
            word: "КОТ",
            wordId: "10",
            opredId: null,
            definition: "Кот",
            definitionOptions: [{ opredId: null, text: "Кот", difficulty: null }],
            isPhotoDefinition: false,
            availableImages: [],
            selectedImageId: null,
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

function makeProofreadingSortPayload(): FillReviewPayload {
  const payload = makeReviewPayload();
  const sourceTemplate = payload.templates[0];
  const sourceSlot = sourceTemplate?.slots[0];
  if (!sourceTemplate || !sourceSlot) throw new Error("Missing review fixture");

  const makeSlot = (slotId: number, word: string, definition: string) => ({
    ...sourceSlot,
    slotId,
    word,
    definition,
    definitionOptions: [{ opredId: null, text: definition, difficulty: null }],
  });

  payload.templates = [
    {
      ...sourceTemplate,
      key: "tpl-8",
      name: "8",
      sourceName: "8.fsh",
      order: 0,
      slots: [makeSlot(1, "АИР", "Г")],
    },
    {
      ...sourceTemplate,
      key: "tpl-2",
      name: "2",
      sourceName: "2.fsh",
      order: 1,
      slots: [makeSlot(1, "БОР", "Я"), makeSlot(2, "ЯРК", "А")],
    },
  ];
  return payload;
}

function makeSharedClusterReviewPayload(): FillReviewPayload {
  return {
    version: 1,
    issue: {
      issueId: "2",
      editionId: 1,
      editionCode: "E1",
      issueLabel: "43",
    },
    options: {
      style: "corel",
      writeCrw: false,
      usageStats: true,
    },
    templates: [
      {
        key: "tpl-shared",
        name: "4",
        sourceName: "4.fsh",
        order: 0,
        path: "sample/4.fsh",
        language: "ru",
        langId: 1,
        grid: {
          rows: 6,
          cols: 6,
          data: ["#####*", "#####*", "#####*", "#####*", "*↓#↓**", "*******"],
          marker: "000000",
          codes: Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => 1)),
        },
        slots: [
          {
            slotId: 1,
            r: 4,
            c: 1,
            dir: "down",
            len: 2,
            cells: [
              [4, 1],
              [5, 1],
            ],
            word: "АС",
            wordId: "11",
            opredId: null,
            definition: "Якорный кластер",
            definitionOptions: [{ opredId: null, text: "Якорный кластер", difficulty: null }],
            isPhotoDefinition: true,
            photoAreaBounds: { minRow: 0, minCol: 0, maxRow: 3, maxCol: 4 },
            availableImages: [
              {
                id: "img-anchor",
                wordId: "11",
                fileName: "anchor.png",
                mimeType: "image/png",
                width: 500,
                height: 400,
                aspectRatio: 1.25,
                url: "/api/dictionary/word-images/img-anchor",
              },
            ],
            selectedImageId: "img-anchor",
            intersections: [],
            clueCell: { key: "3,1", row: 3, col: 1 },
            startNumber: 1,
          },
          {
            slotId: 2,
            r: 4,
            c: 3,
            dir: "down",
            len: 2,
            cells: [
              [4, 3],
              [5, 3],
            ],
            word: "БД",
            wordId: "12",
            opredId: null,
            definition: "Хвост",
            definitionOptions: [{ opredId: null, text: "Хвост", difficulty: null }],
            isPhotoDefinition: false,
            photoAreaBounds: null,
            availableImages: [],
            selectedImageId: null,
            intersections: [],
            clueCell: { key: "4,2", row: 4, col: 2 },
            startNumber: 2,
          },
        ],
        clueGroups: [
          { key: "3,1", row: 3, col: 1, slotIds: [1], areaCellCount: 20 },
          { key: "4,2", row: 4, col: 2, slotIds: [2], areaCellCount: 1 },
        ],
        startPositions: [],
      },
    ],
  };
}

describe("FillReviewDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  it("saves review edits without exposing vector export or dictionary writes", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ available: true, rows: [], images: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const payload = makeReviewPayload();
    const slot = payload.templates[0].slots[0];
    slot.isPhotoDefinition = true;
    slot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 0, maxCol: 1 };

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-read-only-dictionary"
        reviewData={payload}
        templateSetup={null}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        canFinalize={false}
        canWriteDictionary={false}
        error={null}
        onFinalize={vi.fn()}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    expect(await screen.findByRole("combobox", { name: "scanwordsReviewChooseDefinition" })).toBeInTheDocument();
    for (const name of [
      "new",
      "addDefinition",
      "editDefinition",
      "scanwordsReviewImageUpload",
      "scanwordsReviewImageGenerate",
      "scanwordsReviewFinalize",
    ]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }

    await userEvent.click(screen.getByRole("button", { name: "scanwordsReviewTabProofreading" }));
    expect(screen.queryByRole("button", { name: "scanwordsReviewFinalize" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "scanwordsReviewAddBookmark" }));
    await waitFor(
      () =>
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/scanwords/fill-review-draft",
          expect.objectContaining({ method: "PUT", body: expect.stringContaining('"bookmarked":true') }),
        ),
      { timeout: 2000 },
    );
  });

  it("assigns a number by template, reserves it, restores it from a draft and exports the selection", async () => {
    const payload = makeReviewPayload();
    const firstSlot = payload.templates[0].slots[0];
    firstSlot.numberedClueEligible = true;
    payload.templates[0].slots.push({
      ...firstSlot,
      slotId: 2,
      word: "ЛИС",
      wordId: "11",
      definition: "Лис",
      definitionOptions: [{ opredId: null, text: "Лис", difficulty: null }],
    });
    const onFinalize = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) =>
      jsonResponse({ available: init?.method === "DELETE", rows: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const dialog = (
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="numbered-review"
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={onFinalize}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />
    );
    const user = userEvent.setup();
    const getNumberTriggers = () => screen.findAllByRole("button", { name: "scanwordsReviewReplaceWithNumber" });
    const openPicker = async (trigger: HTMLElement) => {
      trigger.focus();
      await user.keyboard("{Enter}");
      return screen.findByRole("dialog", { name: "scanwordsReviewClueNumber" });
    };
    const selectNumber = async (picker: HTMLElement, name: string) => {
      within(picker).getByRole("button", { name }).focus();
      await user.keyboard("{Enter}");
    };
    const view = render(dialog);
    const firstTrigger = (await getNumberTriggers())[0];
    await user.hover(firstTrigger);
    expect(await screen.findByRole("tooltip", { name: "scanwordsReviewReplaceWithNumber" })).toBeInTheDocument();
    const firstPicker = await openPicker(firstTrigger);
    expect(within(firstPicker).getAllByRole("button")).toHaveLength(8);
    await selectNumber(firstPicker, "Clue 4");
    expect(await screen.findByRole("button", { name: "Clue 4" })).toHaveTextContent("4");

    const otherPicker = await openPicker((await getNumberTriggers())[0]);
    expect(within(otherPicker).getByRole("button", { name: "Clue 4" })).toBeDisabled();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(window.localStorage.getItem("scanwords:fillReviewDraft:numbered-review")).toContain(
        '"manualNumberedClue":4',
      ),
    );
    view.unmount();
    render(dialog);
    const restoredPicker = await openPicker(await screen.findByRole("button", { name: "Clue 4" }));
    expect(within(restoredPicker).getByRole("button", { name: "Clue 4" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(restoredPicker).getByRole("button", { name: "scanwordsReviewRestoreDefinition" }));
    expect(await screen.findByText("Кот", { exact: true })).toBeInTheDocument();
    await selectNumber(await openPicker((await getNumberTriggers())[0]), "Clue 6");

    const finalize = screen.getAllByRole("button", { name: "scanwordsReviewFinalize" }).at(-1);
    if (!finalize) throw new Error("Missing finalization button");
    await user.click(finalize);
    await waitFor(() => expect(onFinalize).toHaveBeenCalledTimes(1));
    expect(onFinalize.mock.calls[0]?.[0].templates[0].slots[0]).toMatchObject({
      word: "КОТ",
      definition: "Кот",
      manualNumberedClue: 6,
    });
  });

  it("shows the duplicate definition error below both affected definitions until corrected", async () => {
    const payload = makeReviewPayload();
    const firstTemplate = payload.templates[0];
    const secondSlot = {
      ...firstTemplate.slots[0],
      word: "ПЁС",
      wordId: "11",
      definitionOptions: [
        ...firstTemplate.slots[0].definitionOptions,
        { opredId: "102", text: "Собака", difficulty: null },
      ],
    };
    payload.templates.push({
      ...firstTemplate,
      key: "tpl-2",
      name: "9",
      sourceName: "9.fsh",
      order: 1,
      slots: [secondSlot],
    });
    const user = userEvent.setup();
    HTMLElement.prototype.scrollIntoView ??= vi.fn();

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId={null}
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    const definition = () => screen.getByRole("combobox", { name: "scanwordsReviewChooseDefinition" });
    const errorMessage = "9: слот 1 — определение повторяет шаблон 8 (слот 1)";
    await screen.findByRole("combobox", { name: "scanwordsReviewChooseDefinition" });
    await user.click(screen.getByRole("button", { name: "scanwordsReviewTabAll" }));
    await user.click(screen.getByRole("checkbox", { name: "scanwordsReviewShowErrorsOnlyAria" }));
    const affectedRow = definition().closest("tr");
    if (!affectedRow) throw new Error("Missing affected review row");
    expect(affectedRow).toHaveTextContent("КОТ");
    expect(definition()).toHaveAccessibleDescription(errorMessage);
    const row = within(affectedRow);
    expect(row.getByRole("button", { name: "editDefinition" })).toAppearBefore(row.getByText(errorMessage));

    await user.click(screen.getByRole("button", { name: "word" }));
    expect(definition().closest("tr")).toHaveTextContent("ПЁС");
    expect(definition()).toHaveAccessibleDescription(errorMessage);
    definition().focus();
    await user.keyboard("{Enter}");
    (await screen.findByRole("option", { name: /^Собака/ })).focus();
    await user.keyboard("{Enter}");

    expect(screen.queryByText(errorMessage)).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "scanwordsReviewShowErrorsOnlyAria" }));
    expect(definition()).not.toHaveAccessibleDescription();
  });

  it.each([false, true])("sorts definitions by difficulty and length when paired is %s", async (paired) => {
    const payload = makeReviewPayload();
    const template = payload.templates[0];
    const slot = template.slots[0];
    slot.definition = "Домашний питомец";
    slot.opredId = "101";
    slot.definitionOptions = [
      { opredId: "101", text: "Домашний питомец", difficulty: 4 },
      { opredId: null, text: "Любимец семьи", difficulty: null },
      { opredId: "102", text: "Мышелов", difficulty: 4 },
      { opredId: "103", text: "Частый герой домашних сказок", difficulty: 2 },
      { opredId: null, text: "Кот", difficulty: null },
    ];
    if (paired) {
      slot.clueCell = { key: "0,0", row: 0, col: 0 };
      template.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [slot.slotId], areaCellCount: 2 }];
    }

    const user = userEvent.setup();
    HTMLElement.prototype.scrollIntoView ??= vi.fn();
    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId={null}
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    const trigger = await screen.findByRole("combobox", { name: "scanwordsReviewChooseDefinition" });
    act(() => trigger.focus());
    await user.keyboard("{Enter}");

    const options = await screen.findAllByRole("option");
    const expectedNames = [/^Частый герой домашних сказок/, /^Мышелов/, /^Домашний питомец/, /^Кот/, /^Любимец семьи/];
    expect(options).toHaveLength(expectedNames.length);
    expectedNames.forEach((name, index) => {
      expect(options[index]).toHaveAccessibleName(name);
    });
    expect(options[2]).toHaveAttribute("aria-selected", "true");

    act(() => options[1].focus());
    await user.keyboard("{Enter}");
    expect(trigger).toHaveTextContent("Мышелов");
  });

  it.each([false, true])("keeps unsaved edits when limits change with remote storage %s", async (available) => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ available, rows: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      reviewJobId: "job-limit-change",
      reviewData: makeReviewPayload(),
      templateSetup: null,
      definitionLimits: { maxPerCell: 30, maxPerHalfCell: 15 },
      loading: false,
      finalizing: false,
      error: null,
      onFinalize: vi.fn().mockResolvedValue(undefined),
      onRequestCandidates: vi.fn().mockResolvedValue([]),
    };
    const { rerender } = render(<FillReviewDialog {...props} />);
    await waitFor(() => expect(screen.getByText("Кот")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "scanwordsReviewTabProofreading" }));
    await userEvent.click(screen.getByRole("button", { name: "scanwordsReviewAddBookmark" }));
    expect(screen.getByRole("button", { name: "scanwordsReviewRemoveBookmark" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    rerender(<FillReviewDialog {...props} definitionLimits={{ maxPerCell: 40, maxPerHalfCell: 15 }} />);
    await waitFor(() => expect(screen.getByText("Кот")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "scanwordsReviewRemoveBookmark" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    await waitFor(
      () => {
        const rows = available
          ? JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")?.[1]?.body as string).rows
          : JSON.parse(window.localStorage.getItem("scanwords:fillReviewDraft:job-limit-change") ?? "{}").rows;
        expect(rows?.[0]?.bookmarked).toBe(true);
      },
      { timeout: 2000 },
    );
  });

  it("uses the latest character limit when the initial draft finishes loading", async () => {
    let resolveDraft!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveDraft = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const payload = makeReviewPayload();
    const template = payload.templates[0];
    const slot = template.slots[0];
    const longerDefinition = "Подсказка для объединённой клетки ".repeat(2).trim();
    expect(longerDefinition.length).toBeGreaterThan(60);
    expect(longerDefinition.length).toBeLessThanOrEqual(80);
    slot.clueCell = { key: "0,0", row: 0, col: 0 };
    slot.definitionOptions.push({ opredId: "long", text: longerDefinition, difficulty: null });
    template.clueGroups = [{ key: "0,0", row: 0, col: 0, slotIds: [slot.slotId], areaCellCount: 2 }];
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      reviewJobId: "job-delayed-limit",
      reviewData: payload,
      templateSetup: null,
      definitionLimits: { maxPerCell: 30, maxPerHalfCell: 15 },
      loading: false,
      finalizing: false,
      error: null,
      onFinalize: vi.fn().mockResolvedValue(undefined),
      onRequestCandidates: vi.fn().mockResolvedValue([]),
    };
    const { rerender } = render(<FillReviewDialog {...props} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    rerender(<FillReviewDialog {...props} definitionLimits={{ maxPerCell: 40, maxPerHalfCell: 15 }} />);
    await act(async () => resolveDraft(jsonResponse({ available: false, rows: [] })));
    await waitFor(() => expect(screen.getByText(longerDefinition)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("clears persisted draft after successful finalize", async () => {
    const draftStorageKey = "scanwords:fillReviewDraft:job-1";
    window.localStorage.setItem(
      draftStorageKey,
      JSON.stringify({
        version: 2,
        rows: [{ templateKey: "tpl-1", slotId: 1, word: "ДОМ", definition: "Дом", wordId: "11", opredId: null }],
      }),
    );

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/scanwords/fill-review-draft?jobId=job-1" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ available: false, rows: [] });
      }
      if (url === "/api/scanwords/fill-review-draft?jobId=job-1" && init?.method === "DELETE") {
        return jsonResponse({ available: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onFinalize = vi.fn().mockResolvedValue(undefined);
    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-1"
        reviewData={makeReviewPayload()}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={onFinalize}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Дом")).toBeInTheDocument());
    const finalizeButtons = screen.getAllByRole("button", { name: "scanwordsReviewFinalize" });
    await userEvent.click(finalizeButtons[finalizeButtons.length - 1]);

    await waitFor(() => expect(onFinalize).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem(draftStorageKey)).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/scanwords/fill-review-draft?jobId=job-1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("shows image controls only for photo-definition slots", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/scanwords/fill-review-draft?jobId=job-2" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ available: false, rows: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const payload = makeReviewPayload();
    const firstTemplate = payload.templates[0];
    const firstSlot = firstTemplate?.slots[0];
    if (!firstTemplate || !firstSlot) {
      throw new Error("Missing review slot fixture");
    }
    firstTemplate.slots[0] = {
      ...firstSlot,
      isPhotoDefinition: true,
      photoAreaBounds: { minRow: 0, minCol: 0, maxRow: 0, maxCol: 1 },
      availableImages: [
        {
          id: "img-1",
          wordId: "10",
          fileName: "cat.png",
          mimeType: "image/png",
          width: 200,
          height: 100,
          aspectRatio: 2,
          url: "/api/dictionary/word-images/img-1",
        },
      ],
      selectedImageId: "img-1",
    };

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-2"
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Кот")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "scanwordsReviewImageUpload" })).toBeInTheDocument();
    expect(screen.getByText("Область картинки: 2×1 клетки. Допуск пропорций: ±8%.")).toBeInTheDocument();
    expect(screen.getByText("Рекомендуемые разрешения: 500×250, 700×350, 1000×500.")).toBeInTheDocument();
    expect(screen.getByText("scanwordsReviewImageChoose")).toBeInTheDocument();
    expect(screen.getAllByAltText("cat.png")).toHaveLength(2);
  });

  it.each([true, false])("generates a photo from the current meaning and handles success=%s", async (success) => {
    let finishGeneration: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      finishGeneration = resolve;
    });
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/images/generate")) return pending;
      if (init?.method === "PUT") return jsonResponse({ success: true });
      return jsonResponse({ available: false, rows: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const payload = makeReviewPayload();
    const slot = payload.templates[0].slots[0];
    slot.isPhotoDefinition = true;
    slot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 0, maxCol: 1 };
    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-generate"
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn()}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );
    const button = await screen.findByRole("button", { name: "scanwordsReviewImageGenerate" });
    await userEvent.click(button);
    expect(screen.getByRole("button", { name: "scanwordsReviewImageGenerating" })).toBeDisabled();
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/images/generate"));
    expect(String(call?.[0])).toBe("/api/dictionary/word/10/images/generate");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ definition: "Кот", targetWidth: 2, targetHeight: 1 });
    await act(async () =>
      finishGeneration(
        success
          ? jsonResponse({
              image: {
                id: "generated-42",
                wordId: "10",
                fileName: "generated.png",
                mimeType: "image/png",
                width: 200,
                height: 100,
                aspectRatio: 2,
                url: "/api/dictionary/word-images/generated-42",
                needsReview: true,
              },
            })
          : jsonResponse({ errorCode: "AI_NOT_CONFIGURED" }, 503),
      ),
    );
    if (success) {
      await waitFor(() => expect(screen.getAllByAltText("generated.png")).toHaveLength(2));
    } else {
      await screen.findByText("scanwordsReviewImageAiNotConfigured");
      expect(screen.queryByAltText("generated.png")).not.toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "scanwordsReviewImageGenerate" })).toBeEnabled();
  });

  it("manages images with the review context while keeping dictionary editing hidden", async () => {
    const payload = makeReviewPayload();
    const slot = payload.templates[0].slots[0];
    slot.isPhotoDefinition = true;
    slot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 1, maxCol: 1 };
    slot.opredId = "19";
    slot.definitionOptions = [{ opredId: "19", text: "Кот", difficulty: null }];
    const reviewQuery = "?reviewJobId=42&templateKey=tpl-1&slotId=1";
    const generateUrl = `/api/dictionary/def/19/images/generate${reviewQuery}`;
    const uploadUrl = `/api/dictionary/def/19/images${reviewQuery}`;
    const generated = {
      id: "definition:7",
      wordId: "10",
      opredId: "19",
      fileName: "generated.png",
      mimeType: "image/png",
      width: 512,
      height: 512,
      aspectRatio: 1,
      url: "/api/dictionary/def/19/images/7",
    };
    const uploaded = {
      ...generated,
      id: "definition:8",
      fileName: "uploaded.png",
      url: "/api/dictionary/def/19/images/8",
    };
    const deleteUrl = `${uploaded.url}${reviewQuery}`;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (input === generateUrl && init?.method === "POST") return jsonResponse({ image: generated });
      if (input === uploadUrl && init?.method === "POST") return jsonResponse({ image: uploaded });
      if (input === deleteUrl && init?.method === "DELETE") return jsonResponse({ success: true });
      return jsonResponse({ available: false, rows: [], images: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { baseElement } = render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="42"
        reviewData={payload}
        templateSetup={null}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        canFinalize={false}
        canWriteDictionary={false}
        canManageReviewImages
        error={null}
        onFinalize={vi.fn()}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "scanwordsReviewImageGenerate" }));
    const images = await screen.findByRole("group", { name: "scanwordsReviewImagesOfDefinition" });
    expect(within(images).getByAltText("generated.png")).toBeInTheDocument();
    const generation = fetchMock.mock.calls.find(([url]) => url === generateUrl);
    expect(JSON.parse(String(generation?.[1]?.body))).toEqual({ targetWidth: 2, targetHeight: 2 });

    const input = baseElement.querySelector<HTMLInputElement>("input[type=file]");
    if (!input) throw new Error("Missing image upload input");
    await user.upload(input, new File(["png"], "uploaded.png", { type: "image/png" }));
    await within(images).findByAltText("uploaded.png");
    const upload = fetchMock.mock.calls.find(([url]) => url === uploadUrl);
    expect((upload?.[1]?.body as FormData).get("targetWidth")).toBe("2");

    await user.click(within(images).getAllByRole("button", { name: "delete" })[0]);
    await waitFor(() => expect(screen.queryByAltText("uploaded.png")).not.toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith(deleteUrl, { method: "DELETE" });
    expect(within(images).getByAltText("generated.png")).toBeInTheDocument();

    for (const name of ["new", "addDefinition", "editDefinition", "scanwordsReviewFinalize"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("groups images by the selected definition and uploads and deletes in that scope", async () => {
    const payload = makeReviewPayload();
    const slot = payload.templates[0].slots[0];
    slot.isPhotoDefinition = true;
    slot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 3, maxCol: 3 };
    slot.opredId = "19";
    slot.definitionOptions = [
      { opredId: "19", text: "Кот", difficulty: null },
      { opredId: "20", text: "Другое значение", difficulty: null },
    ];
    const word = {
      id: "5",
      wordId: "10",
      fileName: "word.png",
      mimeType: "image/png",
      width: 512,
      height: 512,
      aspectRatio: 1,
      url: "/api/dictionary/word-images/5",
    };
    const definition = {
      ...word,
      id: "definition:7",
      opredId: "19",
      fileName: "meaning.png",
      url: "/api/dictionary/def/19/images/7",
    };
    const other = {
      ...definition,
      id: "definition:8",
      opredId: "20",
      fileName: "other.png",
      url: "/api/dictionary/def/20/images/8",
    };
    const uploaded = {
      ...definition,
      id: "definition:9",
      fileName: "uploaded.png",
      url: "/api/dictionary/def/19/images/9",
    };
    slot.availableImages = [word, definition, other];
    let library = [...slot.availableImages];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/dictionary/def/19/images" && init?.method === "POST") return jsonResponse({ image: uploaded });
      if (url === uploaded.url && init?.method === "DELETE") return jsonResponse({ success: true });
      if (url.includes("includeDefinitionImages=1")) return jsonResponse({ images: library });
      return jsonResponse({ available: false, rows: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const props = {
      onOpenChange: vi.fn(),
      reviewJobId: "job-scoped-images",
      reviewData: payload,
      definitionLimits: { maxPerCell: 30, maxPerHalfCell: 15 },
      loading: false,
      finalizing: false,
      error: null,
      onFinalize: vi.fn(),
      onRequestCandidates: vi.fn().mockResolvedValue([]),
    };
    const { baseElement, rerender } = render(<FillReviewDialog {...props} open />);

    const first = await screen.findByRole("group", { name: "scanwordsReviewImagesOfDefinition" });
    const second = screen.getByRole("group", { name: "scanwordsReviewImagesOfWord" });
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(first).getByAltText("meaning.png")).toBeInTheDocument();
    expect(within(second).getByAltText("word.png")).toBeInTheDocument();
    expect(screen.queryByAltText("other.png")).not.toBeInTheDocument();
    expect(screen.getAllByAltText("meaning.png")).toHaveLength(2);

    const input = baseElement.querySelector<HTMLInputElement>("input[type=file]");
    if (!input) throw new Error("Missing image upload input");
    const user = userEvent.setup();
    await user.upload(input, new File(["png"], "uploaded.png", { type: "image/png" }));
    await within(first).findByAltText("uploaded.png");
    const upload = fetchMock.mock.calls.find(
      ([url, init]) => url === "/api/dictionary/def/19/images" && init?.method === "POST",
    );
    expect((upload?.[1]?.body as FormData).get("targetWidth")).toBe("4");
    await user.click(within(first).getAllByRole("button", { name: "delete" })[0]);
    await waitFor(() => expect(screen.queryByAltText("uploaded.png")).not.toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledWith(uploaded.url, { method: "DELETE" });
    expect(screen.getAllByAltText("meaning.png")).toHaveLength(2);

    HTMLElement.prototype.scrollIntoView ??= vi.fn();
    screen.getByRole("combobox", { name: "scanwordsReviewChooseDefinition" }).focus();
    await user.keyboard("{Enter}");
    (await screen.findByRole("option", { name: /^Другое значение/ })).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getAllByAltText("other.png")).toHaveLength(2));
    expect(screen.queryByAltText("meaning.png")).not.toBeInTheDocument();

    rerender(<FillReviewDialog {...props} open={false} />);
    library = [word, definition];
    rerender(<FillReviewDialog {...props} open />);
    await waitFor(() => expect(screen.getAllByAltText("word.png")).toHaveLength(2));
    expect(screen.queryByAltText("other.png")).not.toBeInTheDocument();
  });

  it("prefetches the draft during review loading and restores text slots without requesting images", async () => {
    const draftUrl = "/api/scanwords/fill-review-draft?jobId=prefetch";
    const fetchMock = vi.fn(async (url: string) => {
      if (url !== draftUrl) throw new Error(`Unexpected fetch: ${url}`);
      return jsonResponse({
        available: true,
        rows: [
          {
            templateKey: "tpl-1",
            slotId: 1,
            baseWord: "КОТ",
            word: "КИТ",
            definition: "Морское млекопитающее",
            wordId: "99",
            opredId: "123",
          },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const props = {
      open: true,
      onOpenChange: vi.fn(),
      reviewJobId: "prefetch",
      definitionLimits: { maxPerCell: 30, maxPerHalfCell: 15 },
      templateSetup: null,
      finalizing: false,
      error: null,
      onFinalize: vi.fn(),
      onRequestCandidates: vi.fn(),
    };
    const { rerender } = render(<FillReviewDialog {...props} reviewData={null} loading />);
    expect(fetchMock).toHaveBeenCalledWith(draftUrl, expect.objectContaining({ method: "GET" }));
    expect(screen.getByText("loading")).toBeInTheDocument();

    rerender(<FillReviewDialog {...props} reviewData={makeReviewPayload()} loading={false} />);
    expect(await screen.findByText("Морское млекопитающее")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("only offers square images for a 4x4 area, ignoring a stale rectangular selection", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/scanwords/fill-review-draft?jobId=job-2" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ available: false, rows: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const payload = makeReviewPayload();
    const firstTemplate = payload.templates[0];
    const firstSlot = firstTemplate?.slots[0];
    if (!firstTemplate || !firstSlot) {
      throw new Error("Missing review slot fixture");
    }
    firstTemplate.slots[0] = {
      ...firstSlot,
      isPhotoDefinition: true,
      photoAreaBounds: { minRow: 0, minCol: 0, maxRow: 3, maxCol: 3 },
      availableImages: [
        {
          id: "img-1",
          wordId: "10",
          fileName: "cat.png",
          mimeType: "image/png",
          width: 500,
          height: 500,
          aspectRatio: 1,
          url: "/api/dictionary/word-images/img-1",
        },
        ...[
          { id: "portrait", width: 400, height: 500 },
          { id: "landscape", width: 500, height: 400 },
        ].map((image) => ({
          ...image,
          wordId: "10",
          fileName: `${image.id}.jpg`,
          mimeType: "image/jpeg",
          aspectRatio: image.width / image.height,
          url: `/api/dictionary/word-images/${image.id}`,
        })),
      ],
      selectedImageId: "portrait",
    };

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-2"
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Кот")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "scanwordsReviewImageUpload" })).toBeInTheDocument();
    expect(screen.getByText("Рекомендуемые разрешения: 500×500, 700×700, 1000×1000.")).toBeInTheDocument();
    expect(screen.getByText("scanwordsReviewImageChoose")).toBeInTheDocument();
    expect(screen.getAllByAltText("cat.png")).toHaveLength(2);
    expect(screen.queryByAltText("portrait.jpg")).not.toBeInTheDocument();
    expect(screen.queryByAltText("landscape.jpg")).not.toBeInTheDocument();
  });

  it("shows the exact aspect-ratio error for a rejected image upload", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (
        url === "/api/scanwords/fill-review-draft?jobId=job-image-ratio" &&
        (!init?.method || init.method === "GET")
      ) {
        return jsonResponse({ available: false, rows: [] });
      }
      if (url === "/api/dictionary/word/10/images" && init?.method === "POST") {
        return jsonResponse(
          {
            success: false,
            errorCode: "UPLOAD_IMAGE_BAD_RATIO",
            details: {
              imageWidth: 400,
              imageHeight: 500,
              targetWidth: 2,
              targetHeight: 1,
              tolerancePercent: 8,
            },
          },
          422,
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const payload = makeReviewPayload();
    const firstSlot = payload.templates[0]?.slots[0];
    if (!firstSlot) throw new Error("Missing review slot fixture");
    firstSlot.isPhotoDefinition = true;
    firstSlot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 0, maxCol: 1 };

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-image-ratio"
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Кот")).toBeInTheDocument());
    const input = document.querySelector('input[type="file"]');
    expect(input).toBeInstanceOf(HTMLInputElement);
    await userEvent.upload(input as HTMLInputElement, new File(["jpeg"], "city.jpg", { type: "image/jpeg" }));

    await waitFor(() => expect(screen.getByText("scanwordsImageBadRatio")).toBeInTheDocument());
  });

  it("renders a compact proofreading list and persists row bookmarks", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (
        url === "/api/scanwords/fill-review-draft?jobId=job-proofreading" &&
        (!init?.method || init.method === "GET")
      ) {
        return jsonResponse({ available: false, rows: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const payload = makeReviewPayload();
    const firstSlot = payload.templates[0]?.slots[0];
    if (!firstSlot) throw new Error("Missing review slot fixture");
    firstSlot.definitionOptions = [{ opredId: "101", text: "Кот", difficulty: 3 }];
    firstSlot.opredId = "101";
    firstSlot.isPhotoDefinition = true;
    firstSlot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 0, maxCol: 1 };
    firstSlot.availableImages = [
      {
        id: "img-proofreading",
        wordId: "10",
        fileName: "proofreading.png",
        mimeType: "image/png",
        width: 200,
        height: 100,
        aspectRatio: 2,
        url: "/api/dictionary/word-images/img-proofreading",
      },
    ];
    firstSlot.selectedImageId = "img-proofreading";

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-proofreading"
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Кот")).toBeInTheDocument());
    const proofreadingTab = screen.getByRole("button", { name: "scanwordsReviewTabProofreading" });
    await userEvent.click(proofreadingTab);

    expect(screen.queryByText("scanwordsReviewWordTemplate")).not.toBeInTheDocument();
    expect(screen.queryByText("scanwordsReviewDefinitionLen")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "scanwordsReviewImageUpload" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "new" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "addDefinition" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "editDefinition" })).toBeInTheDocument();
    expect(screen.getByText("difficultyFilterLabel 3")).toBeInTheDocument();
    expect(proofreadingTab.parentElement?.parentElement).toHaveClass("xl:sticky", "xl:top-0");
    expect(screen.queryByText("scanwordsReviewDescription")).not.toBeInTheDocument();
    expect(screen.getByText("word").closest("table")).toHaveClass("xl:sticky", "xl:top-10");

    await userEvent.click(screen.getByRole("button", { name: "scanwordsReviewAddBookmark" }));
    expect(screen.getByRole("button", { name: "scanwordsReviewRemoveBookmark" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await waitFor(
      () => {
        const raw = window.localStorage.getItem("scanwords:fillReviewDraft:job-proofreading");
        expect(raw).not.toBeNull();
        const draft = JSON.parse(raw ?? "{}") as { rows?: Array<{ bookmarked?: boolean }> };
        expect(draft.rows?.[0]?.bookmarked).toBe(true);
      },
      { timeout: 2000 },
    );
  });

  it("sorts template slots and copies only the selected template's words alphabetically", async () => {
    const user = userEvent.setup();
    const payload = makeProofreadingSortPayload();
    const [otherTemplate, selectedTemplate] = payload.templates;
    otherTemplate.order = 1;
    selectedTemplate.order = 0;
    selectedTemplate.slots[0].slotId = 10;
    selectedTemplate.slots[0].numberedClueEligible = true;
    selectedTemplate.slots.reverse();

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId={null}
        reviewData={payload}
        templateSetup={null}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn()}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    const table = within(await screen.findByRole("table"));
    expect(table.getAllByRole("columnheader")).toHaveLength(2);
    const getSlotOrder = () =>
      table
        .getAllByRole("row")
        .slice(1)
        .map((row) => {
          const cells = within(row).getAllByRole("cell");
          expect(cells).toHaveLength(2);
          return cells[0].textContent?.match(/^#(\d+)\s+·/u)?.[1];
        });

    const word = table.getByRole("button", { name: "word" });
    await user.click(word);
    expect(getSlotOrder()).toEqual(["10", "2"]);
    await user.click(word);
    expect(getSlotOrder()).toEqual(["2", "10"]);

    const definition = table.getByRole("button", { name: "definition" });
    await user.click(definition);
    expect(getSlotOrder()).toEqual(["2", "10"]);
    await user.click(definition);
    expect(getSlotOrder()).toEqual(["10", "2"]);

    const slot = table.getByRole("button", { name: "scanwordsReviewSlot" });
    expect(slot).toHaveTextContent(/^№$/u);
    await user.click(slot);
    expect(getSlotOrder()).toEqual(["2", "10"]);
    const copy = screen.getByRole("button", { name: "scanwordsReviewCopyTemplateWords" });
    expect(copy).toHaveTextContent(/^$/);
    await user.hover(copy);
    expect(await screen.findByRole("tooltip", { name: "scanwordsReviewCopyTemplateWords" })).toBeInTheDocument();
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe("БОР\r\n**ЯРК**");

    await user.click(slot);
    expect(getSlotOrder()).toEqual(["10", "2"]);
  });

  it("copies words that cannot use a numbered clue in bold in the HTML clipboard format", async ({
    onTestFinished,
  }) => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(private readonly data: Record<string, Blob>) {}

        get types() {
          return Object.keys(this.data);
        }

        async getType(type: string) {
          return this.data[type];
        }
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const payload = makeReviewPayload();
    const template = payload.templates[0];
    const slot = template.slots[0];
    template.slots = [
      { ...slot, word: "ЯРК", numberedClueEligible: false },
      { ...slot, slotId: 2, word: "КОТ", wordId: "11", numberedClue: 1 },
      { ...slot, slotId: 3, word: "ЛИС", wordId: null, numberedClueEligible: true },
      { ...slot, slotId: 4, word: "БОР", wordId: "12", numberedClueEligible: true },
    ];

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId={null}
        reviewData={payload}
        templateSetup={null}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "scanwordsReviewCopyTemplateWords" }));
    expect(await navigator.clipboard.readText()).toBe("БОР\r\nКОТ\r\n**ЛИС**\r\n**ЯРК**");
    const [item] = await navigator.clipboard.read();
    expect(item.types).toEqual(expect.arrayContaining(["text/plain", "text/html"]));
    const html = await item.getType("text/html");
    const markup = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(html);
    });
    expect(markup).toBe(
      "<div>БОР</div>\n<div>КОТ</div>\n<div><strong>ЛИС</strong></div>\n<div><strong>ЯРК</strong></div>",
    );
  });

  it.for(["unavailable", "denied"] as const)("copies both formats when clipboard access is %s", async (access, {
    onTestFinished,
  }) => {
    const user = userEvent.setup();
    const permissionError = new DOMException("Clipboard permission denied", "NotAllowedError");
    const write = vi.spyOn(navigator.clipboard, "write").mockRejectedValue(permissionError);
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(permissionError);
    const clipboardProperty = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const execCommandProperty = Object.getOwnPropertyDescriptor(document, "execCommand");
    const successToast = vi.spyOn(toast, "success");

    vi.stubGlobal("ClipboardItem", class {});
    if (access === "unavailable") {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    }

    const copied = new Map<string, string>();
    const execCommand = vi.fn((command: string) => {
      const target = document.activeElement;
      if (command !== "copy" || !(target instanceof HTMLTextAreaElement)) return false;
      const event = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { setData: (type: string, data: string) => copied.set(type, data) },
      });
      return !target.dispatchEvent(event);
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    onTestFinished(() => {
      if (clipboardProperty) Object.defineProperty(navigator, "clipboard", clipboardProperty);
      if (execCommandProperty) Object.defineProperty(document, "execCommand", execCommandProperty);
      else Reflect.deleteProperty(document, "execCommand");
      write.mockRestore();
      writeText.mockRestore();
      successToast.mockRestore();
      vi.unstubAllGlobals();
    });

    const payload = makeReviewPayload();
    const template = payload.templates[0];
    template.slots.push({ ...template.slots[0], slotId: 2, word: "БОР", numberedClueEligible: true });

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId={null}
        reviewData={payload}
        templateSetup={null}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn()}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "scanwordsReviewCopyTemplateWords" }));

    expect(write).toHaveBeenCalledTimes(access === "denied" ? 1 : 0);
    expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    expect(copied.get("text/plain")).toBe("БОР\r\n**КОТ**");
    expect(copied.get("text/html")).toBe("<div>БОР</div>\n<div><strong>КОТ</strong></div>");
    expect(document.querySelector("textarea")).not.toBeInTheDocument();
    expect(successToast).toHaveBeenCalledWith("scanwordsReviewTemplateWordsCopied");
  });

  it("sorts the all-rows list by template number alone or together with a selected text field", async () => {
    const user = userEvent.setup();
    const payload = makeProofreadingSortPayload();
    const [source, lowestNumberTemplate] = payload.templates;
    const makeSlot = (slotId: number, word: string, definition: string) => ({
      ...source.slots[0],
      slotId,
      word,
      definition,
      definitionOptions: [{ opredId: null, text: definition, difficulty: null }],
    });
    lowestNumberTemplate.slots = [makeSlot(1, "КИТ", "К"), makeSlot(2, "БОР", "Я"), makeSlot(3, "ЯРК", "А")];
    payload.templates.push({
      ...source,
      key: "tpl-10",
      name: "10",
      sourceName: "10.fsh",
      order: 2,
      slots: [makeSlot(1, "ЛЕС", "0"), makeSlot(2, "ЭХО", "Ю")],
    });

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId={null}
        reviewData={payload}
        templateSetup={null}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn()}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    const expectFirstWord = (word: string) =>
      expect(
        screen.getByText((_, element) => element?.classList.contains("font-sans") && element.textContent === word),
      ).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "scanwordsReviewTabAll" }));
    const numberSort = screen.getByRole("button", { name: "scanwordsReviewSortByTemplateNumber" });
    const wordSort = screen.getByRole("button", { name: "word" });
    const definitionSort = screen.getByRole("button", { name: "definition" });
    expect(numberSort).toHaveTextContent(/^scanwordsReviewTemplateNumber$/u);
    expectFirstWord("АИР");

    await user.click(definitionSort);
    expectFirstWord("ЛЕС");
    await user.click(numberSort);
    expectFirstWord("КИТ");

    await user.click(wordSort);
    expectFirstWord("БОР");
    await user.click(wordSort);
    expectFirstWord("ЯРК");
    await user.click(wordSort);
    expectFirstWord("КИТ");

    await user.click(definitionSort);
    expectFirstWord("ЯРК");
    await user.click(definitionSort);
    expectFirstWord("БОР");
    await user.click(numberSort);
    expectFirstWord("ЭХО");
    await user.click(definitionSort);
    expectFirstWord("ЛЕС");
    await user.click(numberSort);
    expectFirstWord("ЛЕС");
    await user.click(wordSort);
    expectFirstWord("АИР");
  });

  it("shows filtered results at the top of the all-rows list while preserving template order", async () => {
    const user = userEvent.setup();
    const payload = makeProofreadingSortPayload();
    const [template8, template2] = payload.templates;
    const [plainSlot, photoSlot] = template2.slots;
    template8.slots[0].definition = "Общее определение";
    photoSlot.definition = "Общее определение";
    photoSlot.isPhotoDefinition = true;
    photoSlot.photoAreaBounds = { minRow: 0, minCol: 0, maxRow: 0, maxCol: 1 };
    photoSlot.availableImages = [
      {
        id: "photo",
        wordId: "10",
        fileName: "forest.png",
        mimeType: "image/png",
        width: 200,
        height: 100,
        aspectRatio: 2,
        url: "/api/dictionary/word-images/photo",
      },
    ];
    photoSlot.selectedImageId = "photo";
    template2.slots.push({ ...plainSlot, slotId: 3, word: "КИТ", definition: "", definitionOptions: [] });

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId={null}
        reviewData={payload}
        templateSetup={null}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "scanwordsReviewTabAll" }));
    const dialog = screen.getByRole("dialog", { name: "scanwordsReviewTitle" });
    const errorsPanel = dialog.querySelector<HTMLDetailsElement>("details");
    const errorsSummary = errorsPanel?.querySelector("summary");
    if (!errorsPanel || !errorsSummary) throw new Error("Missing validation summary");

    const expectShown = (shown: number) => {
      const count = within(dialog).getByText(`Показано: ${shown} из 4`);
      const header = within(dialog).getAllByRole("table")[0];
      expect(count.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    };
    const expectFirstWord = (word: string) =>
      expect(
        within(dialog).getByText(
          (_, element) => element?.classList.contains("font-sans") && element.textContent === word,
        ),
      ).toBeInTheDocument();

    expect(errorsPanel).not.toHaveAttribute("open");
    expectShown(4);
    expectFirstWord("АИР");
    expect(within(dialog).getByText("Показать только дубли (2)")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "scanwordsReviewSortByTemplateNumber" }));
    expectFirstWord("БОР");
    await user.click(errorsSummary);
    expect(errorsPanel).toHaveAttribute("open");
    dialog.scrollTop = 600;

    const photo = within(dialog).getByRole("checkbox", { name: "scanwordsReviewShowPhotoOnlyAria" });
    await user.click(photo);
    expect(photo).toBeChecked();
    expect(errorsPanel).not.toHaveAttribute("open");
    expect(dialog.scrollTop).toBe(0);
    expectShown(1);
    expectFirstWord("ЯРК");

    const duplicates = within(dialog).getByRole("checkbox", { name: "scanwordsReviewShowDuplicatesOnlyAria" });
    await user.click(duplicates);
    expectShown(1);
    await user.click(photo);
    expectShown(2);
    expectFirstWord("ЯРК");

    await user.click(duplicates);
    await user.click(within(dialog).getByRole("checkbox", { name: "scanwordsReviewShowErrorsOnlyAria" }));
    expectShown(3);
    expectFirstWord("ЯРК");
    await user.type(within(dialog).getByRole("textbox", { name: "scanwordsReviewSearchAria" }), "кит");
    expectShown(1);
    expectFirstWord("КИТ");
  });

  it("groups proofreading rows by template number without changing the default order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (
          url === "/api/scanwords/fill-review-draft?jobId=job-proofreading-sort" &&
          (!init?.method || init.method === "GET")
        ) {
          return jsonResponse({ available: false, rows: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-proofreading-sort"
        reviewData={makeProofreadingSortPayload()}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    const renderedWord = (word: string) =>
      screen.getByText((_, element) => element?.classList.contains("font-sans") && element.textContent === word);

    await waitFor(() => expect(renderedWord("АИР")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "scanwordsReviewTabProofreading" }));

    const groupByTemplateCheckbox = screen.getByRole("checkbox", { name: "scanwordsReviewGroupByTemplateAria" });
    expect(groupByTemplateCheckbox.closest("th")).toHaveTextContent("scanwordsReviewTemplateNumber");
    expect(renderedWord("АИР").closest("tr")?.textContent).toContain("8");

    await userEvent.click(groupByTemplateCheckbox);
    expect(groupByTemplateCheckbox).toHaveAttribute("data-state", "checked");
    expect(groupByTemplateCheckbox.querySelector("svg")).toBeInTheDocument();
    await waitFor(() => expect(renderedWord("БОР")).toBeInTheDocument());
    expect(renderedWord("БОР").closest("tr")?.textContent).toContain("2");

    await userEvent.click(screen.getByRole("button", { name: "definition" }));
    await waitFor(() => expect(renderedWord("ЯРК")).toBeInTheDocument());
  });

  it("cycles through bookmarks in the current list order", async () => {
    window.localStorage.setItem(
      "scanwords:fillReviewDraft:job-bookmark-navigation",
      JSON.stringify({
        version: 2,
        rows: [
          {
            templateKey: "tpl-shared",
            slotId: 1,
            word: "АС",
            definition: "Якорный кластер",
            wordId: "11",
            opredId: null,
            imageId: "img-anchor",
            bookmarked: true,
          },
          {
            templateKey: "tpl-shared",
            slotId: 2,
            word: "БД",
            definition: "Хвост",
            wordId: "12",
            opredId: null,
            imageId: null,
            bookmarked: true,
          },
        ],
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (
          url === "/api/scanwords/fill-review-draft?jobId=job-bookmark-navigation" &&
          (!init?.method || init.method === "GET")
        ) {
          return jsonResponse({ available: false, rows: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-bookmark-navigation"
        reviewData={makeSharedClusterReviewPayload()}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Якорный кластер")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "scanwordsReviewTabProofreading" }));
    const navigateButton = screen.getByRole("button", { name: "scanwordsReviewGoToBookmark" });

    await userEvent.click(navigateButton);
    await userEvent.click(navigateButton);
    await userEvent.click(navigateButton);

    expect(virtuosoScrollToIndexMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ index: 0, align: "center" }),
    );
    expect(virtuosoScrollToIndexMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ index: 1, align: "center" }),
    );
    expect(virtuosoScrollToIndexMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ index: 0, align: "center" }),
    );
  });

  it("does not block finalize on a non-photo tail slot without image", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/scanwords/fill-review-draft?jobId=job-tail" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ available: false, rows: [] });
      }
      if (url === "/api/scanwords/fill-review-draft?jobId=job-tail" && init?.method === "DELETE") {
        return jsonResponse({ available: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const onFinalize = vi.fn().mockResolvedValue(undefined);
    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-tail"
        reviewData={makeSharedClusterReviewPayload()}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={onFinalize}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Якорный кластер")).toBeInTheDocument());
    const finalizeButtons = screen.getAllByRole("button", { name: "scanwordsReviewFinalize" });
    await userEvent.click(finalizeButtons[finalizeButtons.length - 1]);

    await waitFor(() => expect(onFinalize).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("scanwordsReviewFinalizeConfirmTitle")).not.toBeInTheDocument();
  });

  it("ignores stale photo flag on a tail slot when its clue area is a single cell", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/scanwords/fill-review-draft?jobId=job-stale-tail" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ available: false, rows: [] });
      }
      if (url === "/api/scanwords/fill-review-draft?jobId=job-stale-tail" && init?.method === "DELETE") {
        return jsonResponse({ available: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const payload = makeSharedClusterReviewPayload();
    const firstTemplate = payload.templates[0];
    const tailSlot = firstTemplate?.slots[1];
    if (!firstTemplate || !tailSlot) throw new Error("Missing tail slot fixture");
    firstTemplate.slots[1] = {
      ...tailSlot,
      isPhotoDefinition: true,
      photoAreaBounds: { minRow: 0, minCol: 0, maxRow: 3, maxCol: 4 },
    };

    const onFinalize = vi.fn().mockResolvedValue(undefined);
    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-stale-tail"
        reviewData={payload}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={onFinalize}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Якорный кластер")).toBeInTheDocument());
    expect(screen.queryByText("scanwordsReviewImageWordRequired")).not.toBeInTheDocument();

    const finalizeButtons = screen.getAllByRole("button", { name: "scanwordsReviewFinalize" });
    await userEvent.click(finalizeButtons[finalizeButtons.length - 1]);

    await waitFor(() => expect(onFinalize).toHaveBeenCalledTimes(1));
  });

  it("allows typing into nested add-definition modal opened from fill review", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/scanwords/fill-review-draft?jobId=job-3" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ available: false, rows: [] });
      }
      if (url === "/api/dictionary/word/10") {
        return jsonResponse({
          opred_v: [{ id: "101", text_opr: "Старое определение" }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <FillReviewDialog
        open
        onOpenChange={vi.fn()}
        reviewJobId="job-3"
        reviewData={makeReviewPayload()}
        definitionLimits={{ maxPerCell: 30, maxPerHalfCell: 15 }}
        loading={false}
        finalizing={false}
        error={null}
        onFinalize={vi.fn().mockResolvedValue(undefined)}
        onRequestCandidates={vi.fn().mockResolvedValue([])}
      />,
    );

    await waitFor(() => expect(screen.getByText("Кот")).toBeInTheDocument());

    const openButtons = screen.getAllByRole("button", { name: "addDefinition" });
    await userEvent.click(openButtons[0]);

    const input = await screen.findByLabelText("definition");
    await userEvent.click(input);
    await userEvent.type(input, "Новое определение");

    expect(input).toHaveValue("Новое определение");
  });

  it("still allows typing in standalone add-definition modal", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/dictionary/word/10") {
        return jsonResponse({
          opred_v: [{ id: "101", text_opr: "Старое определение" }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AddDefinitionModal wordId="10" open onOpenChange={vi.fn()} wordText="КОТ" existing={[]} />);

    const input = await screen.findByLabelText("definition");
    await userEvent.click(input);
    await userEvent.type(input, "Самостоятельное определение");

    expect(input).toHaveValue("Самостоятельное определение");
  });
});
