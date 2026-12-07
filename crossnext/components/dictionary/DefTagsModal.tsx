"use client";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { type TagOption, TagSelector } from "@/components/tags/TagSelector";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getActionErrorMeta } from "@/lib/action-error";
import { fetcher } from "@/lib/fetcher";

export function DefTagsModal({
  defId,
  open,
  onOpenChange,
  onSaved,
  trigger,
}: {
  defId: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSaved?: () => void;
  trigger: ReactNode;
}) {
  const t = useTranslations();
  const [loading, setLoading] = useState(false);
  const [initialTags, setInitialTags] = useState<TagOption[]>([]);
  const [tags, setTags] = useState<TagOption[]>([]);
  const [saving, setSaving] = useState(false);

  const saveDisabled = useMemo(() => {
    const initialIds = new Set(initialTags.map((t) => t.id));
    const currentIds = new Set(tags.map((t) => t.id));
    const additions = tags.filter((t) => !initialIds.has(t.id));
    const removals = initialTags.filter((t) => !currentIds.has(t.id));
    return saving || loading || (additions.length === 0 && removals.length === 0);
  }, [initialTags, tags, loading, saving]);

  const loadCurrent = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetcher<{ items: TagOption[] }>(`/api/dictionary/def/${defId}/tags`);
      setInitialTags(res.items);
      setTags(res.items);
    } catch (e: unknown) {
      const { status } = getActionErrorMeta(e);
      if (status === 403) toast.error(t("forbidden"));
      else toast.error(t("saveError"));
    } finally {
      setLoading(false);
    }
  }, [defId, t]);

  useEffect(() => {
    if (open) {
      // Reset transient UI and show loading before fetching fresh data
      setInitialTags([]);
      setTags([]);
      setLoading(true);
      void loadCurrent();
    } else {
      // clear staged state when closing
      setInitialTags([]);
      setTags([]);
    }
  }, [open, loadCurrent]);

  async function saveChanges() {
    const initialIds = new Set(initialTags.map((t) => t.id));
    const currentIds = new Set(tags.map((t) => t.id));
    const additions = tags.filter((t) => !initialIds.has(t.id));
    const removals = initialTags.filter((t) => !currentIds.has(t.id));
    if (additions.length === 0 && removals.length === 0) return;
    try {
      setSaving(true);
      await Promise.all([
        ...additions.map(({ id: tagId }) =>
          fetcher(`/api/dictionary/def/${defId}/tags`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tagId }),
          }),
        ),
        ...removals.map(({ id: tagId }) =>
          fetcher(`/api/dictionary/def/${defId}/tags?tagId=${tagId}`, {
            method: "DELETE",
          }),
        ),
      ]);
      await loadCurrent();
      toast.success(t("save"));
      onOpenChange(false);
      onSaved?.();
    } catch (e: unknown) {
      const { status } = getActionErrorMeta(e);
      if (status === 403) toast.error(t("forbidden"));
      else toast.error(t("saveError"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger}
      <DialogContent className="gap-0 p-4 sm:max-w-[640px]" showCloseButton={false} aria-describedby={undefined}>
        <DialogHeader className="mb-3 items-center sm:flex-row sm:items-start sm:justify-between">
          <DialogTitle className="font-medium leading-normal">{t("tags")}</DialogTitle>
          <div className="flex justify-center gap-2 sm:hidden">
            <DialogClose asChild>
              <Button type="button" variant="outline" size="sm">
                {t("cancel")}
              </Button>
            </DialogClose>
            <Button type="button" size="sm" onClick={saveChanges} disabled={saveDisabled}>
              {t("save")}
            </Button>
          </div>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-2">
            <TagSelector
              selected={tags}
              onChange={(next) => setTags(next)}
              labelKey="tags"
              placeholderKey="addTagsPlaceholder"
              createLabelKey="createTagNamed"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            {tags.map((tg) => (
              <Badge key={tg.id} variant="outline" className="rounded py-1 font-normal">
                <span className="mb-1 h-3">{tg.name}</span>
                <Button
                  type="button"
                  variant={"ghost"}
                  className="inline-flex h-4 w-4 items-center justify-center p-0 text-muted-foreground hover:text-foreground"
                  onClick={() => setTags((prev) => prev.filter((t) => t.id !== tg.id))}
                  aria-label={t("delete")}
                >
                  ×
                </Button>
              </Badge>
            ))}
            {loading && <span className="text-xs text-muted-foreground">…</span>}
          </div>
        </div>
        <DialogFooter className="mt-4 hidden sm:flex">
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              {t("cancel")}
            </Button>
          </DialogClose>
          <Button type="button" onClick={saveChanges} disabled={saveDisabled}>
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
