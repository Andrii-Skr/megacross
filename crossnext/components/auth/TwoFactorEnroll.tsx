"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, CircleCheck, KeyRound } from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { CopySecretButton, RecoveryCodes } from "@/components/auth/RecoveryCodes";
import {
  BackToSignIn,
  FactorCodeForm,
  TwoFactorErrorMessage,
  TwoFactorLoading,
  useChallengeExpiration,
  useTwoFactorChallenge,
} from "@/components/auth/TwoFactorFlow";
import { getSignInOutcome, requestTwoFactor, type TwoFactorError } from "@/components/auth/twoFactorClient";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { safeAuthCallback } from "@/lib/authRedirect";
import { z } from "@/lib/zodClient";

type Enrollment = { secret: string; qrDataUrl: string; expiresAt: string };

export function TwoFactorEnroll({
  callbackUrl,
  profile,
}: {
  callbackUrl: string;
  profile: { requiresActivation: boolean } | null;
}) {
  const t = useTranslations("twoFactor");
  const { loading, challenge, error } = useTwoFactorChallenge();
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const expired = useChallengeExpiration(enrollment?.expiresAt ?? challenge?.expiresAt);

  if (codes) return <EnrollmentComplete codes={codes} callbackUrl={callbackUrl} />;
  if (loading) return <TwoFactorLoading />;

  const correctPurpose = profile
    ? challenge?.purpose === "profile" || challenge?.purpose === null
    : challenge?.purpose === "enroll";
  if (error || (!enrollment && !correctPurpose) || (expired && !confirming)) {
    return (
      <div className="grid gap-4">
        <TwoFactorErrorMessage error={error ?? "CHALLENGE_EXPIRED"} />
        <BackToSignIn callbackUrl={callbackUrl} />
      </div>
    );
  }

  if (!enrollment) {
    return (
      <EnrollmentStart
        callbackUrl={callbackUrl}
        askPassword={!!profile && challenge?.purpose !== "profile"}
        askActivation={challenge?.purpose ? challenge.requiresActivation : !!profile?.requiresActivation}
        onStart={setEnrollment}
      />
    );
  }

  return (
    <div className="grid gap-5 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300">
      <div className="grid min-w-0 gap-5 sm:grid-cols-[minmax(0,12.75rem)_minmax(0,1fr)] sm:items-start">
        <div className="mx-auto grid w-full max-w-[13rem] place-items-center rounded-2xl border border-border/60 bg-white p-2 sm:mx-0">
          <Image
            src={enrollment.qrDataUrl}
            alt={t("qrAlt")}
            width={224}
            height={224}
            className="h-auto w-full"
            unoptimized
          />
        </div>
        <div className="grid min-w-0 gap-4">
          <p className="text-sm leading-relaxed text-muted-foreground">{t("scanQrIntro")}</p>
          <div className="grid min-w-0 gap-2 rounded-xl border border-border/50 bg-muted/55 p-3">
            <p className="text-xs font-medium text-muted-foreground">{t("manualSecret")}</p>
            <code data-testid="totp-manual-secret" className="break-all font-mono text-sm font-medium">
              {enrollment.secret}
            </code>
            <CopySecretButton value={enrollment.secret} label={t("copySecret")} />
          </div>
          <FactorCodeForm
            method="totp"
            onSubmit={async (code) => {
              setConfirming(true);
              try {
                const response = await requestTwoFactor<{ recoveryCodes: string[] }>("enrollment/confirm", {
                  body: { code },
                });
                if (!response.ok) return response.error;
                setEnrollment(null);
                setCodes(response.data.recoveryCodes);
                return null;
              } finally {
                setConfirming(false);
              }
            }}
          />
        </div>
      </div>
      <div className="border-t border-border/50 pt-3">
        <BackToSignIn callbackUrl={callbackUrl} disabled={confirming} />
      </div>
    </div>
  );
}

