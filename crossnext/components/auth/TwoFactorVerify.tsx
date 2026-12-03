"use client";

import { KeyRound, Smartphone } from "lucide-react";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import {
  BackToSignIn,
  FactorCodeForm,
  TwoFactorErrorMessage,
  TwoFactorLoading,
  useChallengeExpiration,
  useTwoFactorChallenge,
} from "@/components/auth/TwoFactorFlow";
import { getSignInOutcome } from "@/components/auth/twoFactorClient";
import { Button } from "@/components/ui/button";
import { safeAuthCallback } from "@/lib/authRedirect";

export function TwoFactorVerify({ callbackUrl }: { callbackUrl: string }) {
  const t = useTranslations("twoFactor");
  const locale = useLocale();
  const router = useRouter();
  const { loading, challenge, error } = useTwoFactorChallenge();
  const expired = useChallengeExpiration(challenge?.expiresAt);
  const [method, setMethod] = useState<"totp" | "recovery">("totp");
  const [pending, setPending] = useState(false);
  const [challengeEnded, setChallengeEnded] = useState(false);

  if (loading) return <TwoFactorLoading />;
  if (error || challenge?.purpose !== "verify" || (expired && !pending) || challengeEnded) {
    return (
      <div className="grid gap-4">
        <TwoFactorErrorMessage error={error ?? "CHALLENGE_EXPIRED"} />
        <BackToSignIn callbackUrl={callbackUrl} />
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <p className="mb-1 text-sm leading-relaxed text-muted-foreground">
        {t(method === "totp" ? "verifyIntro" : "verifyRecoveryIntro")}
      </p>
      <FactorCodeForm
        key={method}
        method={method}
        onSubmit={async (code) => {
          setPending(true);
          try {
            const response = await signIn("credentials", {
              step: "verify",
              method,
              code,
              redirect: false,
              callbackUrl,
            });
            const outcome = getSignInOutcome(response);
            if (outcome === "success") {
              router.replace(safeAuthCallback(response?.url ?? callbackUrl, locale, window.location.origin));
              router.refresh();
              return null;
            }
            if (outcome === "CHALLENGE_EXPIRED") setChallengeEnded(true);
            return outcome === "verify" || outcome === "enroll" ? "UNAVAILABLE" : outcome;
          } catch {
            return "UNAVAILABLE";
          } finally {
            setPending(false);
          }
        }}
      />
      <div className="grid justify-items-start gap-1 border-t border-border/50 pt-3">
        <Button
          type="button"
          variant="ghost"
          className="h-auto min-h-10 justify-start whitespace-normal px-2 py-2 text-left"
          disabled={pending}
          onClick={() => setMethod(method === "totp" ? "recovery" : "totp")}
        >
          {method === "totp" ? <KeyRound aria-hidden="true" /> : <Smartphone aria-hidden="true" />}
          {t(method === "totp" ? "useRecoveryCode" : "useAuthenticator")}
        </Button>
        <BackToSignIn callbackUrl={callbackUrl} disabled={pending} />
      </div>
    </div>
  );
}
