import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { WordRow } from "@/components/dictionary/word-list/WordRow";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/dictionary/AddDefinitionModal", () => ({ AddDefinitionModal: () => null }));
vi.mock("@/components/dictionary/DefTagsModal", () => ({ DefTagsModal: () => null }));

function renderRow(isImageable: boolean, hasImage: boolean, roots: string[] = [], wordText = "cat") {
  return render(
    <WordRow
      word={{ id: "1", word_text: wordText, roots, isImageable, hasImage, opred_v: [] }}
      language="ru"
      onEditWordStart={vi.fn()}
      onEditDefStart={vi.fn()}
      onRequestDeleteWord={vi.fn()}
      onRequestDeleteDef={vi.fn()}
      isAddDefinitionOpen={false}
      onAddDefinitionOpenChange={vi.fn()}
      openTagsForDefId={null}
      onDefTagsOpenChange={vi.fn()}
      onDefTagsSaved={vi.fn()}
    />,
  );
}

describe("word roots", () => {
  it("highlights matching roots within the word and preserves its spelling", () => {
    renderRow(false, false, ["лес", "СТЕПЬ"], "Лесостепь");
    const firstRoot = screen.getByText("Лес");
    expect(firstRoot).toHaveClass("underline");
    expect(screen.getByText("степь")).toHaveClass("underline");
    expect(firstRoot.parentElement).toHaveTextContent("Лесостепь");
    expect(screen.queryByText("wordRoot")).not.toBeInTheDocument();
  });

  it("highlights a root with legacy Russian spelling without changing the displayed word", () => {
    renderRow(false, false, ["ёж"], "Ежик");
    const root = screen.getByText("Еж");
    expect(root).toHaveClass("underline");
    expect(root.parentElement).toHaveTextContent("Ежик");
  });

  it.each([
    { label: "missing roots", roots: [] },
    { label: "an unmatched root", roots: ["dog"] },
  ])("leaves the word unhighlighted with $label", ({ roots }) => {
    const { container } = renderRow(false, false, roots);
    expect(screen.getByText("cat")).toBeVisible();
    expect(container.querySelector(".underline")).not.toBeInTheDocument();
    expect(screen.queryByText("wordRootUnknown")).not.toBeInTheDocument();
  });
});

describe("word image status", () => {
  it.each([false, true])("hides both indicators for non-imageable words (hasImage=%s)", (hasImage) => {
    renderRow(false, hasImage);
    expect(screen.queryByLabelText("wordIsImageable")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("wordHasImage")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "addDefinition" }).parentElement).toHaveClass("controls-hover-visible");
  });

  it("shows only the imageability indicator when no image is saved", () => {
    renderRow(true, false);
    expect(screen.getByLabelText("wordIsImageable")).toBeVisible();
    expect(screen.queryByLabelText("wordHasImage")).not.toBeInTheDocument();
  });

  it("shows both indicators in a separate block under the word", () => {
    renderRow(true, true);
    const indicator = screen.getByLabelText("wordIsImageable");
    const row = indicator.parentElement;
    expect(row?.previousSibling?.textContent).toBe("cat");
    expect(row).toContainElement(screen.getByLabelText("wordHasImage"));
    expect(indicator.querySelector("svg")).toHaveClass("size-4");
    expect(row).toHaveClass("flex", "text-muted-foreground");
  });

  it("opens tooltips on hover and keyboard focus", async () => {
    const user = userEvent.setup();
    renderRow(true, true);
    await user.hover(screen.getByLabelText("wordIsImageable"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("wordIsImageable");
    await user.unhover(screen.getByLabelText("wordIsImageable"));
    await user.tab();
    expect(screen.getByLabelText("wordIsImageable")).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText("wordHasImage")).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("wordHasImage");
  });
});
