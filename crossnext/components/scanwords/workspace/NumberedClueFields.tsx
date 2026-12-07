"use client";

import {
  getMissingNumberedClueNumbers,
  hasDuplicateNumberedClueWords,
  NUMBERED_CLUE_NUMBERS,
  type NumberedClueSetup,
  type NumberedClueWord,
} from "@megacross/cross-clues";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

type Suggestion = { id: string; word_text: string };

function NumberedWordInput({
  number,
  selected,
  queryParams,
  reserved,
  onSelect,
}: {
  number: number;
  selected?: NumberedClueWord;
  queryParams: string | null;
  reserved: ReadonlySet<string>;
  onSelect: (word: NumberedClueWord | null) => void;
}) {
  const t = useTranslations();
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [result, setResult] = useState<{ key: string; items: Suggestion[]; failed?: boolean } | null>(null);
  const prefix = draft?.trim() ?? "";
  const params = queryParams === null ? null : new URLSearchParams(queryParams);
  if (prefix) params?.set("wordPrefix", prefix);
  const requestKey = focused && /^\p{L}+$/u.test(prefix) && params ? params.toString() : null;

  useEffect(() => {
    if (requestKey === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/dictionary?${requestKey}`, { signal: controller.signal });
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as { items: Suggestion[] };
        if (!controller.signal.aborted) setResult({ key: requestKey, items: data.items });
      } catch {
        if (!controller.signal.aborted) setResult({ key: requestKey, items: [], failed: true });
      }
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [requestKey]);

  const currentResult = result?.key === requestKey ? result : null;
  const options = (currentResult?.items ?? []).filter((item) => !reserved.has(item.word_text.trim().toUpperCase()));
  const choose = (item: Suggestion) => {
    onSelect({ number, wordId: item.id, word: item.word_text });
    setDraft(null);
    setActiveIndex(-1);
  };
  const expanded = options.length > 0;
  const label = t("scanwordsNumberedClueWord", { number });
  const activeOptionId = expanded && options[activeIndex] ? `${id}-option-${activeIndex}` : undefined;

  useEffect(() => {
    if (activeOptionId) document.getElementById(activeOptionId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeOptionId]);

  return (
    <div className="relative flex min-w-0 items-center gap-2">
      <Label htmlFor={id} className="block w-3 shrink-0 text-center text-xs">
        {number}
      </Label>
      <Input
        id={id}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? `${id}-options` : undefined}
        aria-activedescendant={activeOptionId}
        autoComplete="off"
        disabled={queryParams === null}
        value={draft ?? selected?.word ?? ""}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (event.currentTarget.parentElement?.contains(event.relatedTarget)) return;
          setFocused(false);
          setDraft(null);
          setActiveIndex(-1);
        }}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setActiveIndex(-1);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            if (draft !== null) event.stopPropagation();
            setDraft(null);
            setActiveIndex(-1);
          } else if (expanded && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            const offset = event.key === "ArrowDown" ? 1 : -1;
            setActiveIndex((index) =>
              index < 0 && offset < 0 ? options.length - 1 : (index + offset + options.length) % options.length,
            );
          } else if (event.key === "Enter" && options[activeIndex]) {
            event.preventDefault();
            choose(options[activeIndex]);
          }
        }}
      />
      {selected && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t("scanwordsNumberedClueClear", { number })}
          onClick={() => {
            setDraft(null);
            onSelect(null);
          }}
        >
          ×
        </Button>
      )}
      {requestKey !== null && (
        <div className="absolute inset-x-5 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-md">
          {expanded ? (
            <div id={`${id}-options`} role="listbox" aria-label={label}>
              {options.map((item, index) => (
                <Button
                  key={item.id}
                  id={`${id}-option-${index}`}
                  type="button"
                  variant="ghost"
                  role="option"
                  aria-selected={index === activeIndex}
                  tabIndex={-1}
                  className={cn(
                    "block h-auto w-full rounded-none px-2 py-1.5 text-left font-normal",
                    index === activeIndex && "bg-accent",
                  )}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(item)}
                >
                  {item.word_text}
                </Button>
              ))}
            </div>
          ) : (
            <output className="block px-2 py-1.5 text-sm text-muted-foreground">
              {t(
                currentResult?.failed
                  ? "scanwordsNumberedClueSearchError"
                  : currentResult
                    ? "scanwordsNumberedClueNoWords"
                    : "scanwordsNumberedClueSearching",
              )}
            </output>
          )}
        </div>
      )}
    </div>
  );
}

export function NumberedClueFields({
  setup,
  queryParams,
  onChange,
}: {
  setup?: NumberedClueSetup;
  queryParams: string | null;
  onChange: (setup: NumberedClueSetup) => void;
}) {
  const t = useTranslations();
  const id = useId();
  const words = setup?.words ?? [];
  const missing = setup?.enabled ? getMissingNumberedClueNumbers(setup) : [];

  return (
    <div className="grid gap-2 border-t pt-2">
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={setup?.enabled ?? false}
          onCheckedChange={(checked) => onChange({ enabled: checked === true, words })}
        />
        <Label htmlFor={id} className="text-xs">
          1-8
        </Label>
      </div>
      {setup?.enabled && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {NUMBERED_CLUE_NUMBERS.map((number) => {
              const others = words.filter((word) => word.number !== number);
              return (
                <NumberedWordInput
                  key={number}
                  number={number}
                  queryParams={queryParams}
                  selected={words.find((word) => word.number === number)}
                  reserved={new Set(others.map(({ word }) => word))}
                  onSelect={(word) => onChange({ enabled: true, words: word ? [...others, word] : others })}
                />
              );
            })}
          </div>
          {queryParams === null && (
            <p className="text-xs text-muted-foreground">{t("scanwordsNumberedClueSearchUnavailable")}</p>
          )}
          {missing.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t("scanwordsNumberedClueMissing", { numbers: missing.join(", ") })}
            </p>
          )}
          {hasDuplicateNumberedClueWords(setup) && (
            <p className="text-xs text-destructive">{t("scanwordsNumberedClueDuplicates")}</p>
          )}
        </>
      )}
    </div>
  );
}
