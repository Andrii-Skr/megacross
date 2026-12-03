"use client";

import type { NumberedClueSetup } from "@megacross/cross-clues";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getScanwordTemplateSetupPreviewAction, saveScanwordTemplateSetupAction } from "@/app/actions/scanwords";
import {
  buildTemplateSetupPayload,
  mapTemplateSetupByKey,
  normalizeTemplateSetupPayload,
  type TemplateSetupFixedSlot,
  type TemplateSetupPayload,
  type TemplateSetupPreviewPayload,
  type TemplateSetupTemplate,
} from "../model";

type UseScanwordTemplateSetupParams = {
  selectedIssueId: string | null;
  reloadToken: string;
};

const TEMPLATE_SETUP_AUTOSAVE_DELAY_MS = 700;

type PendingSave = {
  payload: TemplateSetupPayload | null;
  timer: number | null;
  writing: boolean;
  error: string | null;
};

type SetupRequest = { issueId: string; reloadToken: string };

type SetupView = {
  request: SetupRequest;
  preview: TemplateSetupPreviewPayload | null;
  payload: TemplateSetupPayload | null;
  error: string | null;
};

export function useScanwordTemplateSetup({ selectedIssueId, reloadToken }: UseScanwordTemplateSetupParams) {
  const [view, setView] = useState<SetupView | null>(null);
  const currentView = useRef<SetupView | null>(null);
  const pendingSaves = useRef(new Map<string, PendingSave>());
  const request = useMemo(
    () => (selectedIssueId ? { issueId: selectedIssueId, reloadToken } : null),
    [selectedIssueId, reloadToken],
  );
  const activeView = view?.request === request ? view : null;
  const templateSetup = activeView?.payload ?? null;
  const templateMap = useMemo(() => mapTemplateSetupByKey(templateSetup), [templateSetup]);

  const showView = useCallback((next: SetupView) => {
    currentView.current = next;
    setView(next);
  }, []);

  useEffect(() => {
    if (!request) return;
    const { issueId } = request;
    let cancelled = false;
    const pendingAtLoad = pendingSaves.current.get(issueId);
    void getScanwordTemplateSetupPreviewAction({ issueId }).then(
      (preview) => {
        if (cancelled) return;
        const pending = pendingSaves.current.get(issueId) ?? pendingAtLoad;
        showView({
          request,
          preview,
          payload: pending ? pending.payload : (preview?.templateSetup ?? null),
          error: pending?.error ?? null,
        });
      },
      (error: unknown) => {
        if (cancelled) return;
        showView({
          request,
          preview: null,
          payload: null,
          error: error instanceof Error ? error.message : "Failed to load template setup",
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [request, showView]);

  const scheduleSave = useCallback(
    function schedule(issueId: string, pending: PendingSave) {
      if (pending.writing) return;
      if (pending.timer !== null) window.clearTimeout(pending.timer);
      pending.timer = window.setTimeout(async () => {
        pending.timer = null;
        pending.writing = true;
        const payload = pending.payload;
        try {
          await saveScanwordTemplateSetupAction({ issueId, templateSetup: payload });
          if (pending.payload === payload) pendingSaves.current.delete(issueId);
        } catch (error) {
          if (pending.payload === payload) {
            pending.error = error instanceof Error ? error.message : "Failed to save template setup";
            const active = currentView.current;
            if (active?.request.issueId === issueId) showView({ ...active, error: pending.error });
          }
        } finally {
          pending.writing = false;
          if (pending.payload !== payload) schedule(issueId, pending);
        }
      }, TEMPLATE_SETUP_AUTOSAVE_DELAY_MS);
    },
    [showView],
  );

  const updateTemplate = useCallback(
    (templateKey: string, updater: (current: TemplateSetupTemplate | null) => TemplateSetupTemplate | null) => {
      const active = currentView.current;
      if (active?.request !== request || !active.preview) return;
      const { issueId } = active.request;
      const currentMap = mapTemplateSetupByKey(active.payload);
      const nextValue = updater(currentMap.get(templateKey) ?? null);
      if (nextValue) currentMap.set(templateKey, nextValue);
      else currentMap.delete(templateKey);
      const payload = buildTemplateSetupPayload([...currentMap.values()]);
      const pending = pendingSaves.current.get(issueId) ?? { payload, timer: null, writing: false, error: null };
      pending.payload = payload;
      pending.error = null;
      pendingSaves.current.set(issueId, pending);
      showView({ ...active, payload, error: null });
      scheduleSave(issueId, pending);
    },
    [request, scheduleSave, showView],
  );

  const setKeyword = useCallback(
    (templateKey: string, keyword: string) => {
      updateTemplate(templateKey, (current) => {
        const normalized =
          normalizeTemplateSetupPayload({
            version: 1,
            templates: [
              {
                ...current,
                templateKey,
                keyword,
                fixedSlots: current?.fixedSlots ?? [],
              },
            ],
          })?.templates[0] ?? null;
        return normalized;
      });
    },
    [updateTemplate],
  );

  const setFixedSlot = useCallback(
    (templateKey: string, fixedSlot: TemplateSetupFixedSlot | null) => {
      updateTemplate(templateKey, (current) => {
        const nextSlots = new Map<number, TemplateSetupFixedSlot>(
          (current?.fixedSlots ?? []).map((item) => [item.slotId, item]),
        );
        if (fixedSlot) nextSlots.set(fixedSlot.slotId, fixedSlot);
        const normalized =
          normalizeTemplateSetupPayload({
            version: 1,
            templates: [
              {
                ...current,
                templateKey,
                keyword: current?.keyword ?? null,
                fixedSlots: [...nextSlots.values()],
              },
            ],
          })?.templates[0] ?? null;
        return normalized;
      });
    },
    [updateTemplate],
  );

  const clearFixedSlot = useCallback(
    (templateKey: string, slotId: number) => {
      updateTemplate(templateKey, (current) => {
        const nextSlots = (current?.fixedSlots ?? []).filter((item) => item.slotId !== slotId);
        const normalized =
          normalizeTemplateSetupPayload({
            version: 1,
            templates: [
              {
                ...current,
                templateKey,
                keyword: current?.keyword ?? null,
                fixedSlots: nextSlots,
              },
            ],
          })?.templates[0] ?? null;
        return normalized;
      });
    },
    [updateTemplate],
  );

  const setNumberedClues = useCallback(
    (templateKey: string, numberedClues: NumberedClueSetup) => {
      updateTemplate(templateKey, (current) => ({
        templateKey,
        keyword: current?.keyword ?? null,
        fixedSlots: current?.fixedSlots ?? [],
        numberedClues,
      }));
    },
    [updateTemplate],
  );

  return {
    templates: activeView?.preview?.templates ?? [],
    templateSetup,
    templateMap,
    loading: Boolean(request && !activeView),
    ready: Boolean(activeView?.preview),
    error: activeView?.error ?? null,
    setKeyword,
    setNumberedClues,
    setFixedSlot,
    clearFixedSlot,
  };
}
