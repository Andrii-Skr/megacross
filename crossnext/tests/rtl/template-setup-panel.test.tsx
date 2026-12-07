import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeTemplateSetupPayload,
  type TemplateSetupPreviewTemplate,
  type TemplateSetupTemplate,
} from "@/components/scanwords/workspace/model";
import { TemplateSetupPanel } from "@/components/scanwords/workspace/TemplateSetupPanel";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/image", () => ({
  default: () => <span data-testid="next-image" />,
}));

vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children, className }: { children: ReactNode; className?: string }) => (
    <div role="dialog" className={className}>
      {children}
    </div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

function renderPanel(props: Omit<ComponentProps<typeof TemplateSetupPanel>, "onNumberedCluesChange">) {
  return render(<TemplateSetupPanel onNumberedCluesChange={vi.fn()} {...props} />);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        items: [],
        nextCursor: null,
        images: [],
      }),
    })),
  );
});

function makeTemplate(): TemplateSetupPreviewTemplate {
  return {
    key: "tpl-1",
    name: "8",
    sourceName: "8.fsh",
    order: 0,
    grid: {
      rows: 6,
      cols: 6,
      data: ["******", "******", "******", "******", "******", "******"],
      marker: "000000",
      codes: Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => 1)),
    },
    slots: [
      {
        slotId: 1,
        r: 0,
        c: 0,
        dir: "right",
        len: 6,
        cells: [
          [0, 0],
          [0, 1],
          [0, 2],
          [0, 3],
          [0, 4],
          [0, 5],
        ],
        startNumber: 1,
        isPhotoDefinition: false,
        photoAreaBounds: null,
      },
      {
        slotId: 4,
        r: 0,
        c: 5,
        dir: "down",
        len: 6,
        cells: [
          [0, 5],
          [1, 5],
          [2, 5],
          [3, 5],
          [4, 5],
          [5, 5],
        ],
        startNumber: 4,
        isPhotoDefinition: true,
        photoAreaBounds: { minRow: 0, minCol: 0, maxRow: 2, maxCol: 2 },
      },
    ],
    startPositions: [
      { number: 1, r: 0, c: 0, dir: "right", slotId: 1 },
      { number: 4, r: 0, c: 5, dir: "down", slotId: 4 },
    ],
    cells: [{ row: 0, col: 5, isIntersection: true, slotIds: [1, 4] }],
    arrows: [],
    setup: null,
  };
}

