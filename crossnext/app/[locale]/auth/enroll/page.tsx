import { getServerSession } from "next-auth";
import { getTranslations } from "next-intl/server";
import { authOptions } from "@/auth";
import { AuthScreen } from "@/components/auth/AuthScreen";
import { TwoFactorEnroll } from "@/components/auth/TwoFactorEnroll";
import { safeAuthCallback } from "@/lib/authRedirect";
import { env } from "@/lib/env";
import { getSearchParamValue, type SearchParamsInput } from "@/lib/search-params";
import { getSecurityProfile } from "@/lib/two-factor";
import { getNumericUserId } from "@/lib/user";

export async function generateMetadata() {
  const t = await getTranslations("twoFactor");
  return { title: t("enrollTitle") };
}

export default async function EnrollPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParamsInput>;
}) {
  const [{ locale }, query, t] = await Promise.all([params, searchParams, getTranslations("twoFactor")]);
  const callbackUrl = safeAuthCallback(getSearchParamValue(query, "callbackUrl"), locale, env.NEXTAUTH_URL);
  let profile: { requiresActivation: boolean } | null = null;

  if (getSearchParamValue(query, "profile") === "1") {
    const session = await getServerSession(authOptions);
    const userId = getNumericUserId(session?.user);
    if (userId !== null) {
      const settings = await getSecurityProfile(userId);
      if (settings?.mode === "OPTIONAL" && !settings.enabled) {
        profile = { requiresActivation: settings.requiresActivation };
      }
    }
  }

  return (
    <AuthScreen brand={t("brand")} title={t("enrollTitle")}>
      <TwoFactorEnroll callbackUrl={callbackUrl} profile={profile} />
    </AuthScreen>
  );
}