function EnrollmentStart({
  callbackUrl,
  askPassword,
  askActivation,
  onStart,
}: {
  callbackUrl: string;
  askPassword: boolean;
  askActivation: boolean;
  onStart: (enrollment: Enrollment) => void;
}) {
  const t = useTranslations("twoFactor");
  const [error, setError] = useState<TwoFactorError | null>(null);
  const requiresActivation = askActivation || error === "ACTIVATION_REQUIRED" || error === "INVALID_ACTIVATION";
  const schema = useMemo(
    () =>
      z.object({
        password: askPassword ? z.string().min(1, t("passwordRequired")) : z.string(),
        activationCode: requiresActivation ? z.string().trim().min(1, t("activationRequired")) : z.string(),
      }),
    [askPassword, requiresActivation, t],
  );
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { password: "", activationCode: "" },
  });
  const pending = form.formState.isSubmitting;

  return (
    <div className="grid w-full max-w-md gap-5">
      <p className="text-sm leading-relaxed text-muted-foreground">{t("enrollIntro")}</p>
      <Form {...form}>
        <form
          className="grid gap-4"
          aria-busy={pending}
          onSubmit={form.handleSubmit(async ({ password, activationCode }) => {
            if (pending) return;
            const response = await requestTwoFactor<Enrollment>("enrollment/start", {
              body: {
                ...(askPassword && { password }),
                ...(requiresActivation && { activationCode }),
              },
            });
            form.reset();
            if (response.ok) onStart(response.data);
            else setError(response.error);
          })}
        >
          {askPassword && (
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("currentPassword")}</FormLabel>
                  <FormControl>
                    <Input
                      className="h-12 rounded-xl bg-background/60"
                      type="password"
                      autoComplete="current-password"
                      disabled={pending}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}
          {requiresActivation && (
            <FormField
              control={form.control}
              name="activationCode"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-2">
                    <KeyRound aria-hidden="true" className="size-4 text-muted-foreground" />
                    {t("activationCode")}
                  </FormLabel>
                  <FormControl>
                    <Input
                      className="h-12 rounded-xl bg-background/60 font-mono"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={pending}
                      {...field}
                    />
                  </FormControl>
                  <FormDescription className="leading-relaxed">{t("activationIntro")}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}
          <TwoFactorErrorMessage error={error} />
          <Button type="submit" className="group h-12 justify-between rounded-xl px-4" disabled={pending}>
            {t(pending ? "loading" : "continue")}
            {!pending && (
              <ArrowRight
                aria-hidden="true"
                className="motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
              />
            )}
          </Button>
        </form>
      </Form>
      <BackToSignIn callbackUrl={callbackUrl} disabled={pending} />
    </div>
  );
}

function EnrollmentComplete({ codes, callbackUrl }: { codes: string[]; callbackUrl: string }) {
  const t = useTranslations("twoFactor");
  const locale = useLocale();
  const router = useRouter();
  const [error, setError] = useState<TwoFactorError | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="grid gap-5 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300">
      <output className="flex items-center gap-2.5 rounded-xl border border-primary/20 bg-primary/8 px-3.5 py-3 text-sm font-medium text-primary">
        <CircleCheck aria-hidden="true" className="size-5 shrink-0" />
        {t("enrollComplete")}
      </output>
      <RecoveryCodes codes={codes} />
      <TwoFactorErrorMessage error={error} />
      {error === "CHALLENGE_EXPIRED" ? (
        <BackToSignIn callbackUrl={callbackUrl} />
      ) : (
        <Button
          type="button"
          className="group h-12 justify-between rounded-xl px-4"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              try {
                const response = await signIn("credentials", { step: "exchange", redirect: false, callbackUrl });
                const outcome = getSignInOutcome(response);
                if (outcome === "success") {
                  router.replace(safeAuthCallback(response?.url ?? callbackUrl, locale, window.location.origin));
                  router.refresh();
                } else {
                  setError(outcome === "verify" || outcome === "enroll" ? "UNAVAILABLE" : outcome);
                }
              } catch {
                setError("UNAVAILABLE");
              }
            })
          }
        >
          {t(pending ? "loading" : "continue")}
          {!pending && (
            <ArrowRight
              aria-hidden="true"
              className="motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
            />
          )}
        </Button>
      )}
    </div>
  );
}
