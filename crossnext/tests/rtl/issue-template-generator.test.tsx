import type { IssueGenerationRequest, IssueTemplate } from "@megacross/cross-format/issue-templates";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createIssueAction } from "@/app/actions/scanwords";
import { IssueImportForm } from "@/components/template-generator/IssueImportForm";
import { IssueTemplateGeneratorClient } from "@/components/template-generator/IssueTemplateGeneratorClient";
import { newIssuePage } from "@/components/template-generator/issueEditorModel";
import type { IssueJob, IssueResult } from "@/components/template-generator/useIssueGeneration";
import messages from "@/messages/en.json";
import russianMessages from "@/messages/ru.json";
import ukrainianMessages from "@/messages/uk.json";

vi.mock("@/app/actions/scanwords", () => ({ createIssueAction: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

class IssueEvents {
  static current: IssueEvents | undefined;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  close = vi.fn();

  constructor(public url: string) {
    IssueEvents.current = this;
  }

  send(job: IssueJob) {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(job) }));
  }
}

const api = "/api/template-generator";
const templateName = "Weekend edition";

function jobFor(parameters: IssueGenerationRequest): IssueJob {
  return {
    id: "42",
    kind: "issue",
    status: "running",
    phase: "running",
    progress: 0,
    requestedCount: 2,
    acceptedCount: 0,
    attempts: 0,
    seed: "test",
    error: null,
    parameters,
    pages: parameters.layout.pages.map(({ pageFrom, pageTo, mode }) => ({
      pageKey: pageFrom === pageTo ? String(pageFrom) : `${pageFrom}-${pageTo}`,
      pageFrom,
      pageTo,
      status: mode === "skip" ? "skipped" : "running",
      attempts: 0,
      error: null,
    })),
  };
}

function resultsFor(job: IssueJob): IssueResult[] {
  return job.parameters.layout.pages
    .filter(({ mode }) => mode !== "skip")
    .map(({ rows, cols, pictures, pageFrom, pageTo }, index) => ({
      id: String(index + 1),
      ordinal: index + 1,
      jobId: job.id,
      pageKey: pageFrom === pageTo ? String(pageFrom) : `${pageFrom}-${pageTo}`,
      pageFrom,
      pageTo,
      source: false,
      grid: {
        rows,
        cols,
        data: Array.from({ length: rows }, () => "*".repeat(cols)),
        codes: Array.from({ length: rows }, () => Array<number>(cols).fill(1)),
      },
      metrics: {
        pictureBounds: pictures,
        slotCount: 0,
        intersections: 0,
        averageIntersections: 0,
        lengthDistribution: {},
        cutoutOrientation: "none",
        dictionaryVerified: true,
      },
    }));
}

function changeNumber(label: string, value: number) {
  const input = screen.getByRole("spinbutton", { name: label });
  fireEvent.change(input, { target: { value: String(value) } });
  fireEvent.blur(input);
}

function openSelect(trigger: HTMLElement) {
  fireEvent.click(trigger);
  return within(screen.getByRole("listbox"));
}

function selectOption(label: string, option: string) {
  fireEvent.click(openSelect(screen.getByRole("combobox", { name: label })).getByRole("option", { name: option }));
}

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  IssueEvents.current = undefined;
  vi.mocked(createIssueAction).mockReset();
  vi.mocked(toast.error).mockClear();
  vi.unstubAllGlobals();
});

