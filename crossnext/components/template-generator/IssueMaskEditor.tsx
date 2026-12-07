"use client";

import {
  findIssuePhotoPlacementConflicts,
  ISSUE_GRID_MAX,
  ISSUE_GRID_MIN,
  type IssueCutout,
  type IssuePhotoPlacementConflict,
  type IssuePlacement,
  type IssueRect,
  type IssueTemplatePage,
  issueAreaCells,
  issuePageGeometryProblem,
  issuePageKey,
} from "@megacross/cross-format/issue-templates";
import { Grip, Image as ImageIcon, Plus, Scan, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type PointerEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { issueCutoutFromCells, resizeIssueCutout } from "./issueEditorModel";

type Selection = { kind: "cutouts" | "pictures"; index: number };
type Drag = {
  selection: Selection;
  area: IssueRect;
  point: { row: number; col: number };
  resize: boolean;
  pointerId: number;
};

export function issuePhotoPlacementMessage(
  t: ReturnType<typeof useTranslations<"issueTemplateGenerator">>,
  conflict: IssuePhotoPlacementConflict,
) {
  return t("photoPlacementConflict.message", {
    number: conflict.pictureIndex + 1,
    side: t(`photoPlacementConflict.side.${conflict.side}`),
    boundary: t(`photoPlacementConflict.boundary.${conflict.boundary}`),
  });
}

function newPhotoPlacementConflict(current: IssueTemplatePage, next: IssueTemplatePage) {
  const conflicts = findIssuePhotoPlacementConflicts(next);
  if (!conflicts.length) return undefined;
  const existing = findIssuePhotoPlacementConflicts(current);
  // Allow repairs on a previously saved mask with more than one conflict.
  return conflicts.find(
    (conflict) =>
      !existing.some(
        (previous) =>
          current.pictures[previous.pictureIndex] === next.pictures[conflict.pictureIndex] &&
          previous.side === conflict.side &&
          previous.boundary === conflict.boundary,
      ),
  );
}

export function IssueNumberField({
  label,
  value,
  min = 1,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  return (
    <Label htmlFor={id} className="grid gap-1 text-xs leading-normal font-normal text-muted-foreground">
      {label}
      <Input
        id={id}
        type="number"
        step={1}
        min={min}
        max={max}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft?.trim()) onCommit(Number(draft));
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
    </Label>
  );
}

export function IssueMaskEditor({
  page,
  disabled,
  onChange,
  onPlacePictures,
}: {
  page: IssueTemplatePage;
  disabled: boolean;
  onChange: (page: IssueTemplatePage) => void;
  onPlacePictures: (mode: IssuePlacement) => Promise<string | undefined>;
}) {
  const t = useTranslations("issueTemplateGenerator");
  const gridId = useId();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const drag = useRef<Drag | null>(null);
  const placementRequest = useRef<symbol | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [ghost, setGhost] = useState<{ rect: IssueRect; invalid: boolean } | null>(null);
  const [cellMode, setCellMode] = useState(false);
  const [placing, setPlacing] = useState(false);
  const canEdit = !disabled && page.mode === "generate";
  const isScanword = page.puzzleType === "scanword";
  const selected = selection && page[selection.kind][selection.index];

  useLayoutEffect(() => {
    return () => {
      placementRequest.current = null;
    };
  }, []);

  async function placePictures(mode: IssuePlacement) {
    if (!canEdit || placementRequest.current) return;
    const request = Symbol();
    placementRequest.current = request;
    setPlacing(true);
    try {
      const error = await onPlacePictures(mode);
      if (placementRequest.current === request && error) toast.error(error);
    } catch (error) {
      if (placementRequest.current === request) {
        toast.error(error instanceof Error ? error.message : t("requestFailed"));
      }
    } finally {
      if (placementRequest.current === request) {
        placementRequest.current = null;
        setPlacing(false);
      }
    }
  }

  function commit(next: IssueTemplatePage) {
    const problem = issuePageGeometryProblem(next);
    if (problem) {
      toast.error(t(`problem.${problem}`));
      return false;
    }
    const photoConflict = newPhotoPlacementConflict(page, next);
    if (photoConflict) {
      toast.error(issuePhotoPlacementMessage(t, photoConflict));
      return false;
    }
    onChange(next);
    return true;
  }

  function replaceArea(target: Selection, rect: IssueCutout) {
    if (target.kind === "pictures") {
      return { ...page, pictures: page.pictures.map((item, i) => (i === target.index ? rect : item)) };
    }
    return { ...page, cutouts: page.cutouts.map((item, i) => (i === target.index ? rect : item)) };
  }

  function updateArea(target: Selection, rect: IssueRect) {
    const item = page[target.kind][target.index];
    return replaceArea(target, target.kind === "cutouts" ? resizeIssueCutout(item, rect) : rect);
  }

  function addArea(kind: Selection["kind"]) {
    const sides = kind === "pictures" ? [4, 3] : [3, 2, 1];
    for (const side of sides) {
      for (let row = 0; row <= page.rows - side; row += 1) {
        for (let col = 0; col <= page.cols - side; col += 1) {
          const area = { row, col, width: side, height: side };
          const next = { ...page, [kind]: [...page[kind], area] };
          if (!issuePageGeometryProblem(next) && !newPhotoPlacementConflict(page, next)) {
            onChange(next);
            setSelection({ kind, index: page[kind].length });
            setCellMode(false);
            return;
          }
        }
      }
    }
    toast.error(t(kind === "pictures" && page.pictures.length >= 20 ? "problem.photoCount" : "areaNoSpace"));
  }

  function screenPoint(event: PointerEvent<SVGSVGElement | SVGGElement>) {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return null;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { row: point.y, col: point.x };
  }

  function startDrag(event: PointerEvent<SVGGElement>, target: Selection, area: IssueRect, resize = false) {
    if (!canEdit || cellMode || event.button !== 0) return;
    const point = screenPoint(event);
    if (!point) return;
    event.stopPropagation();
    setSelection(target);
    drag.current = { selection: target, area, point, resize, pointerId: event.pointerId };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function draggedRect(event: PointerEvent<SVGSVGElement>) {
    const state = drag.current;
    const point = screenPoint(event);
    if (!state || state.pointerId !== event.pointerId || !point) return null;
    const dy = Math.round(point.row - state.point.row);
    const dx = Math.round(point.col - state.point.col);
    const { area, resize, selection: target } = state;
    const minSize = target.kind === "pictures" ? 3 : 1;
    const rect = resize
      ? { ...area, width: Math.max(minSize, area.width + dx), height: Math.max(minSize, area.height + dy) }
      : { ...area, row: area.row + dy, col: area.col + dx };
    // Limit the preview before resampling an irregular area after a long pointer move.
    const limit = rect.height <= page.rows && rect.width <= page.cols;
    return { rect, next: limit ? updateArea(target, rect) : null };
  }

  function handleCanvasPress(event: PointerEvent<SVGSVGElement>) {
    if (!canEdit || event.button !== 0) return;
    if (!cellMode || selection?.kind !== "cutouts" || !selected) {
      setSelection(null);
      return;
    }
    const point = screenPoint(event);
    if (!point) return;
    const row = Math.floor(point.row);
    const col = Math.floor(point.col);
    if (row < 0 || col < 0 || row >= page.rows || col >= page.cols) return;
    const cells = issueAreaCells(selected);
    const next = cells.filter(([r, c]) => r !== row || c !== col);
    if (next.length === cells.length) next.push([row, col]);
    if (next.length > 0) commit(replaceArea(selection, issueCutoutFromCells(next)));
    else toast.error(t("useRemoveArea"));
  }

  const focusArea = (target: Selection) => {
    setSelection(target);
    setCellMode(false);
  };

  const renderArea = (area: IssueCutout, kind: Selection["kind"], index: number) => {
    const target = { kind, index };
    const active = selection?.kind === kind && selection.index === index;
    const photo = kind === "pictures";
    const { row, col, width, height } = area;
    return (
      // The same areas are focusable and editable from the inspector.
      <g
        key={`${kind}-${row},${col}`}
        onPointerDown={(event) => startDrag(event, target, area)}
        className={cn(canEdit && !cellMode && "cursor-grab", photo ? "text-primary" : "text-muted-foreground")}
      >
        {area.cells ? (
          area.cells.map(([r, c]) => (
            <rect
              key={`${r},${c}`}
              x={col + c}
              y={row + r}
              width={1}
              height={1}
              fill={`url(#${gridId}-cutout)`}
              stroke="currentColor"
              strokeWidth={0.04}
            />
          ))
        ) : (
          <rect
            x={col}
            y={row}
            width={width}
            height={height}
            fill={photo ? "currentColor" : `url(#${gridId}-cutout)`}
            fillOpacity={photo ? 0.16 : 1}
            stroke="currentColor"
            strokeWidth={active ? 0.13 : 0.06}
          />
        )}
        {photo && width >= 3 && height >= 3 && (
          <g
            transform={`translate(${col + width / 2 - 0.55}, ${row + height / 2 - 0.55}) scale(0.046)`}
            pointerEvents="none"
          >
            <rect x="3" y="3" width="18" height="18" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
            <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" />
            <path d="m21 15-5-5L5 21" fill="none" stroke="currentColor" strokeWidth="2" />
          </g>
        )}
        {active && area.cells && (
          <rect
            x={col}
            y={row}
            width={width}
            height={height}
            fill="none"
            stroke="currentColor"
            strokeWidth={0.1}
            strokeDasharray="0.22 0.13"
          />
        )}
        {active && canEdit && !cellMode && (
          <g className="cursor-nwse-resize" onPointerDown={(event) => startDrag(event, target, area, true)}>
            <rect
              x={col + width - 0.7}
              y={row + height - 0.7}
              width={0.7}
              height={0.7}
              fill="currentColor"
              opacity={0}
            />
            <rect x={col + width - 0.36} y={row + height - 0.36} width={0.36} height={0.36} fill="currentColor" />
          </g>
        )}
      </g>
    );
  };

  return (
    <>
      <section className="flex min-w-0 flex-col bg-muted/30">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-background px-4 py-3">
          <div>
            <h2 className="font-semibold">
              {t(page.pageFrom === page.pageTo ? "page" : "spread", { number: issuePageKey(page) })}
            </h2>
            <p className="text-xs text-muted-foreground">{t("gridSize", { cols: page.cols, rows: page.rows })}</p>
          </div>
          {page.mode === "skip" && <span className="text-sm text-muted-foreground">{t("status.skipped")}</span>}
          {page.mode === "source" && <span className="text-sm text-muted-foreground">{t("useSource")}</span>}
        </div>
        <div className="grid min-h-[18rem] flex-1 place-items-center p-4 sm:p-6">
          <div
            className={cn("w-full", page.mode === "skip" && "opacity-50")}
            style={{ maxWidth: `min(${page.cols * 24}px, calc(62vh * ${page.cols / page.rows}))` }}
          >
            <svg
              aria-labelledby={`${gridId}-title`}
              ref={svgRef}
              viewBox={`0 0 ${page.cols} ${page.rows}`}
              className={cn("block h-auto w-full select-none border bg-background shadow-sm", canEdit && "touch-none")}
              onPointerDown={handleCanvasPress}
              onPointerMove={(event) => {
                const change = draggedRect(event);
                if (change)
                  setGhost({
                    rect: change.rect,
                    invalid:
                      !change.next ||
                      Boolean(issuePageGeometryProblem(change.next) || newPhotoPlacementConflict(page, change.next)),
                  });
              }}
              onPointerUp={(event) => {
                const change = draggedRect(event);
                if (!change) return;
                drag.current = null;
                setGhost(null);
                if (change.next) commit(change.next);
                else toast.error(t("problem.bounds"));
              }}
              onPointerCancel={() => {
                drag.current = null;
                setGhost(null);
              }}
            >
              <title id={`${gridId}-title`}>{t("canvas", { number: issuePageKey(page) })}</title>
              <defs>
                <pattern id={`${gridId}-grid`} width={1} height={1} patternUnits="userSpaceOnUse">
                  <path d="M1 0H0V1" fill="none" className="stroke-foreground/25" strokeWidth={0.045} />
                </pattern>
                <pattern id={`${gridId}-cutout`} width={0.32} height={0.32} patternUnits="userSpaceOnUse">
                  <rect width={0.32} height={0.32} className="fill-muted" />
                  <path d="M0 .32L.32 0" className="stroke-muted-foreground/60" strokeWidth={0.045} />
                </pattern>
              </defs>
              <rect width={page.cols} height={page.rows} fill={`url(#${gridId}-grid)`} />
              {page.cutouts.map((area, index) => renderArea(area, "cutouts", index))}
              {page.pictures.map((area, index) => renderArea(area, "pictures", index))}
              {ghost && (
                <rect
                  x={ghost.rect.col}
                  y={ghost.rect.row}
                  width={ghost.rect.width}
                  height={ghost.rect.height}
                  className={
                    ghost.invalid ? "fill-destructive/15 stroke-destructive" : "fill-primary/15 stroke-primary"
                  }
                  strokeWidth={0.12}
                  strokeDasharray="0.3 0.15"
                  pointerEvents="none"
                />
              )}
            </svg>
          </div>
        </div>
      </section>
      <aside className="min-w-0 space-y-4 border-t bg-background p-4 xl:border-t-0 xl:border-l">
        <div className="grid gap-2">
          <div className="grid gap-1">
            <Label htmlFor={`${gridId}-mode`} className="text-xs font-normal text-muted-foreground">
              {t("pageMode")}
            </Label>
            <Select
              value={page.mode}
              disabled={disabled}
              onValueChange={(value) => onChange({ ...page, mode: value as IssueTemplatePage["mode"] })}
            >
              <SelectTrigger id={`${gridId}-mode`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  value="generate"
                  disabled={Boolean(page.source && !["S", "2", ">", "C", "0"].includes(page.source.typeCode))}
                >
                  {t("generatePage")}
                </SelectItem>
                {page.source && <SelectItem value="source">{t("useSource")}</SelectItem>}
                <SelectItem value="skip">{t("skipPage")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {page.source && (
            <p className="truncate text-xs text-muted-foreground" title={page.source.name}>
              {page.source.name}
            </p>
          )}
          {page.mode === "generate" && (
            <>
              <div className="grid gap-1">
                <Label htmlFor={`${gridId}-puzzle-type`} className="text-xs font-normal text-muted-foreground">
                  {t("puzzleType")}
                </Label>
                <Select
                  value={page.puzzleType}
                  disabled={!canEdit}
                  onValueChange={(value) => commit({ ...page, puzzleType: value as IssueTemplatePage["puzzleType"] })}
                >
                  <SelectTrigger id={`${gridId}-puzzle-type`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="scanword">{t("scanword")}</SelectItem>
                    <SelectItem value="crossword">{t("crossword")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {canEdit && (
                <div className="grid grid-cols-2 gap-2">
                  <IssueNumberField
                    label={t("columns")}
                    value={page.cols}
                    min={ISSUE_GRID_MIN}
                    max={ISSUE_GRID_MAX}
                    onCommit={(cols) => commit({ ...page, cols })}
                  />
                  <IssueNumberField
                    label={t("rows")}
                    value={page.rows}
                    min={ISSUE_GRID_MIN}
                    max={ISSUE_GRID_MAX}
                    onCommit={(rows) => commit({ ...page, rows })}
                  />
                </div>
              )}
            </>
          )}
        </div>
        {page.mode === "generate" && isScanword && (
          <div className="grid gap-3 border-t pt-3">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={!canEdit} onClick={() => addArea("cutouts")}>
                <Plus />
                {t("cutout")}
              </Button>
              <Button size="sm" variant="outline" disabled={!canEdit} onClick={() => addArea("pictures")}>
                <Plus />
                {t("picture")}
              </Button>
            </div>
            {page.pictures.length > 0 && (
              <div className="grid gap-1">
                <div className="grid gap-1">
                  <Label htmlFor={`${gridId}-placement`} className="text-xs font-normal text-muted-foreground">
                    {t("placement")}
                  </Label>
                  <Select
                    value={page.placement}
                    disabled={!canEdit || placing}
                    onValueChange={(value) => void placePictures(value as IssuePlacement)}
                  >
                    <SelectTrigger id={`${gridId}-placement`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(["manual", "source", "corners", "random"] as const).map((mode) => (
                        <SelectItem key={mode} value={mode} disabled={mode === "source" && !page.source}>
                          {t(`placementMode.${mode}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {(page.placement === "corners" || page.placement === "random") && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canEdit || placing}
                    onClick={() => void placePictures(page.placement)}
                  >
                    {t("placeAgain")}
                  </Button>
                )}
              </div>
            )}
            <ul className="space-y-1">
              {(["cutouts", "pictures"] as const).flatMap((kind) =>
                page[kind].map((area, index) => {
                  const active = selection?.kind === kind && selection.index === index;
                  const Icon = kind === "cutouts" ? Scan : ImageIcon;
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: edits preserve the area's list position and keyboard focus.
                    <li key={`${kind}-${index}`}>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-pressed={active}
                        className={cn(
                          "h-auto w-full justify-start px-2 py-1.5 text-left font-normal hover:bg-muted",
                          active && "bg-primary/10 text-primary",
                        )}
                        onClick={() => focusArea({ kind, index })}
                        onKeyDown={(event) => {
                          const delta = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[
                            event.key
                          ];
                          if (!canEdit || !delta) return;
                          event.preventDefault();
                          focusArea({ kind, index });
                          commit(
                            updateArea(
                              { kind, index },
                              { ...area, row: area.row + delta[0], col: area.col + delta[1] },
                            ),
                          );
                        }}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden />
                        {t(kind === "cutouts" ? "cutoutItem" : "pictureItem", { number: index + 1 })}
                        <span className="ml-auto tabular-nums text-xs text-muted-foreground">
                          {area.width}×{area.height}
                        </span>
                      </Button>
                    </li>
                  );
                }),
              )}
            </ul>
          </div>
        )}
        {canEdit && selection && selected && (
          <div className="grid gap-2 border-t pt-3">
            <div className="grid grid-cols-2 gap-2">
              <IssueNumberField
                label={t("columnPosition")}
                value={selected.col + 1}
                max={page.cols}
                onCommit={(col) => commit(updateArea(selection, { ...selected, col: col - 1 }))}
              />
              <IssueNumberField
                label={t("rowPosition")}
                value={selected.row + 1}
                max={page.rows}
                onCommit={(row) => commit(updateArea(selection, { ...selected, row: row - 1 }))}
              />
              <IssueNumberField
                label={t("width")}
                value={selected.width}
                max={page.cols}
                onCommit={(width) => {
                  if (width > page.cols || width < 1 || !Number.isInteger(width)) toast.error(t("problem.bounds"));
                  else commit(updateArea(selection, { ...selected, width }));
                }}
              />
              <IssueNumberField
                label={t("height")}
                value={selected.height}
                max={page.rows}
                onCommit={(height) => {
                  if (height > page.rows || height < 1 || !Number.isInteger(height)) toast.error(t("problem.bounds"));
                  else commit(updateArea(selection, { ...selected, height }));
                }}
              />
            </div>
            {selection.kind === "cutouts" && (
              <Button
                size="sm"
                variant={cellMode ? "secondary" : "outline"}
                aria-pressed={cellMode}
                onClick={() => setCellMode(!cellMode)}
              >
                <Grip />
                {t("editCells")}
              </Button>
            )}
            {cellMode && <p className="text-xs text-muted-foreground">{t("editCellsHelp")}</p>}
            <Button
              size="sm"
              variant="ghost"
              className="justify-start text-destructive"
              onClick={() => {
                const next = {
                  ...page,
                  [selection.kind]: page[selection.kind].filter((_, index) => index !== selection.index),
                };
                if (commit(next)) {
                  setSelection(null);
                  setCellMode(false);
                }
              }}
            >
              <Trash2 />
              {t("removeArea")}
            </Button>
          </div>
        )}
      </aside>
    </>
  );
}
