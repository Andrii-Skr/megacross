import {
  ISSUE_PAGE_MAX,
  type IssueCutout,
  type IssueTemplatePage,
  issueFileName,
  issuePageGeometryProblem,
  issuePageNumbersValid,
  numbersFromIssueFileName,
  validateIssueTemplate,
} from "@megacross/cross-format/issue-templates";
import { describe, expect, it } from "vitest";
import { issueTemplatePageSchema, issueTemplateSchema } from "@/lib/issueTemplateSchema";

const basePage: IssueTemplatePage = {
  pageFrom: 5,
  pageTo: 5,
  mode: "generate",
  rows: 12,
  cols: 12,
  puzzleType: "scanword",
  placement: "manual",
  cutouts: [],
  pictures: [],
};

describe("issue template filenames", () => {
  it.each([
    ["5.fsh", 5, 5, "5.fsh"],
    ["80-81.FSH", 80, 81, "80-81.fsh"],
    ["80-81_с вын.fsh", 80, 81, "80-81.fsh"],
    ["07_опр.fsh", 7, 7, "7.fsh"],
    ["2147483647.fsh", ISSUE_PAGE_MAX, ISSUE_PAGE_MAX, "2147483647.fsh"],
    ["2147483646-2147483647.fsh", ISSUE_PAGE_MAX - 1, ISSUE_PAGE_MAX, "2147483646-2147483647.fsh"],
  ])("reads %s and exports the canonical page name", (input, pageFrom, pageTo, expectedName) => {
    const numbers = numbersFromIssueFileName(input);
    expect(numbers).toEqual({ pageFrom, pageTo });
    expect(issueFileName({ pageFrom, pageTo })).toEqual(expectedName);
  });

  it.each([
    "0.fsh",
    "12-2026.fsh",
    "80-82.fsh",
    "81-80.fsh",
    "68-1.fsh",
    "2147483648.fsh",
    "2147483647-2147483648.fsh",
    "9007199254740992.fsh",
    "../5.fsh",
    "page5.fsh",
    "5.fsh.bak",
  ])("requires explicit page assignment for %s", (input) => {
    expect(numbersFromIssueFileName(input)).toBeNull();
  });
});

describe("issue template page numbers", () => {
  it("accepts the largest PostgreSQL integer as the last page of a spread", () => {
    const page = { ...basePage, pageFrom: ISSUE_PAGE_MAX - 1, pageTo: ISSUE_PAGE_MAX };
    const layout = { version: 1, pageCount: ISSUE_PAGE_MAX, pages: [page] } as const;
    expect(issuePageNumbersValid(page)).toBe(true);
    expect(issueTemplatePageSchema.safeParse(page).success).toBe(true);
    expect(issueTemplateSchema.safeParse(layout).success).toBe(true);
    expect(validateIssueTemplate({ ...layout, pages: [page] })).toEqual([]);
  });

  it("rejects a page, spread and issue count that overflow the result ordinal", () => {
    const overflow = ISSUE_PAGE_MAX + 1;
    const tooLarge = { ...basePage, pageFrom: overflow, pageTo: overflow };
    const spread = { ...basePage, pageFrom: ISSUE_PAGE_MAX, pageTo: overflow };
    const badCount = { version: 1 as const, pageCount: overflow, pages: [basePage] };
    expect(issuePageNumbersValid(tooLarge)).toBe(false);
    expect(issuePageNumbersValid(spread)).toBe(false);
    expect(issueTemplatePageSchema.safeParse(tooLarge).success).toBe(false);
    expect(issueTemplatePageSchema.safeParse(spread).success).toBe(false);
    expect(issueTemplateSchema.safeParse(badCount).success).toBe(false);
    expect(validateIssueTemplate(badCount)).toEqual([{ code: "pageNumber" }]);
    expect(validateIssueTemplate({ ...badCount, pageCount: ISSUE_PAGE_MAX, pages: [spread] })).toEqual([
      { pageKey: "2147483647-2147483648", code: "pageNumber" },
    ]);
  });
});

describe("issue template geometry", () => {
  it("preserves review notices when parsing a saved mask and accepts older masks without them", () => {
    const layout = { version: 1 as const, pageCount: 5, pages: [basePage] };
    const withNotices = {
      ...layout,
      pages: [{ ...basePage, reviewNotices: ["inferred", "placement", "source"] }],
    };
    expect(issueTemplateSchema.parse(JSON.parse(JSON.stringify(withNotices)))).toEqual(withNotices);
    expect(issueTemplateSchema.parse(layout)).toEqual(layout);
    expect(issueTemplatePageSchema.safeParse({ ...basePage, reviewNotices: ["Review this page"] }).success).toBe(false);
  });

  it("allows adjacent pages while rejecting a single page that overlaps a spread", () => {
    const spread = { ...basePage, pageFrom: 80, pageTo: 81 };
    const after = { ...basePage, pageFrom: 82, pageTo: 82 };
    expect(validateIssueTemplate({ version: 1, pageCount: 82, pages: [after, spread, basePage] })).toEqual([]);

    const overlapping = { ...basePage, pageFrom: 81, pageTo: 81 };
    expect(validateIssueTemplate({ version: 1, pageCount: 82, pages: [overlapping, spread, after] })).toEqual([
      { pageKey: "81", code: "pageOverlap" },
    ]);
  });

  it("validates occupied cells, preserving a cutout's empty corner and allowing photos to touch", () => {
    const cutout: IssueCutout = {
      row: 2,
      col: 2,
      width: 2,
      height: 2,
      cells: [
        [0, 0],
        [0, 1],
        [1, 0],
      ],
    };
    const pictures = [
      { row: 3, col: 3, width: 3, height: 3 },
      { row: 3, col: 6, width: 3, height: 3 },
    ];
    expect(issuePageGeometryProblem({ ...basePage, cutouts: [cutout], pictures })).toBeUndefined();
    expect(issuePageGeometryProblem({ ...basePage, cutouts: [{ ...cutout, cells: undefined }], pictures })).toBe(
      "overlap",
    );
    expect(issuePageGeometryProblem({ ...basePage, pictures: [pictures[0], { ...pictures[1], col: 5 }] })).toBe(
      "overlap",
    );
  });
});
