"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowLeft, CircleAlert, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { TotpInput } from "@/components/auth/TotpInput";
import {
  type ChallengeState,
  getAuthStepUrl,
  requestTwoFactor,
  type TwoFactorError,
} from "@/components/auth/twoFactorClient";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { z } from "@/lib/zodClient";

type ChallengeResult = { data: ChallengeState; error?: never } | { data?: never; error: TwoFactorError };

export function useTwoFactorChallenge() {
  const [result, setResult] = useState<ChallengeResult>();

  useEffect(() => {
    const controller = new AbortController();
    void requestTwoFactor<ChallengeState>("challenge", { signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) {
        setResult(response.ok ? { data: response.data } : { error: response.error });
      }
    });
    return () => controller.abort();
  }, []);

  return { loading: !result, challenge: result?.data, error: result?.error };
}

export function useChallengeExpiration(expiresAt?: string | null) {
  const [expiredAt, setExpiredAt] = useState<string>();

  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => setExpiredAt(expiresAt), Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  return !!expiresAt && expiredAt === expiresAt;
}

export function TwoFactorLoading() {
  const t = useTranslations("twoFactor");
  return (
    <output className="flex min-h-12 items-center gap-2.5 text-sm text-muted-foreground">
      <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />
      {t("loading")}
    </output>
  );
}

export function TwoFactorErrorMessage({ error }: { error: TwoFactorError | null | undefined }) {
  const t = useTranslations("twoFactor");
  return error ? (
    <p
      role="alert"
      className="flex items-start gap-2.5 rounded-xl border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
    >
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      {t(`errors.${error}`)}
    </p>
  ) : null;
}

export function BackToSignIn({ callbackUrl, disabled }: { callbackUrl: string; disabled?: boolean }) {
  const t = useTranslations("twoFactor");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <Button
      type="button"
      variant="ghost"
      className="h-auto min-h-10 justify-start gap-2 whitespace-normal px-2 py-2 text-left text-muted-foreground"
      disabled={pending || disabled}
      onClick={() =>
        startTransition(async () => {
          await requestTwoFactor("cancel", { body: {} });
          router.replace(getAuthStepUrl(locale, "sign-in", callbackUrl));
        })
      }
    >
      <ArrowLeft aria-hidden="true" />
      {t("backToSignIn")}
    </Button>
  );
}

export function FactorCodeForm({
  method,
  onSubmit,
}: {
  method: "totp" | "recovery";
  onSubmit: (code: string) => Promise<TwoFactorError | null>;
}) {
  const t = useTranslations("twoFactor");
  const schema = useMemo(
    () =>
      z.object({
        code:
          method === "totp"
            ? z
                .string()
                .trim()
                .regex(/^\d{6}$/, t("errors.INVALID_FACTOR"))
            : z.string().trim().min(1, t("errors.INVALID_FACTOR")),
      }),
    [method, t],
  );
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { code: "" } });
  const codeInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<TwoFactorError | null>(null);
  const pending = form.formState.isSubmitting;

  useEffect(() => {
    codeInput.current?.focus();
  }, []);

  return (
    <Form {...form}>
      <form
        className="grid gap-4"
        aria-busy={pending}
        onSubmit={form.handleSubmit(async ({ code }) => {
          if (pending) return;
          setError(null);
          setError(await onSubmit(code));
          form.resetField("code");
        })}
      >
        <FormField
          control={form.control}
          name="code"
          render={({ field }) => {
            const inputProps = {
              ...field,
              disabled: pending,
              ref: (input: HTMLInputElement | null) => {
                codeInput.current = input;
                field.ref(input);
              },
            };

            return (
              <FormItem>
                <FormLabel>{t(method === "totp" ? "authenticatorCode" : "recoveryCode")}</FormLabel>
                <FormControl>
                  {method === "totp" ? (
                    <TotpInput {...inputProps} />
                  ) : (
                    <Input
                      {...inputProps}
                      type="text"
                      className="h-12 rounded-xl bg-background/60 font-mono sm:text-base"
                      autoComplete="off"
                      spellCheck={false}
                      autoCapitalize="off"
                      maxLength={80}
                    />
                  )}
                </FormControl>
                <FormMessage />
              </FormItem>
            );
          }}
        />
        <TwoFactorErrorMessage error={error} />
        <Button type="submit" className="h-auto min-h-11 whitespace-normal py-2" disabled={pending}>
          {t(pending ? "verifying" : "verifyCode")}
        </Button>
      </form>
    </Form>
  );
}
