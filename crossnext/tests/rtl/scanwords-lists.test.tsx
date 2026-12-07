import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScanwordsLists } from "@/components/scanwords/ScanwordsLists";
import type { Edition } from "@/components/scanwords/types";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

const edition: Edition = {
  id: 1,
  code: "demo",
  name: "Издание",
  hidden: false,
  issues: [{ id: "first", label: "Первый номер", hidden: false, filterTemplateId: null }],
};

function renderLists(canManageEditions: boolean) {
  const onToggleHidden = vi.fn();
  const onRequestDelete = vi.fn();
  render(
    <ScanwordsLists
      editions={[edition]}
      selectedEdition={edition}
      selectedEditionId={edition.id}
      selectedIssue={null}
      selectedIssueId={null}
      canManageEditions={canManageEditions}
      onSelectEdition={vi.fn()}
      onSelectIssue={vi.fn()}
      onOpenEditionDialog={vi.fn()}
      onOpenIssueDialog={vi.fn()}
      onToggleHidden={onToggleHidden}
      onRequestDelete={onRequestDelete}
    />,
  );
  return { onToggleHidden, onRequestDelete };
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});

afterEach(() => vi.unstubAllGlobals());

it("selects the issue context action with the keyboard", async () => {
  const user = userEvent.setup();
  const { onToggleHidden } = renderLists(false);
  fireEvent.contextMenu(screen.getByRole("button", { name: /Издание/, pressed: true }));
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();

  fireEvent.contextMenu(screen.getByRole("button", { name: "Первый номер" }));
  expect(await screen.findByRole("menuitem", { name: "scanwordsContextHide" })).toBeVisible();
  await user.keyboard("{ArrowDown}{Enter}");

  expect(onToggleHidden).toHaveBeenCalledWith({ kind: "issue", id: "first", label: "Первый номер", hidden: false });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});

it("passes the edition to its own context action for managers", async () => {
  const user = userEvent.setup();
  const { onRequestDelete } = renderLists(true);
  fireEvent.contextMenu(screen.getByRole("button", { name: /Издание/, pressed: true }));
  await user.click(await screen.findByRole("menuitem", { name: "scanwordsContextDelete" }));

  expect(onRequestDelete).toHaveBeenCalledWith({ kind: "edition", id: edition.id, label: edition.name, hidden: false });
});
