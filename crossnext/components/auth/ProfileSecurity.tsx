"use client";

import { ArrowRight, KeyRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { RecoveryCodes } from "@/components/auth/RecoveryCodes";
import { SecurityProofForm } from "@/components/auth/SecurityProofForm";
import { requestTwoFactor, type TwoFactorMode } from "@/components/auth/twoFactorClient";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Operation = "regenerate" | "disable";

type Profile = {
  mode: TwoFactorMode;
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesRemaining: number;
  resetRequired: boolean;
  requiresActivation: boolean;
};

export function ProfileSecurity({ profile }: { profile: Profile }) {
  const t = useTranslations("twoFactor");
  const format = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const [operation, setOperation] = useState<Operation | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);
  const enrollmentHref = `/${locale}/auth/enroll?${new URLSearchParams({ profile: "1", callbackUrl: `/${locale}/profile/security` })}`;

  const canEnroll = !profile.enabled && profile.mode === "OPTIONAL";

  function closeDialog() {
    setOperation(null);
    if (codes) {
      setCodes(null);
      router.refresh();
    }
  }

  return (
    <section
      aria-labelledby="security-factor-title"
      className="overflow-hidden rounded-[1.5rem] border border-border/60 bg-card shadow-sm motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300"
    >
      <div className="grid md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div className="grid content-start gap-3 border-b border-border/50 bg-muted/55 p-5 sm:p-7 md:border-r md:border-b-0">
          <Badge variant="secondary" className={profile.enabled ? "gap-1.5 bg-primary/10 text-primary" : "gap-1.5"}>
            <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
            {t(profile.enabled ? "enabled" : profile.resetRequired ? "resetRequired" : "notConfigured")}
          </Badge>
          <h2 id="security-factor-title" className="text-balance text-xl font-semibold tracking-tight sm:text-2xl">
            {t("title")}
          </h2>
          {canEnroll && <p className="text-sm leading-relaxed text-muted-foreground">{t("enrollIntro")}</p>}
          {profile.mode === "DISABLED" && (
            <p className="text-sm leading-relaxed text-muted-foreground">{t("modeDisabledHint")}</p>
          )}
        </div>

        <div className="grid min-w-0 gap-5 p-5 sm:p-7">
          <dl className="divide-y divide-border/50 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 pb-3">
              <dt className="text-muted-foreground">{t("policyTitle")}</dt>
              <dd className="font-medium">{t(`mode.${profile.mode}`)}</dd>
            </div>
            {profile.enabledAt && (
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3">
                <dt className="text-muted-foreground">{t("enabledAt")}</dt>
                <dd className="font-medium">{format.dateTime(new Date(profile.enabledAt), { dateStyle: "medium" })}</dd>
              </div>
            )}
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 pt-3">
              <dt className="text-muted-foreground">{t("codesRemaining")}</dt>
              <dd className="font-mono font-medium tabular-nums">{format.number(profile.recoveryCodesRemaining)}</dd>
            </div>
          </dl>
          {canEnroll && (
            <div className="grid gap-3 border-t border-border/50 pt-5">
              {profile.requiresActivation && (
                <p className="flex items-start gap-2.5 text-sm leading-relaxed text-muted-foreground">
                  <KeyRound aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  {t("activationPreparation")}
                </p>
              )}
              <Button asChild className="group h-auto min-h-11 justify-between whitespace-normal py-2 text-left">
                <Link href={enrollmentHref} prefetch={false}>
                  {t("enrollTitle")}
                  <ArrowRight
                    aria-hidden="true"
                    className="motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
                  />
                </Link>
              </Button>
            </div>
          )}
          {profile.enabled && (
            <div className="flex flex-col gap-2 border-t border-border/50 pt-5 sm:flex-row sm:flex-wrap">
              <Button
                type="button"
                className="h-auto min-h-10 whitespace-normal py-2"
                variant="outline"
                onClick={() => setOperation("regenerate")}
              >
                {t("regenerateCodes")}
              </Button>
              {profile.mode === "OPTIONAL" && (
                <Button
                  type="button"
                  className="h-auto min-h-10 whitespace-normal py-2 text-destructive"
                  variant="ghost"
                  onClick={() => setOperation("disable")}
                >
                  {t("disableFactor")}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      <Dialog open={operation !== null} onOpenChange={(open) => !open && !pending && closeDialog()}>
        {operation && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-auto rounded-2xl sm:max-w-lg"
            showCloseButton={!pending}
          >
            <DialogHeader>
              <DialogTitle>{t(operation === "regenerate" ? "regenerateCodes" : "disableFactor")}</DialogTitle>
              <DialogDescription>
                {t(operation === "regenerate" ? "regenerateDescription" : "disableDescription")}
              </DialogDescription>
            </DialogHeader>
            {codes ? (
              <>
                <RecoveryCodes codes={codes} />
                <Button type="button" onClick={closeDialog}>
                  {t("done")}
                </Button>
              </>
            ) : (
              <SecurityProofForm
                actionLabel={t(operation === "regenerate" ? "regenerateCodes" : "disableFactor")}
                destructive={operation === "disable"}
                onSubmit={async (proof) => {
                  setPending(true);
                  try {
                    const response = await requestTwoFactor<{ recoveryCodes?: string[] }>("profile", {
                      body: { operation, ...proof },
                    });
                    if (!response.ok) return response.error;
                    if (operation === "disable") {
                      toast.success(t("factorDisabled"));
                      router.replace(`/${locale}/auth/sign-in`);
                      router.refresh();
                      closeDialog();
                    } else if (response.data.recoveryCodes) {
                      setCodes(response.data.recoveryCodes);
                    } else {
                      return "UNAVAILABLE";
                    }
                    return null;
                  } finally {
                    setPending(false);
                  }
                }}
              />
            )}
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