it("edits, saves, reopens and generates a whole issue through the editor", async () => {
  let savedLayout: IssueTemplate | undefined;
  let runningJob: IssueJob | undefined;
  const submissions: Array<{ endpoint: string; request: IssueGenerationRequest }> = [];
  const fetchMock = vi.fn(async (endpoint: string, options?: RequestInit) => {
    const post = options?.method === "POST";
    if (endpoint === `${api}/issue-templates` && post) {
      const body = JSON.parse(String(options.body)) as { name: string; layout: IssueTemplate };
      expect(body.name).toBe(templateName);
      savedLayout = body.layout;
      return Response.json({ id: "template-1", name: body.name, layout: savedLayout });
    }
    if (endpoint === `${api}/issue-templates`) {
      return Response.json({
        items: [{ id: "template-1", name: templateName, pageCount: savedLayout?.pageCount, updatedAt: "2026-12-05" }],
      });
    }
    if (endpoint === `${api}/issue-templates/template-1`) {
      return Response.json({ id: "template-1", name: templateName, layout: savedLayout });
    }
    if (endpoint === `${api}/issue-jobs` && !post) return Response.json(null);
    if (endpoint === `${api}/issue-jobs/preflight` || endpoint === `${api}/issue-jobs`) {
      const request = JSON.parse(String(options?.body)) as IssueGenerationRequest;
      submissions.push({ endpoint, request });
      if (endpoint.endsWith("/preflight")) return Response.json({ pages: [] });
      runningJob = jobFor(request);
      return Response.json(runningJob);
    }
    if (endpoint === `${api}/jobs/42/results?pageSize=50&page=1` && runningJob) {
      const items = resultsFor(runningJob);
      return Response.json({ items, total: items.length });
    }
    throw new Error(`Unexpected request ${endpoint}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", IssueEvents);

  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <IssueTemplateGeneratorClient filters={[{ id: "7", name: "Weekend lexicon" }]} editions={[]} />
    </NextIntlClientProvider>,
  );

  const choices = within(screen.getByRole("dialog", { name: "How to create the issue" }));
  expect(choices.getByRole("button", { name: /^Build from FSH examples/ })).toBeInTheDocument();
  expect(choices.getByRole("button", { name: /^Open a saved template/ })).toBeInTheDocument();
  fireEvent.click(choices.getByRole("button", { name: /^Create manually/ }));
  changeNumber("Pages", 2);
  fireEvent.click(screen.getByRole("button", { name: "Open editor" }));
  await screen.findByRole("heading", { name: "Page 1" });

  const pageList = within(screen.getByRole("navigation", { name: "Pages" }));
  const firstPage = pageList.getByRole("button", { name: "1" });
  changeNumber("Columns", 12);
  changeNumber("Rows", 14);
  fireEvent.click(screen.getByRole("button", { name: "Cutout" }));
  expect(firstPage).toHaveAccessibleName("1 Cutouts: 1");
  fireEvent.click(screen.getByRole("button", { name: "Photo" }));
  expect(firstPage).toHaveAccessibleName("1 Cutouts: 1 Photos: 1");
  const photo = screen.getByRole("button", { name: /^Photo 1/ });
  fireEvent.keyDown(photo, { key: "ArrowLeft" });
  expect(toast.error).toHaveBeenCalledWith(messages.issueTemplateGenerator.problem.overlap);
  expect(screen.queryByText(messages.issueTemplateGenerator.problem.overlap)).not.toBeInTheDocument();
  fireEvent.keyDown(photo, { key: "ArrowDown" });
  expect(toast.error).toHaveBeenCalledTimes(1);
  const blockedPhotoRow =
    "The two-cell strip above photo 1 along the grid edge leaves too few word starts for the clues. Move the photo or change the gap.";
  fireEvent.keyDown(photo, { key: "ArrowDown" });
  expect(toast.error).toHaveBeenLastCalledWith(blockedPhotoRow);
  expect(screen.getByRole("spinbutton", { name: "Row" })).toHaveValue(2);
  changeNumber("Row", 3);
  expect(toast.error).toHaveBeenNthCalledWith(3, blockedPhotoRow);
  expect(screen.getByRole("spinbutton", { name: "Row" })).toHaveValue(2);
  changeNumber("Width", 5);

  fireEvent.click(pageList.getByRole("button", { name: "2" }));
  selectOption("Page action", "Skip page");
  expect(pageList.getByRole("button", { name: "2 Skipped" })).toBeInTheDocument();
  fireEvent.click(pageList.getByRole("button", { name: "Add page" }));
  const add = within(screen.getByRole("dialog", { name: "Add a page" }));
  expect(add.getByRole("spinbutton", { name: "Page number" })).toHaveValue(3);
  fireEvent.click(add.getByRole("checkbox", { name: "Add as a spread" }));
  fireEvent.click(add.getByRole("button", { name: "Add page" }));
  await screen.findByRole("heading", { name: "Spread 3-4" });
  selectOption("Puzzle type", "Classic crossword");

  fireEvent.click(screen.getByRole("button", { name: "Save as template" }));
  const save = within(screen.getByRole("dialog", { name: "Save issue template" }));
  fireEvent.change(save.getByRole("textbox", { name: "Template name" }), { target: { value: templateName } });
  fireEvent.click(save.getByRole("button", { name: "Save as template" }));
  expect(await screen.findByText("Template “Weekend edition” saved.")).toBeInTheDocument();
  expect(savedLayout).toMatchObject({
    pageCount: 4,
    pages: [
      {
        pageFrom: 1,
        rows: 14,
        cols: 12,
        cutouts: [{ row: 0, col: 0, width: 3, height: 3 }],
        pictures: [{ row: 1, col: 3, width: 5, height: 4 }],
      },
      { pageFrom: 2, mode: "skip" },
      { pageFrom: 3, pageTo: 4, puzzleType: "crossword" },
    ],
  });

  fireEvent.click(screen.getByRole("button", { name: "New issue" }));
  fireEvent.click(screen.getByRole("button", { name: /^Open a saved template/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Weekend edition/ }));
  await screen.findByRole("heading", { name: "Page 1" });
  expect(screen.getByRole("spinbutton", { name: "Rows" })).toHaveValue(14);
  expect(screen.getByRole("button", { name: /^Photo 1/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "2 Skipped" })).toBeInTheDocument();

  selectOption("Dictionary", "Weekend lexicon");
  selectOption("Generation mode", "Standard");
  fireEvent.click(screen.getByRole("button", { name: "Generate issue" }));
  await screen.findByText("Ready: 0 of 2");
  expect(submissions).toEqual([
    {
      endpoint: `${api}/issue-jobs/preflight`,
      request: { layout: savedLayout, dictionaryFilterId: 7, generatorMode: "standard" },
    },
    {
      endpoint: `${api}/issue-jobs`,
      request: { layout: savedLayout, dictionaryFilterId: 7, generatorMode: "standard" },
    },
  ]);
  const stream = IssueEvents.current;
  expect(stream?.url).toBe(`${api}/jobs/42/events`);
  if (!stream || !runningJob) throw new Error("Expected the issue generation to start");
  const completed: IssueJob = {
    ...runningJob,
    status: "completed",
    acceptedCount: 2,
    pages: runningJob.pages.map((page) => ({ ...page, status: page.status === "skipped" ? "skipped" : "completed" })),
  };
  act(() => stream.send(completed));
  expect(await screen.findByRole("img", { name: "Template 1" })).toHaveAttribute("viewBox", "0 0 12 14");
  expect(screen.getByRole("link", { name: "Download FSH" })).toHaveAttribute("href", `${api}/jobs/42/results/1/fsh`);
  expect(stream.close).toHaveBeenCalled();
});

it("filters issues by edition and creates an issue with the completed job's dictionary", async () => {
  const layout = { version: 1, pageCount: 1, pages: [newIssuePage(1)] } satisfies IssueTemplate;
  const initial = jobFor({ layout, dictionaryFilterId: 15 });
  const completed: IssueJob = {
    ...initial,
    status: "completed",
    phase: "completed",
    progress: 100,
    requestedCount: 1,
    acceptedCount: 1,
    pages: initial.pages.map((page) => ({ ...page, status: "completed" })),
  };
  const fetchMock = vi.fn(async (endpoint: string, options?: RequestInit) => {
    if (endpoint === `${api}/issue-jobs`) return Response.json(completed);
    if (endpoint === `${api}/jobs/42/results?pageSize=50&page=1`) {
      const items = resultsFor(completed);
      return Response.json({ items, total: items.length });
    }
    if (endpoint === `${api}/jobs/42/append` && options?.method === "POST") {
      expect(JSON.parse(String(options.body))).toEqual({ issueId: "222", resultIds: ["1"] });
      return Response.json({ written: ["1.fsh"] });
    }
    throw new Error(`Unexpected request ${endpoint}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const create = vi.mocked(createIssueAction);
  create.mockRejectedValueOnce(new Error("Temporary failure"));
  create.mockResolvedValueOnce({ id: "222" });

  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <IssueTemplateGeneratorClient
        filters={[
          { id: "15", name: "Weekend lexicon" },
          { id: "21", name: "Daily lexicon" },
        ]}
        editions={[
          { id: 7, name: "Weekend edition", issues: [{ id: "101", name: "January 01" }] },
          { id: 12, name: "Daily edition", issues: [{ id: "201", name: "January 02" }] },
        ]}
      />
    </NextIntlClientProvider>,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Latest issue generation" }));
  const dictionary = screen.getByRole("combobox", { name: "Dictionary" });
  expect(dictionary).toHaveTextContent("Weekend lexicon");
  selectOption("Dictionary", "Daily lexicon");
  expect(dictionary).toHaveTextContent("Daily lexicon");
  const publishTrigger = screen.getByRole("button", { name: "Publish to issue" });
  await waitFor(() => expect(publishTrigger).toBeEnabled());
  fireEvent.click(publishTrigger);
  const dialog = within(screen.getByRole("dialog", { name: "Publish files to an issue" }));
  expect(dialog.getByText("Weekend lexicon")).toBeInTheDocument();
  expect(dialog.queryByText("Daily lexicon")).not.toBeInTheDocument();
  const edition = dialog.getByRole("combobox", { name: "Select edition" });
  const issue = dialog.getByRole("combobox", { name: "Select issue" });
  const publish = dialog.getByRole("button", { name: "Publish to issue" });
  expect(publish).toBeDisabled();

  fireEvent.click(openSelect(edition).getByRole("option", { name: "Weekend edition" }));
  const weekendIssues = openSelect(issue);
  expect(weekendIssues.queryByRole("option", { name: "January 02" })).not.toBeInTheDocument();
  fireEvent.click(weekendIssues.getByRole("option", { name: "January 01" }));
  expect(publish).toBeEnabled();

  fireEvent.click(openSelect(edition).getByRole("option", { name: "Daily edition" }));
  expect(issue).toHaveTextContent("Select issue");
  const dailyIssues = openSelect(issue);
  expect(dailyIssues.getByRole("option", { name: "January 02" })).toBeInTheDocument();
  expect(dailyIssues.queryByRole("option", { name: "January 01" })).not.toBeInTheDocument();
  fireEvent.keyDown(document.activeElement ?? issue, { key: "Escape" });
  expect(publish).toBeDisabled();

  fireEvent.click(dialog.getByRole("button", { name: "Create an issue" }));
  const label = dialog.getByRole("textbox", { name: "Issue number" });
  const submit = dialog.getByRole("button", { name: "Create" });
  fireEvent.change(label, { target: { value: "  January 03  " } });
  fireEvent.click(submit);
  await waitFor(() => expect(dialog.getByRole("button", { name: "Create" })).toBeEnabled());
  expect(toast.error).toHaveBeenCalledWith(messages.issueTemplateGenerator.publishIssueCreateFailed);
  const newIssue = { editionId: 12, label: "January 03", createOnly: true, filterTemplateId: 15 };
  expect(create).toHaveBeenNthCalledWith(1, newIssue);
  expect((label as HTMLInputElement).value.trim()).toBe("January 03");
  expect(publish).toBeDisabled();

  fireEvent.click(submit);
  await waitFor(() => expect(issue).toHaveTextContent("January 03"));
  expect(create).toHaveBeenNthCalledWith(2, newIssue);
  expect(publish).toBeEnabled();
  fireEvent.click(publish);
  expect(await screen.findByText("1 file added")).toBeInTheDocument();
});

it.each([
  ["en", messages],
  ["ru", russianMessages],
  ["uk", ukrainianMessages],
] as const)("opens the FSH file chooser from the localized drop zone in %s", async (locale, catalog) => {
  const user = userEvent.setup();
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={catalog} timeZone="UTC">
      <IssueImportForm existing={[]} onImport={vi.fn()} />
    </NextIntlClientProvider>,
  );
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("Expected a file input");
  expect(input).not.toBeVisible();
  expect(input).toHaveAttribute("accept", ".fsh");
  expect(input).toHaveAttribute("multiple");

  const { chooseFiles, dropFilesHint } = catalog.issueTemplateGenerator;
  const dropZone = screen.getByRole("button", { name: chooseFiles });
  expect(dropZone).toHaveAccessibleDescription(dropFilesHint);

  const openPicker = vi.spyOn(input, "click");
  await user.click(dropZone);
  expect(openPicker).toHaveBeenCalledTimes(1);
  await user.keyboard("{Enter}");
  expect(openPicker).toHaveBeenCalledTimes(2);
  openPicker.mockRestore();
});

it("imports dropped FSH files, prioritizes invalid pages, and keeps numeric order within each group", async () => {
  let savedLayout: IssueTemplate | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (endpoint: string, options?: RequestInit) => {
      if (endpoint === `${api}/issue-jobs`) return Response.json(null);
      if (endpoint === `${api}/issue-jobs/preflight`) {
        return Response.json({
          pages: [
            { pageKey: "18", code: "maskMismatch", message: "Layout is not valid" },
            { pageKey: "10", code: "maskMismatch", message: "Layout is not valid" },
          ],
        });
      }
      if (endpoint === `${api}/issue-templates` && options?.method === "POST") {
        const body = JSON.parse(String(options.body)) as { name: string; layout: IssueTemplate };
        savedLayout = body.layout;
        return Response.json({ id: "template-1", name: body.name, layout: savedLayout });
      }
      if (endpoint === `${api}/issue-templates`) {
        return Response.json({ items: [{ id: "template-1", name: templateName, pageCount: 18 }] });
      }
      if (endpoint === `${api}/issue-templates/template-1`) {
        const pages = savedLayout?.pages.map((page) =>
          page.pageFrom === 18 ? { ...page, reviewNotices: ["inferred"] } : page,
        );
        return Response.json({ id: "template-1", name: templateName, layout: { ...savedLayout, pages } });
      }
      throw new Error(`Unexpected request ${endpoint}`);
    }),
  );
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <IssueTemplateGeneratorClient filters={[]} editions={[]} />
    </NextIntlClientProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: /^Build from FSH examples/ }));
  const good = Uint8Array.from([...new TextEncoder().encode("SHABLON  S77"), ...Array<number>(49).fill(0x01)]);
  const ambiguous = good.slice();
  ambiguous[12] = 0x02;
  const fsh = (name: string, bytes: Uint8Array) => {
    const file = new File([], name);
    return Object.assign(file, { arrayBuffer: async () => bytes.buffer });
  };
  const importDialog = within(screen.getByRole("dialog", { name: "Build from FSH examples" }));
  fireEvent.drop(importDialog.getByRole("button", { name: "Choose .fsh files" }), {
    dataTransfer: {
      types: ["Files"],
      files: [
        fsh("10.FSH", good),
        fsh("18.fsh", ambiguous),
        fsh("2.fsh", good),
        fsh("3.fsh", good),
        fsh("9.fsh", new Uint8Array()),
        fsh("sample.txt", good),
      ],
    },
  });
  await importDialog.findByText("9.fsh");
  expect(importDialog.getByText(messages.issueTemplateGenerator.dropFilesInvalidType)).toBeVisible();
  expect(importDialog.queryByText("sample.txt")).not.toBeInTheDocument();
  const importedNames = within(importDialog.getByRole("list")).getAllByText(/^\d+\.fsh$/i);
  expect(importedNames.map(({ textContent }) => textContent)).toEqual(["9.fsh", "2.fsh", "3.fsh", "10.FSH", "18.fsh"]);
  expect(importDialog.queryByText("Review the areas inferred from the grid.")).not.toBeInTheDocument();
  expect(importDialog.getByRole("button", { name: "Add to issue layout" })).toBeDisabled();
  fireEvent.click(importDialog.getByRole("button", { name: "Remove file 9.fsh" }));
  fireEvent.click(importDialog.getByRole("button", { name: "Add to issue layout" }));

  const pageButtons = () =>
    within(screen.getByRole("navigation", { name: "Pages" })).getAllByRole("button", {
      name: /^(2|3|10|18)( Failed)?$/,
    });

  expect(screen.getByRole("heading", { name: "Page 2" })).toBeInTheDocument();
  expect(pageButtons().map((button) => button.textContent)).toEqual(["2", "3", "10", "18"]);
  fireEvent.click(screen.getByRole("button", { name: "Save as template" }));
  const save = within(screen.getByRole("dialog", { name: "Save issue template" }));
  fireEvent.change(save.getByRole("textbox", { name: "Template name" }), { target: { value: templateName } });
  fireEvent.click(save.getByRole("button", { name: "Save as template" }));
  await screen.findByText("Template “Weekend edition” saved.");
  expect(savedLayout?.pages.every(({ reviewNotices }) => reviewNotices === undefined)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "New issue" }));
  fireEvent.click(screen.getByRole("button", { name: /^Open a saved template/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Weekend edition/ }));
  await screen.findByRole("heading", { name: "Page 2" });
  expect(pageButtons().map((button) => button.textContent)).toEqual(["2", "3", "10", "18"]);
  fireEvent.click(within(screen.getByRole("navigation", { name: "Pages" })).getByRole("button", { name: "18" }));
  expect(screen.queryByRole("button", { name: "Mark reviewed" })).not.toBeInTheDocument();
  expect(screen.queryByText("Review the areas inferred from the grid.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Generate issue" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "Page 18 · Layout is not valid",
      expect.objectContaining({ description: expect.anything() }),
    ),
  );
  expect(screen.queryByText("Layout is not valid")).not.toBeInTheDocument();
  const [first, second, third, fourth] = pageButtons();
  expect(first).toHaveAccessibleName("10 Failed");
  expect(second).toHaveAccessibleName("18 Failed");
  expect(third).toHaveAccessibleName("2");
  expect(fourth).toHaveAccessibleName("3");
  fireEvent.click(first);
  expect(toast.error).toHaveBeenLastCalledWith("Page 10 · Layout is not valid");
  expect(screen.getByRole("heading", { name: "Page 10" })).toBeInTheDocument();
});

