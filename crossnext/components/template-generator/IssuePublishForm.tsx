"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type PublishIssueOption = { id: string; name: string };
export type PublishEditionOption = { id: number; name: string; issues: PublishIssueOption[] };

const issueNumberSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((label) => label !== "." && label !== ".."),
});
const NO_SELECTION = "none";

export function IssuePublishForm({
  editions,
  dictionaryName,
  busy,
  onCreate,
  onPublish,
}: {
  editions: PublishEditionOption[];
  dictionaryName?: string;
  busy: boolean;
  onCreate: (editionId: number, label: string) => Promise<string | undefined>;
  onPublish: (issueId: string) => Promise<void>;
}) {
  const t = useTranslations("issueTemplateGenerator");
  const inputId = useId();
  const editionSelectId = useId();
  const issueSelectId = useId();
  const [editionId, setEditionId] = useState("");
  const [issueId, setIssueId] = useState("");
  const [creating, setCreating] = useState(false);
  const { register, handleSubmit, reset, formState } = useForm<z.infer<typeof issueNumberSchema>>({
    resolver: zodResolver(issueNumberSchema),
    defaultValues: { label: "" },
  });
  const edition = editions.find(({ id }) => String(id) === editionId);
  const issue = edition?.issues.find(({ id }) => id === issueId);
  const disabled = busy || formState.isSubmitting;

  if (!editions.length) return <p className="text-sm text-muted-foreground">{t("noPublishEditions")}</p>;

  const createIssue = handleSubmit(async ({ label }) => {
    if (!edition || busy) return;
    const id = await onCreate(edition.id, label);
    if (id) {
      setIssueId(id);
      setCreating(false);
      reset();
    }
  });

  return (
    <div className="grid min-w-0 gap-4">
      {dictionaryName && (
        <dl className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md bg-muted/50 px-3 py-2 text-sm">
          <dt className="text-muted-foreground">{t("dictionary")}</dt>
          <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">{dictionaryName}</dd>
        </dl>
      )}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={editionSelectId} className="font-normal">
            {t("targetEdition")}
          </Label>
          <Select
            value={editionId || NO_SELECTION}
            disabled={disabled}
            onValueChange={(value) => {
              setEditionId(value === NO_SELECTION ? "" : value);
              setIssueId("");
              setCreating(false);
              reset();
            }}
          >
            <SelectTrigger id={editionSelectId} className="w-full min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_SELECTION}>{t("targetEdition")}</SelectItem>
              {editions.map(({ id, name }) => (
                <SelectItem key={id} value={String(id)}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={issueSelectId} className="font-normal">
            {t("targetIssue")}
          </Label>
          <Select
            value={issueId || NO_SELECTION}
            disabled={disabled || creating || !edition?.issues.length}
            onValueChange={(value) => setIssueId(value === NO_SELECTION ? "" : value)}
          >
            <SelectTrigger id={issueSelectId} className="w-full min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_SELECTION}>{t("targetIssue")}</SelectItem>
              {edition?.issues.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {edition && creating && (
        <form className="grid min-w-0 gap-2 rounded-md border p-3" onSubmit={createIssue}>
          <Label htmlFor={inputId} className="font-normal">
            {t("publishIssueNumber")}
          </Label>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Input
              id={inputId}
              className="min-w-0 flex-1"
              maxLength={64}
              disabled={disabled}
              aria-invalid={Boolean(formState.errors.label)}
              aria-describedby={formState.errors.label ? `${inputId}-error` : undefined}
              {...register("label")}
            />
            <Button type="submit" disabled={disabled}>
              {t("createPublishIssue")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                setCreating(false);
                reset();
              }}
            >
              {t("back")}
            </Button>
          </div>
          {formState.errors.label && (
            <p id={`${inputId}-error`} role="alert" className="text-sm text-destructive">
              {t("invalidPublishIssueNumber")}
            </p>
          )}
        </form>
      )}
      {edition && !creating && !edition.issues.length && (
        <p className="text-sm text-muted-foreground">{t("noPublishIssues")}</p>
      )}
      <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
        {edition && !creating && (
          <Button type="button" variant="outline" disabled={disabled} onClick={() => setCreating(true)}>
            {t("newPublishIssue")}
          </Button>
        )}
        <Button
          type="button"
          disabled={disabled || creating || !issue}
          onClick={() => {
            if (issue) void onPublish(issue.id);
          }}
        >
          {t("appendIssue")}
        </Button>
      </div>
    </div>
  );
}
