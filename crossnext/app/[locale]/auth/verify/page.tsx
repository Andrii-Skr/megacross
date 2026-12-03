import { getTranslations } from "next-intl/server";
import { AuthScreen } from "@/components/auth/AuthScreen";
import { TwoFactorVerify } from "@/components/auth/TwoFactorVerify";
import { safeAuthCallback } from "@/lib/authRedirect";
import { env } from "@/lib/env";
import { getSearchParamValue, type SearchParamsInput } from "@/lib/search-params";

export async function generateMetadata() {
  const t = await getTranslations("twoFactor");
  return { title: t("verifyTitle") };
}

export default async function VerifyPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParamsInput>;
}) {
  const [{ locale }, query, t] = await Promise.all([params, searchParams, getTranslations("twoFactor")]);
  const callbackUrl = safeAuthCallback(getSearchParamValue(query, "callbackUrl"), locale, env.NEXTAUTH_URL);

  return (
    <AuthScreen brand={t("brand")} title={t("verifyTitle")}>
      <div className="w-full max-w-sm">
        <TwoFactorVerify callbackUrl={callbackUrl} />
      </div>
    </AuthScreen>
  );
}
