import { ShieldCheck } from "lucide-react";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ProfileSecurity } from "@/components/auth/ProfileSecurity";
import { requirePageSession } from "@/lib/requirePageSession";
import { getSecurityProfile } from "@/lib/two-factor";
import { getNumericUserId } from "@/lib/user";

export async function generateMetadata() {
  const t = await getTranslations("twoFactor");
  return { title: t("security") };
}

export default async function ProfileSecurityPage({ params }: { params: Promise<{ locale: string }> }) {
  const [{ locale }, session, t] = await Promise.all([
    params,
    requirePageSession("/profile/security"),
    getTranslations("twoFactor"),
  ]);
  const userId = getNumericUserId(session?.user);
  const signInPath = `/${locale}/auth/sign-in?${new URLSearchParams({ callbackUrl: `/${locale}/profile/security` })}`;
  if (userId === null) redirect(signInPath);
  const settings = await getSecurityProfile(userId);
  if (!settings) redirect(signInPath);

  return (
    <section className="mx-auto grid w-full max-w-5xl gap-6 px-4 py-8 sm:gap-8 sm:px-8 sm:py-12">
      <header className="flex items-center gap-3.5 sm:gap-4">
        <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#dceef4] text-[#164963] dark:bg-[#183643] dark:text-[#a0ddeb]">
          <ShieldCheck aria-hidden="true" className="size-5" />
        </div>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("security")}</h1>
      </header>
      <ProfileSecurity
        profile={{
          mode: settings.mode,
          enabled: settings.enabled,
          enabledAt: settings.enabledAt?.toISOString() ?? null,
          recoveryCodesRemaining: settings.recoveryCodesRemaining,
          resetRequired: settings.resetRequired,
          requiresActivation: settings.requiresActivation,
        }}
      />
    </section>
  );
}
