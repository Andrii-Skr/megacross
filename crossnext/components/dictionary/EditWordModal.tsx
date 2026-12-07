"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getActionErrorMeta } from "@/lib/action-error";
import { fetcher } from "@/lib/fetcher";
import { z } from "@/lib/zodClient";

export function EditWordModal({
  open,
  onOpenChange,
  wordId,
  initialValue,
  initialIsImageable = false,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  wordId: string;
  initialValue: string;
  initialIsImageable?: boolean;
  onSaved?: () => void;
}) {
  const t = useTranslations();

  const schema = z.object({
    isImageable: z.boolean(),
    word_text: z.string().min(1, t("wordRequired")),
    note: z.string().max(512).optional().or(z.literal("")),
  });
  type FormValues = z.input<typeof schema>;

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    reset,
    watch,
    setValue,
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { word_text: initialValue, note: "", isImageable: initialIsImageable },
    values: { word_text: initialValue, note: "", isImageable: initialIsImageable },
  });

  const onSubmit = handleSubmit(async (values) => {
    try {
      await fetcher(`/api/dictionary/word/${wordId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          word_text: values.word_text.trim(),
          isImageable: values.isImageable,
          note: (values.note || "").trim() || undefined,
        }),
      });
      onSaved?.();
      onOpenChange(false);
      reset();
    } catch (e: unknown) {
      const { code, status } = getActionErrorMeta(e);
      if (status === 403) toast.error(t("forbidden"));
      else if (code === "PENDING_WORD_EDIT_EXISTS") toast.error(t("wordChangeQueued"));
      else toast.error(t("saveError"));
    }
  });

  const wordIdLabel = useId();
  const noteId = useId();

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) reset({ word_text: initialValue, note: "", isImageable: initialIsImageable });
        onOpenChange(v);
      }}
    >
      <DialogContent className="sm:max-w-[600px]" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t("editWord")}</DialogTitle>
        </DialogHeader>
        <div className="sm:hidden mb-2 flex justify-center gap-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            {t("cancel")}
          </Button>
          <Button size="sm" onClick={onSubmit} disabled={isSubmitting}>
            {t("save")}
          </Button>
        </div>
        <div className="grid gap-3">
          <Label htmlFor={`${wordIdLabel}-imageable`} className="font-normal">
            <Checkbox
              id={`${wordIdLabel}-imageable`}
              checked={watch("isImageable")}
              onCheckedChange={(value) => setValue("isImageable", value === true, { shouldDirty: true })}
              disabled={isSubmitting}
            />
            {t("wordIsImageable")}
          </Label>
          <div className="grid gap-1">
            <span className="text-sm text-muted-foreground" id={`${wordIdLabel}-label`}>
              {t("word")}
            </span>
            <Input
              id={wordIdLabel}
              aria-labelledby={`${wordIdLabel}-label`}
              aria-invalid={!!errors.word_text}
              disabled={isSubmitting}
              {...register("word_text")}
            />
            {errors.word_text && <span className="text-xs text-destructive">{errors.word_text.message}</span>}
          </div>
          <div className="grid gap-1">
            <span className="text-sm text-muted-foreground" id={`${noteId}-label`}>
              {t("note")}
            </span>
            <Input id={noteId} aria-labelledby={`${noteId}-label`} disabled={isSubmitting} {...register("note")} />
          </div>
        </div>
        <DialogFooter className="hidden sm:flex">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={isSubmitting}>
            {t("cancel")}
          </Button>
          <Button onClick={onSubmit} disabled={isSubmitting}>
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
