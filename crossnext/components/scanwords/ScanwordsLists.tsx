"use client";

import { ChevronDown, ChevronRight, ChevronUp, CirclePlus, CircleQuestionMark } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ComponentProps, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ContextTarget, Edition, Issue } from "./types";

const ISSUE_VISIBLE_LIMIT = 12;
const ISSUE_SCROLL_THRESHOLD = 12;
const ISSUE_SCROLL_MAX_HEIGHT = "min(36rem, 70vh)";

function IssueListButton({ label, className, ...props }: ComponentProps<"button"> & { label: string }) {
  const labelRef = useRef<HTMLSpanElement>(null);
  const [tooltipOpen, setTooltipOpen] = useState(false);

  function handleTooltipOpenChange(open: boolean) {
    const labelElement = labelRef.current;
    setTooltipOpen(open && labelElement !== null && labelElement.scrollWidth > labelElement.clientWidth);
  }

  return (
    <Tooltip open={tooltipOpen} onOpenChange={handleTooltipOpenChange}>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          className={cn("h-auto w-full rounded-lg border px-3 py-2 text-left transition", className)}
          {...props}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span ref={labelRef} className="truncate">
              {label}
            </span>
            <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-[min(20rem,var(--radix-tooltip-content-available-width))] wrap-anywhere">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export function ScanwordsLists({
  editions,
  selectedEdition,
  selectedIssue,
  selectedEditionId,
  selectedIssueId,
  canManageEditions,
  onSelectEdition,
  onSelectIssue,
  onOpenEditionDialog,
  onOpenIssueDialog,
  onToggleHidden,
  onRequestDelete,
  children,
}: {
  editions: Edition[];
  selectedEdition: Edition | null;
  selectedIssue: Issue | null;
  selectedEditionId: number | null;
  selectedIssueId: string | null;
  canManageEditions: boolean;
  onSelectEdition: (editionId: number | null) => void;
  onSelectIssue: (issueId: string, templateId: number | null) => void;
  onOpenEditionDialog: () => void;
  onOpenIssueDialog: () => void;
  onToggleHidden: (target: ContextTarget) => void;
  onRequestDelete: (target: ContextTarget) => void;
  children?: ReactNode;
}) {
  const t = useTranslations();
  const [showHiddenEditions, setShowHiddenEditions] = useState(false);
  const [showHiddenIssues, setShowHiddenIssues] = useState(false);
  const [mobileEditionsCollapsed, setMobileEditionsCollapsed] = useState(false);
  const [mobileIssuesCollapsed, setMobileIssuesCollapsed] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    target: ContextTarget;
  } | null>(null);
  const [menuStyle, setMenuStyle] = useState<{ top: number; left: number } | null>(null);
  const [menuMounted, setMenuMounted] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const issuesPanelRef = useRef<HTMLDivElement | null>(null);
  const issuesCardRef = useRef<HTMLDivElement | null>(null);
  const workspacePanelRef = useRef<HTMLDivElement | null>(null);
  const workspaceCardRef = useRef<HTMLDivElement | null>(null);
  const editionButtonRefs = useRef(new Map<number, HTMLButtonElement | null>());
  const issueButtonRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const [issuesOffset, setIssuesOffset] = useState(0);
  const [workspaceOffset, setWorkspaceOffset] = useState(0);

  const visibleEditions = canManageEditions ? editions.filter((edition) => !edition.hidden) : editions;
  const hiddenEditions = canManageEditions ? editions.filter((edition) => edition.hidden) : [];
  const issues = selectedEdition?.issues ?? [];
  const nonHiddenIssues = issues.filter((issue) => !issue.hidden);
  const explicitlyHiddenIssues = issues.filter((issue) => issue.hidden);
  const visibleIssues = nonHiddenIssues.slice(0, ISSUE_VISIBLE_LIMIT);
  const autoHiddenIssues = nonHiddenIssues.slice(ISSUE_VISIBLE_LIMIT);
  const hiddenIssues = [...explicitlyHiddenIssues, ...autoHiddenIssues];
  const shouldScrollHiddenIssues = hiddenIssues.length > ISSUE_SCROLL_THRESHOLD;

  useEffect(() => {
    setMenuMounted(true);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(min-width: 1024px)");
    const update = () => {
      setIsDesktop(media.matches);
    };
    update();
    media.addEventListener("change", update);
    return () => {
      media.removeEventListener("change", update);
    };
  }, []);

  useEffect(() => {
    if (selectedEditionId === null) {
      setShowHiddenIssues(false);
      return;
    }
    setShowHiddenIssues(false);
  }, [selectedEditionId]);

  useEffect(() => {
    if (isDesktop) {
      setMobileEditionsCollapsed(false);
      return;
    }
    setMobileEditionsCollapsed(selectedEditionId !== null);
  }, [isDesktop, selectedEditionId]);

  useEffect(() => {
    if (isDesktop) {
      setMobileIssuesCollapsed(false);
      return;
    }
    setMobileIssuesCollapsed(selectedIssueId !== null);
  }, [isDesktop, selectedIssueId]);

  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) {
        return;
      }
      setContextMenu(null);
      setMenuStyle(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setContextMenu(null);
        setMenuStyle(null);
      }
    };
    const handleScroll = () => {
      setContextMenu(null);
      setMenuStyle(null);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleScroll);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleScroll);
    };
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || menuStyle || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const padding = 8;
    const left = Math.min(contextMenu.x, window.innerWidth - rect.width - padding);
    const top = Math.min(contextMenu.y, window.innerHeight - rect.height - padding);
    setMenuStyle({
      left: Math.max(padding, left),
      top: Math.max(padding, top),
    });
  }, [contextMenu, menuStyle]);

  const openContextMenu = (event: ReactMouseEvent, target: ContextTarget) => {
    if (target.kind === "edition" && !canManageEditions) return;
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, target });
    setMenuStyle(null);
  };

  const closeContextMenu = () => {
    setContextMenu(null);
    setMenuStyle(null);
  };

  const handleContextToggleHidden = () => {
    if (!contextMenu) return;
    const { target } = contextMenu;
    closeContextMenu();
    onToggleHidden(target);
  };

  const handleContextDelete = () => {
    if (!contextMenu) return;
    const { target } = contextMenu;
    closeContextMenu();
    onRequestDelete(target);
  };

  const handleSelectEdition = (editionId: number | null) => {
    onSelectEdition(editionId);
    setShowHiddenIssues(false);
  };

  const editionsCollapsed = !isDesktop && mobileEditionsCollapsed && selectedEdition != null;
  const issuesCollapsed = !isDesktop && mobileIssuesCollapsed && selectedIssue != null;

  const setEditionButtonRef = useCallback(
    (editionId: number) => (node: HTMLButtonElement | null) => {
      if (node) {
        editionButtonRefs.current.set(editionId, node);
      } else {
        editionButtonRefs.current.delete(editionId);
      }
    },
    [],
  );

  const setIssueButtonRef = useCallback(
    (issueId: string) => (node: HTMLButtonElement | null) => {
      if (node) {
        issueButtonRefs.current.set(issueId, node);
      } else {
        issueButtonRefs.current.delete(issueId);
      }
    },
    [],
  );

  const updateIssuesOffset = useCallback(() => {
    if (selectedEditionId == null) {
      setIssuesOffset(0);
      return;
    }
    const button = editionButtonRefs.current.get(selectedEditionId);
    const panel = issuesPanelRef.current;
    const card = issuesCardRef.current;
    if (!button || !panel || !card) {
      setIssuesOffset(0);
      return;
    }
    const buttonRect = button.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const cardHeight = card.getBoundingClientRect().height;
    const padding = 28;
    const availableHeight = window.innerHeight - padding * 2;
    if (cardHeight >= availableHeight) {
      // Very tall lists should not slide under the sticky header area.
      setIssuesOffset(0);
      return;
    }
    const desiredOffset = buttonRect.top - panelRect.top;
    const minOffset = padding - panelRect.top;
    const maxOffset = window.innerHeight - padding - cardHeight - panelRect.top;
    let nextOffset = desiredOffset;
    if (minOffset <= maxOffset) {
      nextOffset = Math.min(Math.max(desiredOffset, minOffset), maxOffset);
    } else {
      nextOffset = minOffset;
    }
    setIssuesOffset(nextOffset);
  }, [selectedEditionId]);

  const updateWorkspaceOffset = useCallback(() => {
    if (selectedIssueId == null) {
      setWorkspaceOffset(0);
      return;
    }
    const button = issueButtonRefs.current.get(selectedIssueId);
    const panel = workspacePanelRef.current;
    const card = workspaceCardRef.current;
    if (!button || !panel || !card) {
      setWorkspaceOffset(0);
      return;
    }
    const buttonRect = button.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const cardHeight = card.getBoundingClientRect().height;
    const padding = 28;
    const availableHeight = window.innerHeight - padding * 2;
    if (cardHeight >= availableHeight) {
      setWorkspaceOffset(0);
      return;
    }
    const desiredOffset = buttonRect.top - panelRect.top;
    const minOffset = padding - panelRect.top;
    const maxOffset = window.innerHeight - padding - cardHeight - panelRect.top;
    let nextOffset = desiredOffset;
    if (minOffset <= maxOffset) {
      nextOffset = Math.min(Math.max(desiredOffset, minOffset), maxOffset);
    } else {
      nextOffset = minOffset;
    }
    setWorkspaceOffset(nextOffset);
  }, [selectedIssueId]);

  const listSignature = `${visibleIssues.length}:${hiddenIssues.length}:${showHiddenIssues ? 1 : 0}`;
  const workspaceSignature = `${listSignature}:${selectedIssueId ?? "none"}`;

  useLayoutEffect(() => {
    if (listSignature.length === 0) return;
    updateIssuesOffset();
  }, [listSignature, updateIssuesOffset]);

  useLayoutEffect(() => {
    if (workspaceSignature.length === 0) return;
    updateWorkspaceOffset();
  }, [workspaceSignature, updateWorkspaceOffset]);

  useEffect(() => {
    const handleResize = () => {
      updateIssuesOffset();
      updateWorkspaceOffset();
    };
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
    };
  }, [updateIssuesOffset, updateWorkspaceOffset]);

  useEffect(() => {
    if (selectedIssueId == null) return;
    const card = workspaceCardRef.current;
    if (!card || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      updateWorkspaceOffset();
    });
    observer.observe(card);
    return () => {
      observer.disconnect();
    };
  }, [selectedIssueId, updateWorkspaceOffset]);

  return (
    <TooltipProvider>
      <div className="-mx-4 px-4 py-2 md:-mx-6 md:px-6 lg:sticky lg:top-12 lg:z-20">
        <nav aria-label={t("breadcrumb")} className="text-sm">
          <div className="inline-flex max-w-full rounded-2xl border border-border/50 bg-background/80 px-3 py-1.5 shadow-sm backdrop-blur-sm">
            <ol className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <li>
                <Button
                  type="button"
                  onClick={() => handleSelectEdition(null)}
                  variant="link"
                  className="h-auto p-0 font-medium text-foreground"
                >
                  {t("scanwords")}
                </Button>
              </li>
              {selectedEdition && (
                <>
                  <li aria-hidden className="text-muted-foreground">
                    /
                  </li>
                  <li>
                    <Button
                      type="button"
                      onClick={() => handleSelectEdition(selectedEdition.id)}
                      variant="link"
                      className="h-auto p-0 text-foreground/80"
                    >
                      {selectedEdition.name}
                    </Button>
                  </li>
                </>
              )}
              {selectedIssue && (
                <>
                  <li aria-hidden className="text-muted-foreground">
                    /
                  </li>
                  <li className="text-foreground/80">{selectedIssue.label}</li>
                </>
              )}
            </ol>
          </div>
        </nav>
      </div>

      <div className="mt-3 flex flex-col gap-4 lg:flex-row">
        <aside className="w-full lg:w-50">
          <Card className="bg-background/70">
            <CardHeader className="pb-0">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <span>{t("scanwordsEditions")}</span>
                  <Badge variant="secondary">{visibleEditions.length}</Badge>
                  {canManageEditions && (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-5 text-muted-foreground hover:text-foreground"
                            aria-label={t("scanwordsContextHint")}
                          >
                            <CircleQuestionMark className="size-4" aria-hidden />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">{t("scanwordsContextHint")}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </CardTitle>
                <div className="flex items-center gap-1">
                  {!isDesktop && selectedEdition && (
                    <>
                      <span className="max-w-28 truncate text-xs text-muted-foreground">{selectedEdition.name}</span>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={editionsCollapsed ? t("expand") : t("collapse")}
                        onClick={() => setMobileEditionsCollapsed((prev) => !prev)}
                      >
                        {editionsCollapsed ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
                      </Button>
                    </>
                  )}
                  {canManageEditions && (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label={t("scanwordsCreateEdition")}
                            onClick={onOpenEditionDialog}
                          >
                            <CirclePlus className="size-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">{t("scanwordsCreateEdition")}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className={cn("pt-2", editionsCollapsed && "hidden")}>
              {visibleEditions.length === 0 && hiddenEditions.length === 0 ? (
                <div className="py-6 text-center text-sm text-muted-foreground">{t("scanwordsNoEditions")}</div>
              ) : visibleEditions.length > 0 ? (
                <ul className="grid gap-2">
                  {visibleEditions.map((edition) => {
                    const active = edition.id === selectedEditionId;
                    const count = edition.issues.length;
                    return (
                      <li key={edition.id}>
                        <Button
                          type="button"
                          asChild
                          variant="ghost"
                          className={cn(
                            "h-auto w-full justify-center rounded-lg border px-3 py-2 text-left transition",
                            active
                              ? "border-primary/30 bg-primary/10 shadow-sm"
                              : "border-border/60 bg-background/60 hover:border-primary/30 hover:bg-muted/60",
                          )}
                        >
                          <button
                            type="button"
                            ref={setEditionButtonRef(edition.id)}
                            onClick={() => handleSelectEdition(edition.id)}
                            onContextMenu={(event) =>
                              openContextMenu(event, {
                                kind: "edition",
                                id: edition.id,
                                label: edition.name,
                                hidden: false,
                              })
                            }
                            aria-pressed={active}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-sm font-medium">{edition.name}</span>
                              <Badge variant="secondary" className="ml-2">
                                {count}
                              </Badge>
                            </div>
                          </button>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {hiddenEditions.length > 0 && (
                <div className="mt-3 border-t border-dashed pt-3">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setShowHiddenEditions((prev) => !prev)}
                    aria-label={t("scanwordsHiddenToggleAria", { count: hiddenEditions.length })}
                    className="h-auto w-full justify-between rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground transition hover:border-primary/30 hover:bg-muted/40"
                  >
                    <span className="text-sm font-medium">{t("scanwordsHiddenToggle")}</span>
                    <Badge variant="secondary" className="ml-2">
                      {hiddenEditions.length}
                    </Badge>
                  </Button>
                  {showHiddenEditions && (
                    <ul className="mt-2 grid gap-2">
                      {hiddenEditions.map((edition) => (
                        <li key={edition.id}>
                          <Button
                            type="button"
                            variant="ghost"
                            onContextMenu={(event) =>
                              openContextMenu(event, {
                                kind: "edition",
                                id: edition.id,
                                label: edition.name,
                                hidden: true,
                              })
                            }
                            className="h-auto w-full justify-center rounded-lg border border-dashed px-3 py-2 text-left text-muted-foreground transition hover:border-primary/30 hover:bg-muted/40"
                            aria-label={t("scanwordsHiddenEditionAria", { name: edition.name })}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-sm font-medium">{edition.name}</span>
                              <Badge variant="outline" className="ml-2">
                                {edition.issues.length}
                              </Badge>
                            </div>
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </aside>

        <div
          ref={issuesPanelRef}
          className={cn(
            "w-full min-w-0 lg:transition-[width,opacity,transform] lg:duration-300",
            selectedEdition
              ? "opacity-100 lg:w-50 lg:translate-x-0"
              : "hidden opacity-0 lg:block lg:w-0 lg:-translate-x-6 lg:overflow-hidden",
          )}
          aria-hidden={!selectedEdition}
        >
          <div
            className="transition-transform duration-300"
            style={selectedEdition && isDesktop ? { transform: `translateY(${issuesOffset}px)` } : undefined}
            ref={issuesCardRef}
          >
            <Card className="bg-background/70">
              <CardHeader className="pb-0">
                <CardTitle className="flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2">
                    <span>{t("scanwordsIssues")}</span>
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-5 text-muted-foreground hover:text-foreground"
                            aria-label={t("scanwordsContextHint")}
                          >
                            <CircleQuestionMark className="size-4" aria-hidden />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">{t("scanwordsContextHint")}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                  <div className="flex items-center gap-1">
                    {!isDesktop && selectedIssue && (
                      <>
                        <span className="max-w-24 truncate text-xs text-muted-foreground">{selectedIssue.label}</span>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={issuesCollapsed ? t("expand") : t("collapse")}
                          onClick={() => setMobileIssuesCollapsed((prev) => !prev)}
                        >
                          {issuesCollapsed ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
                        </Button>
                      </>
                    )}
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label={t("scanwordsCreateIssue")}
                            disabled={!selectedEdition}
                            onClick={onOpenIssueDialog}
                          >
                            <CirclePlus className="size-4" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">{t("scanwordsCreateIssue")}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                </CardTitle>
              </CardHeader>
              <CardContent className={cn("pt-2", issuesCollapsed && "hidden")}>
                {!selectedEdition ? (
                  <div className="py-6 text-center text-sm text-muted-foreground">{t("scanwordsSelectEdition")}</div>
                ) : visibleIssues.length === 0 && hiddenIssues.length === 0 ? (
                  <div className="py-6 text-center text-sm text-muted-foreground">{t("scanwordsNoIssues")}</div>
                ) : visibleIssues.length > 0 ? (
                  <div>
                    <ul className="grid grid-cols-1 gap-2">
                      {visibleIssues.map((issue) => {
                        const active = issue.id === selectedIssueId;
                        return (
                          <li key={issue.id}>
                            <IssueListButton
                              ref={setIssueButtonRef(issue.id)}
                              label={issue.label}
                              onClick={() => onSelectIssue(issue.id, issue.filterTemplateId ?? null)}
                              onContextMenu={(event) =>
                                openContextMenu(event, {
                                  kind: "issue",
                                  id: issue.id,
                                  label: issue.label,
                                  hidden: false,
                                })
                              }
                              aria-pressed={active}
                              className={
                                active
                                  ? "border-emerald-400/40 bg-emerald-400/10 shadow-sm"
                                  : "border-border/60 bg-background/60 hover:border-emerald-400/40 hover:bg-muted/60"
                              }
                            />
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
                {selectedEdition && hiddenIssues.length > 0 && (
                  <div className="mt-3 border-t border-dashed pt-3">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setShowHiddenIssues((prev) => !prev)}
                      aria-label={t("scanwordsHiddenToggleAria", { count: hiddenIssues.length })}
                      className="h-auto w-full justify-between rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground transition hover:border-emerald-400/40 hover:bg-muted/40"
                    >
                      <span className="text-sm font-medium">{t("scanwordsHiddenToggle")}</span>
                      <Badge variant="secondary" className="ml-2">
                        {hiddenIssues.length}
                      </Badge>
                    </Button>
                    {showHiddenIssues && (
                      <div
                        className={cn("mt-2", shouldScrollHiddenIssues && "overflow-y-auto pr-1")}
                        style={shouldScrollHiddenIssues ? { maxHeight: ISSUE_SCROLL_MAX_HEIGHT } : undefined}
                      >
                        <ul className="grid grid-cols-1 gap-2">
                          {hiddenIssues.map((issue) => (
                            <li key={issue.id}>
                              <IssueListButton
                                label={issue.label}
                                onContextMenu={(event) =>
                                  openContextMenu(event, {
                                    kind: "issue",
                                    id: issue.id,
                                    label: issue.label,
                                    hidden: issue.hidden,
                                  })
                                }
                                className="border-dashed text-muted-foreground hover:border-emerald-400/40 hover:bg-muted/40"
                                aria-label={t("scanwordsHiddenIssueAria", { label: issue.label })}
                              />
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>

        <div
          ref={workspacePanelRef}
          className={cn(
            "min-w-0 flex-1 lg:transition-[opacity,transform] lg:duration-300",
            selectedIssue ? "opacity-100 lg:translate-x-0" : "hidden opacity-0 lg:block lg:-translate-x-6",
          )}
          aria-hidden={!selectedIssue}
        >
          <div
            className="transition-transform duration-300"
            style={selectedIssue && isDesktop ? { transform: `translateY(${workspaceOffset}px)` } : undefined}
            ref={workspaceCardRef}
          >
            {children}
          </div>
        </div>
      </div>

      {menuMounted &&
        contextMenu &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{
              top: menuStyle?.top ?? contextMenu.y,
              left: menuStyle?.left ?? contextMenu.x,
            }}
            className="fixed z-50 min-w-[180px] rounded-md border bg-popover p-1 text-sm shadow-lg"
          >
            <Button
              type="button"
              variant="ghost"
              role="menuitem"
              onClick={handleContextToggleHidden}
              className="h-auto w-full justify-start rounded px-2 py-1.5 text-left font-normal hover:bg-muted"
            >
              {contextMenu.target.hidden ? t("scanwordsContextUnhide") : t("scanwordsContextHide")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              role="menuitem"
              onClick={handleContextDelete}
              className="h-auto w-full justify-start rounded px-2 py-1.5 text-left font-normal text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              {t("scanwordsContextDelete")}
            </Button>
          </div>,
          document.body,
        )}
    </TooltipProvider>
  );
}