it("puts an unassigned FSH first and reorders it when its page number is fixed", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (endpoint: string) => {
      if (endpoint === `${api}/issue-jobs`) return Response.json(null);
      throw new Error(`Unexpected request ${endpoint}`);
    }),
  );
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <IssueTemplateGeneratorClient filters={[]} editions={[]} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Build from FSH examples/ }));
  const importDialog = screen.getByRole("dialog", { name: "Build from FSH examples" });
  const dialog = within(importDialog);
  const input = importDialog.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("Expected a file input");
  const good = Uint8Array.from([...new TextEncoder().encode("SHABLON  S77"), ...Array<number>(49).fill(0x01)]);
  const ambiguous = good.slice();
  ambiguous[12] = 0x02;
  const source = Uint8Array.from([...new TextEncoder().encode("SHABLON  S44"), ...Array<number>(16).fill(0x01)]);
  const fsh = (name: string, bytes = good) =>
    Object.assign(new File([], name), { arrayBuffer: async () => bytes.buffer });
  fireEvent.change(input, {
    target: { files: [fsh("10.fsh"), fsh("7.fsh", ambiguous), fsh("2.fsh"), fsh("6.fsh", source)] },
  });

  const list = await dialog.findByRole("list");
  const listNames = () =>
    within(list)
      .getAllByText(/\.fsh$/u)
      .map(({ textContent }) => textContent);
  expect(listNames()).toEqual(["2.fsh", "6.fsh", "7.fsh", "10.fsh"]);
  expect(within(list).getByText(messages.issueTemplateGenerator.sourcePreserved)).toBeInTheDocument();
  list.scrollTop = 80;

  fireEvent.change(input, { target: { files: [fsh("4.fsh"), fsh("83-1.fsh")] } });
  const unassigned = await within(list).findByText("83-1.fsh");
  expect(listNames()).toEqual(["83-1.fsh", "2.fsh", "4.fsh", "6.fsh", "7.fsh", "10.fsh"]);
  expect(list.scrollTop).toBe(0);
  const row = unassigned.closest("li");
  if (!row) throw new Error("Expected an import row for 83-1.fsh");
  expect(within(row).getByText(messages.issueTemplateGenerator.problem.pageNumber)).toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "Add to issue layout" })).toBeDisabled();

  fireEvent.change(within(row).getByRole("spinbutton", { name: "Page number" }), { target: { value: "8" } });
  expect(listNames()).toEqual(["2.fsh", "4.fsh", "6.fsh", "7.fsh", "83-1.fsh", "10.fsh"]);
  expect(within(row).queryByText(messages.issueTemplateGenerator.problem.pageNumber)).not.toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "Add to issue layout" })).toBeEnabled();
});

