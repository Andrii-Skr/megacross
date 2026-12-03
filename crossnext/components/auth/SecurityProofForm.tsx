"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { TotpInput } from "@/components/auth/TotpInput";
import { TwoFactorErrorMessage } from "@/components/auth/TwoFactorFlow";
import type { TwoFactorError } from "@/components/auth/twoFactorClient";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { z } from "@/lib/zodClient";

type Proof = { password: string; code: string };

export function SecurityProofForm({
  actionLabel,
  destructive = false,
  onSubmit,
}: {
  actionLabel: string;
  destructive?: boolean;
  onSubmit: (proof: Proof) => Promise<TwoFactorError | null>;
}) {
  const t = useTranslations("twoFactor");
  const schema = useMemo(
    () =>
      z.object({
        password: z.string().min(1, t("passwordRequired")),
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/, t("errors.INVALID_FACTOR")),
        confirmed: z.boolean().refine((value) => value, t("confirmRequired")),
      }),
    [t],
  );
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { password: "", code: "", confirmed: false },
  });
  const [error, setError] = useState<TwoFactorError | null>(null);
  const pending = form.formState.isSubmitting;

  return (
    <Form {...form}>
      <form
        className="grid gap-4"
        aria-busy={pending}
        onSubmit={form.handleSubmit(async ({ password, code }) => {
          if (pending) return;
          setError(null);
          setError(await onSubmit({ password, code }));
          form.resetField("password");
          form.resetField("code");
        })}
      >
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("currentPassword")}</FormLabel>
              <FormControl>
                <Input
                  className="h-11 rounded-xl bg-background/60"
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
        <FormField
          control={form.control}
          name="code"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("authenticatorCode")}</FormLabel>
              <FormControl>
                <TotpInput disabled={pending} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="confirmed"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center gap-2">
                <FormControl>
                  <Checkbox
                    checked={field.value}
                    onCheckedChange={(checked) => field.onChange(checked === true)}
                    disabled={pending}
                    ref={field.ref}
                  />
                </FormControl>
                <FormLabel>{t("confirmAction")}</FormLabel>
              </div>
              <FormMessage />
            </FormItem>
          )}
        />
        <TwoFactorErrorMessage error={error} />
        <Button
          type="submit"
          className="h-auto min-h-11 whitespace-normal py-2"
          variant={destructive ? "destructive" : "default"}
          disabled={pending}
        >
          {pending ? t("loading") : actionLabel}
        </Button>
      </form>
    </Form>
  );
}