describe("TemplateSetupPanel", () => {
  it("renders inferred and explicit cutouts as transparent cells", () => {
    const template = makeTemplate();
    const data = [...template.grid.data];
    data[4] = "#%#***";

    renderPanel({
      active: true,
      loading: false,
      error: null,
      dictionaryFilter: null,
      dictionaryLanguage: "ru",
      dictionaryReady: false,
      templates: [{ ...template, grid: { ...template.grid, data }, cutoutCells: [[4, 0]] }],
      templateMap: new Map(),
      onKeywordChange: vi.fn(),
      onFixedSlotChange: vi.fn(),
      onFixedSlotClear: vi.fn(),
    });

    expect(screen.getByTitle("5:1")).toHaveClass("border-transparent", "bg-transparent");
    expect(screen.getByTitle("5:2")).toHaveClass("border-transparent", "bg-transparent");
    expect(screen.getByTitle("5:3")).toHaveClass("bg-slate-700");
  });

  it("selects numbered words with the keyboard and restores them when the mode is reopened", async () => {
    const user = userEvent.setup();
    const template = { ...makeTemplate(), numberedClueLengths: [3] };
    const onSave = vi.fn();
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ items: [{ id: "10", word_text: "КОТ" }] }),
    } as Response);

    function Panel({ initial }: { initial?: TemplateSetupTemplate }) {
      const [settings, setSettings] = useState(initial);
      return (
        <TemplateSetupPanel
          active
          loading={false}
          error={null}
          dictionaryFilter={{ language: "ru", scope: "def", query: "животное", difficultyMin: 2 }}
          dictionaryLanguage="ru"
          dictionaryReady
          templates={[template]}
          templateMap={new Map(settings ? [[template.key, settings]] : [])}
          onKeywordChange={vi.fn()}
          onFixedSlotChange={vi.fn()}
          onFixedSlotClear={vi.fn()}
          onNumberedCluesChange={(templateKey, numberedClues) => {
            const payload = normalizeTemplateSetupPayload({
              version: 1,
              templates: [{ templateKey, keyword: null, fixedSlots: [], numberedClues }],
            });
            onSave(JSON.stringify(payload));
            setSettings(payload?.templates[0]);
          }}
        />
      );
    }

    const panel = render(<Panel />);
    const checkbox = screen.getByRole("checkbox", { name: "1-8" });
    await user.click(checkbox);
    const inputs = screen.getAllByRole("combobox", { name: "scanwordsNumberedClueWord" });
    expect(inputs).toHaveLength(8);
    expect(screen.getByText("scanwordsNumberedClueMissing")).toBeVisible();
    await user.type(inputs[0], "ко");
    expect(await screen.findByRole("option", { name: "КОТ" })).toBeVisible();
    const request = new URL(String(vi.mocked(fetch).mock.calls.at(-1)?.[0]), "http://localhost");
    expect(request.searchParams.get("wordPrefix")).toBe("ко");
    expect(request.searchParams.get("q")).toBe("животное");
    expect(request.searchParams.get("scope")).toBe("def");
    expect(request.searchParams.get("difficultyMin")).toBe("2");
    expect(request.searchParams.getAll("wordLength")).toEqual(["3"]);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(inputs[0]).toHaveValue("КОТ");
    await user.type(inputs[1], "ко");
    expect(await screen.findByText("scanwordsNumberedClueNoWords")).toBeVisible();
    await user.click(checkbox);
    expect(screen.queryByRole("combobox", { name: "scanwordsNumberedClueWord" })).not.toBeInTheDocument();

    const stored = JSON.parse(onSave.mock.lastCall?.[0]).templates[0] as TemplateSetupTemplate;
    expect(stored.numberedClues).toEqual({ enabled: false, words: [{ number: 1, wordId: "10", word: "КОТ" }] });
    panel.unmount();
    render(<Panel initial={stored} />);
    await user.click(screen.getByRole("checkbox", { name: "1-8" }));
    expect(screen.getAllByRole("combobox", { name: "scanwordsNumberedClueWord" })[0]).toHaveValue("КОТ");
  });

  it("keeps the template list position while updating the independently scrollable preview", () => {
    const templates = Array.from({ length: 100 }, (_, index) => ({
      ...makeTemplate(),
      key: `tpl-${index + 1}`,
      sourceName: `${index + 1}.fsh`,
      order: index,
    }));

    renderPanel({
      active: true,
      loading: false,
      error: null,
      dictionaryFilter: null,
      dictionaryLanguage: "ru",
      dictionaryReady: true,
      templates,
      templateMap: new Map(),
      onKeywordChange: vi.fn(),
      onFixedSlotChange: vi.fn(),
      onFixedSlotClear: vi.fn(),
    });

    const list = document.querySelector('[data-slot="template-setup-template-list"]') as HTMLElement;
    const preview = document.querySelector('[data-slot="template-setup-preview-scroll"]') as HTMLElement;
    expect(list).toHaveClass("lg:overflow-y-auto", "lg:overscroll-contain");
    expect(preview).toHaveClass("lg:overflow-y-auto", "lg:overscroll-contain");
    expect(list).not.toHaveClass("overflow-y-auto");
    expect(preview).not.toHaveClass("overflow-y-auto");

    list.scrollTop = 500;
    fireEvent.click(within(list).getByRole("button", { name: "100.fsh" }));
    expect(within(preview).getByText("100.fsh")).toBeInTheDocument();
    expect(list.scrollTop).toBe(500);

    fireEvent.click(within(list).getByRole("button", { name: "1.fsh" }));
    expect(within(preview).getByText("1.fsh")).toBeInTheDocument();
    expect(list.scrollTop).toBe(500);
  });

  it("opens the photo slot from its image area while keeping start-cell clicks unchanged", () => {
    const template = makeTemplate();

    renderPanel({
      active: true,
      loading: false,
      error: null,
      dictionaryFilter: null,
      dictionaryLanguage: "ru",
      dictionaryReady: false,
      templates: [template],
      templateMap: new Map(),
      onKeywordChange: vi.fn(),
      onFixedSlotChange: vi.fn(),
      onFixedSlotClear: vi.fn(),
    });

    const startCell = screen.getByTitle("1:1");
    expect(within(startCell).getByRole("button", { name: /Открыть 1\. → 6/i })).toBeInTheDocument();
    expect(
      within(startCell).queryByRole("button", { name: "scanwordsTemplateSetupOpenPhotoArea" }),
    ).not.toBeInTheDocument();

    const photoAreaCell = screen.getByTitle("2:2");
    const photoAreaButton = within(photoAreaCell).getByRole("button", {
      name: "scanwordsTemplateSetupOpenPhotoArea",
    });
    fireEvent.mouseEnter(photoAreaButton);
    expect(document.querySelectorAll('[data-photo-area-highlighted="true"]')).toHaveLength(9);
    expect(startCell).toHaveAttribute("data-photo-area-highlighted", "true");

    fireEvent.mouseLeave(photoAreaButton);
    expect(document.querySelectorAll('[data-photo-area-highlighted="true"]')).toHaveLength(0);

    fireEvent.click(photoAreaButton);

    expect(screen.getByRole("dialog")).toHaveTextContent("Слот 4. ↓ 6");
  });

  it("keeps the current slot word visible while editing that same slot", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [{ id: "word-1", word_text: "РАЗБЕГ" }],
        nextCursor: null,
      }),
    } as Response);

    const template = makeTemplate();
    const templateSetup: TemplateSetupTemplate = {
      templateKey: "tpl-1",
      keyword: null,
      fixedSlots: [{ slotId: 1, wordId: "word-1", word: "РАЗБЕГ" }],
    };

    renderPanel({
      active: true,
      loading: false,
      error: null,
      dictionaryFilter: null,
      dictionaryLanguage: "ru",
      dictionaryReady: true,
      templates: [template],
      templateMap: new Map([["tpl-1", templateSetup]]),
      onKeywordChange: vi.fn(),
      onFixedSlotChange: vi.fn(),
      onFixedSlotClear: vi.fn(),
    });

    fireEvent.click(screen.getByRole("button", { name: /Открыть 1\. → 6/i }));
    const dialog = screen.getByRole("dialog");

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "РАЗБЕГ" })).toBeInTheDocument());
    fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
  });

  it("shows photo requirements and replaces an incompatible saved image with a compatible one", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/dictionary/word/word-photo/images")) {
        return {
          ok: true,
          json: async () => ({
            images: [
              {
                id: "bad-image",
                wordId: "word-photo",
                fileName: "bad.png",
                mimeType: "image/png",
                width: 700,
                height: 350,
                aspectRatio: 2,
                url: "/api/dictionary/word-images/bad-image",
              },
              {
                id: "good-image",
                wordId: "word-photo",
                fileName: "good.png",
                mimeType: "image/png",
                width: 510,
                height: 500,
                aspectRatio: 1.02,
                url: "/api/dictionary/word-images/good-image",
              },
            ],
          }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({ items: [], nextCursor: null }),
      } as Response;
    });

    const template = makeTemplate();
    const onFixedSlotChange = vi.fn();
    renderPanel({
      active: true,
      loading: false,
      error: null,
      dictionaryFilter: null,
      dictionaryLanguage: "ru",
      dictionaryReady: true,
      templates: [template],
      templateMap: new Map([
        [
          "tpl-1",
          {
            templateKey: "tpl-1",
            keyword: null,
            fixedSlots: [
              {
                slotId: 4,
                wordId: "word-photo",
                word: "ГОРОДА",
                imageId: "bad-image",
              },
            ],
          },
        ],
      ]),
      onKeywordChange: vi.fn(),
      onFixedSlotChange,
      onFixedSlotClear: vi.fn(),
    });

    fireEvent.click(screen.getByRole("button", { name: /Открыть 4\. ↓ 6/i }));
    const dialog = screen.getByRole("dialog");

    expect(dialog).toHaveClass("max-h-[calc(100dvh-2rem)]", "overflow-hidden");
    expect(dialog.querySelector('[data-slot="template-setup-slot-scroll"]')).toHaveClass("min-h-0", "overflow-y-auto");
    expect(within(dialog).getByText("scanwordsTemplateSetupImageRequirements")).toBeInTheDocument();
    expect(within(dialog).getByText("scanwordsTemplateSetupImageRecommended")).toBeInTheDocument();

    await waitFor(() => {
      expect(onFixedSlotChange).toHaveBeenCalledWith(
        "tpl-1",
        expect.objectContaining({ slotId: 4, imageId: "good-image" }),
      );
    });

    const incompatibleImageButton = within(dialog).getByRole("button", {
      name: /bad\.png.*scanwordsTemplateSetupImageIncompatible/i,
    });
    expect(incompatibleImageButton).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: /good\.png/i })).toBeEnabled();
  });
});