it("preserves a page edit when the original FSH resolves after placement was requested", async () => {
  const page = {
    ...newIssuePage(1),
    cols: 20,
    pictures: [{ row: 1, col: 1, width: 4, height: 3 }],
    source: { id: "source-1", name: "1.fsh", typeCode: "S" },
  };
  const layout = { version: 1, pageCount: 1, pages: [page] } satisfies IssueTemplate;
  const originalRequest = Promise.withResolvers<Response>();
  const fetchMock = vi.fn(async (endpoint: string) => {
    if (endpoint === `${api}/issue-jobs`) return Response.json(null);
    if (endpoint === `${api}/issue-templates`) {
      return Response.json({ items: [{ id: "template-1", name: templateName, pageCount: 1 }] });
    }
    if (endpoint === `${api}/issue-templates/template-1`) {
      return Response.json({ id: "template-1", name: templateName, layout });
    }
    if (endpoint === `${api}/issue-sources/source-1`) return originalRequest.promise;
    throw new Error(`Unexpected request ${endpoint}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <IssueTemplateGeneratorClient filters={[]} editions={[]} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Open a saved template/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Weekend edition/ }));
  const placement = await screen.findByRole("combobox", { name: "Photo placement" });
  fireEvent.click(openSelect(placement).getByRole("option", { name: "As in source" }));
  expect(fetchMock).toHaveBeenCalledWith(`${api}/issue-sources/source-1`, undefined);
  changeNumber("Columns", 19);
  expect(screen.getByRole("spinbutton", { name: "Columns" })).toHaveValue(19);

  const bytes = btoa(`SHABLON  S77${String.fromCharCode(...Array<number>(49).fill(0x01))}`);
  await act(async () => {
    originalRequest.resolve(Response.json({ bytes }));
  });
  expect(toast.error).toHaveBeenCalledWith(messages.issueTemplateGenerator.placementStale);
  expect(screen.queryByText(messages.issueTemplateGenerator.placementStale)).not.toBeInTheDocument();
  expect(screen.getByRole("spinbutton", { name: "Columns" })).toHaveValue(19);
  expect(placement).toHaveTextContent("Manual");
  expect(screen.getByRole("button", { name: /^Photo 1/ })).toBeInTheDocument();
});

it.each(["create", "retry"] as const)("shows the localized dictionary problem after a rejected %s", async (action) => {
  const layout = { version: 1, pageCount: 1, pages: [newIssuePage(1)] } satisfies IssueTemplate;
  const initial = jobFor({ layout });
  const failed: IssueJob = {
    ...initial,
    status: "failed",
    pages: initial.pages.map((page) => ({ ...page, status: "failed" })),
  };
  const fetchMock = vi.fn(async (endpoint: string, options?: RequestInit) => {
    if (endpoint === `${api}/issue-jobs` && !options?.method) return Response.json(action === "retry" ? failed : null);
    if (endpoint === `${api}/issue-jobs/preflight`) return Response.json({ pages: [] });
    if (endpoint === `${api}/issue-jobs` || endpoint === `${api}/jobs/42/retry`) {
      return Response.json(
        { error: "Issue page configuration is invalid", problems: [{ code: "emptyDictionary" }] },
        { status: 400 },
      );
    }
    throw new Error(`Unexpected request ${endpoint}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <IssueTemplateGeneratorClient filters={[]} editions={[]} />
    </NextIntlClientProvider>,
  );
  if (action === "retry") {
    fireEvent.click(await screen.findByRole("button", { name: "Latest issue generation" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry pages (1)" }));
  } else {
    fireEvent.click(screen.getByRole("button", { name: /^Create manually/ }));
    changeNumber("Pages", 1);
    fireEvent.click(screen.getByRole("button", { name: "Open editor" }));
    fireEvent.click(await screen.findByRole("button", { name: "Generate issue" }));
  }
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(messages.issueTemplateGenerator.problem.emptyDictionary),
  );
  expect(screen.queryByText(messages.issueTemplateGenerator.problem.emptyDictionary)).not.toBeInTheDocument();
  expect(screen.queryByText("Issue page configuration is invalid")).not.toBeInTheDocument();
});

it("stops loading after a library error and can retry from the same dialog", async () => {
  let requests = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (endpoint: string) => {
      if (endpoint === `${api}/issue-jobs`) return Response.json(null);
      if (endpoint === `${api}/issue-templates`) {
        requests += 1;
        return requests === 1
          ? Response.json({ error: "Internal server error." }, { status: 500 })
          : Response.json({ items: [] });
      }
      throw new Error(`Unexpected request ${endpoint}`);
    }),
  );
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <IssueTemplateGeneratorClient filters={[]} editions={[]} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Open a saved template/ }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not load the template library."));
  expect(screen.queryByText("Could not load the template library.")).not.toBeInTheDocument();
  expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading" }));
  expect(await screen.findByText("The library has no issue templates yet.")).toBeInTheDocument();
  expect(requests).toBe(2);
});
