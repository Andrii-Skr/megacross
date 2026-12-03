"use client";

import { Check, Copy, Download } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function CopySecretButton({ value, label }: { value: string; label: string }) {
  const t = useTranslations("twoFactor");
  const [status, setStatus] = useState<"copied" | "copyFailed" | null>(null);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-9 whitespace-normal py-2 text-left"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setStatus("copied");
          } catch {
            setStatus("copyFailed");
          }
        }}
      >
        {status === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {label}
      </Button>
      {status && <output className="text-sm text-muted-foreground">{t(status)}</output>}
    </div>
  );
}

export function RecoveryCodes({ codes }: { codes: string[] }) {
  const t = useTranslations("twoFactor");

  function download() {
    const href = URL.createObjectURL(new Blob([`${codes.join("\n")}\n`], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = href;
    link.download = "crossnext-recovery-codes.txt";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1_000);
  }

  return (
    <section className="grid min-w-0 gap-3.5">
      <div className="grid gap-1.5">
        <h2 className="text-lg font-semibold tracking-tight">{t("recoveryCodesTitle")}</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{t("recoveryCodesIntro")}</p>
      </div>
      <ul
        data-testid="recovery-codes"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-px overflow-hidden rounded-xl border border-border/65 bg-border/45 font-mono text-xs sm:text-[0.8rem]"
      >
        {codes.map((code) => (
          <li className="min-w-0 bg-background px-2.5 py-2.5 break-all sm:px-3" key={code}>
            {code}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-start gap-2">
        <CopySecretButton value={codes.join("\n")} label={t("copyCodes")} />
        <Button type="button" variant="outline" className="h-auto min-h-9 whitespace-normal py-2" onClick={download}>
          <Download aria-hidden="true" />
          {t("downloadCodes")}
        </Button>
      </div>
    </section>
  );
}
