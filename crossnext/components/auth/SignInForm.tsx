"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, CircleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useTransition } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { getAuthStepUrl, getSignInOutcome } from "@/components/auth/twoFactorClient";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { safeAuthCallback } from "@/lib/authRedirect";
import { z } from "@/lib/zodClient";

export function SignInForm({ callbackUrl: requestedCallbackUrl }: { callbackUrl?: string } = {}) {
  const t = useTranslations();
  const tTwoFactor = useTranslations("twoFactor");
  const locale = useLocale();
  const schema = useMemo(
    () =>
      z.object({
        login: z.string().trim().min(1, t("loginRequired")),
        password: z.string().min(8, t("passwordMinError", { count: 8 })),
      }),
    [t],
  );
  const [pending, start] = useTransition();
  const router = useRouter();
  const callbackUrl = requestedCallbackUrl ?? `/${locale}`;
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { login: "", password: "" },
    mode: "onSubmit",
  });

  const submit = form.handleSubmit((values) => {
    start(async () => {
      try {
        const res = await signIn("credentials", {
          login: values.login,
          password: values.password,
          redirect: false,
          callbackUrl,
        });

        const outcome = getSignInOutcome(res);
        if (outcome === "verify" || outcome === "enroll") {
          form.resetField("password");
          router.replace(getAuthStepUrl(locale, outcome, callbackUrl));
          return;
        }

        if (outcome !== "success") {
          form.setError("root", {
            message:
              outcome === "INVALID_CREDENTIALS"
                ? t("invalidCredentials")
                : outcome === "UNAVAILABLE"
                  ? t("signInFailed")
                  : tTwoFactor(`errors.${outcome}`),
          });
          return;
        }

        const targetUrl = safeAuthCallback(res?.url ?? callbackUrl, locale, window.location.origin);
        toast.success(t("signedIn"));
        router.replace(targetUrl);
        router.refresh();
      } catch {
        form.setError("root", { message: t("signInFailed") });
      }
    });
  });

  return (
    <Form {...form}>
      <form
        className="grid gap-5"
        suppressHydrationWarning
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <FormField
          control={form.control}
          name="login"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("loginLabel")}</FormLabel>
              <FormControl>
                <Input
                  type="text"
                  className="h-12 rounded-xl bg-background/60"
                  placeholder={t("loginPlaceholder")}
                  aria-label={t("loginLabel")}
                  autoComplete="username"
                  disabled={pending}
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("passwordLabel")}</FormLabel>
              <FormControl>
                <Input
                  type="password"
                  className="h-12 rounded-xl bg-background/60"
                  autoComplete="current-password"
                  disabled={pending}
                  {...field}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {form.formState.errors.root?.message && (
          <p
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
          >
            <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {form.formState.errors.root.message}
          </p>
        )}
        <Button type="submit" className="group mt-1 h-12 w-full justify-between rounded-xl px-4" disabled={pending}>
          {pending ? t("signingIn") : t("signIn")}
          {!pending && (
            <ArrowRight
              aria-hidden="true"
              className="motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"
            />
          )}
        </Button>
      </form>
    </Form>
  );
}
