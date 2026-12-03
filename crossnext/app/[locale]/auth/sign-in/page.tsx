import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { getTranslations } from "next-intl/server";
import { authOptions } from "@/auth";
import { AuthScreen } from "@/components/auth/AuthScreen";
import { SignInForm } from "@/components/auth/SignInForm";
import { safeAuthCallback } from "@/lib/authRedirect";
import { env } from "@/lib/env";
import { getSearchParamValue, type SearchParamsInput } from "@/lib/search-params";

export async function generateMetadata() {
  const t = await getTranslations();
  return { title: t("signIn") };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParamsInput>;
}) {
  const [{ locale }, sp, session, t] = await Promise.all([
    params,
    searchParams,
    getServerSession(authOptions),
    getTranslations(),
  ]);

  const callbackUrl = safeAuthCallback(getSearchParamValue(sp, "callbackUrl"), locale, env.NEXTAUTH_URL);
  if (session?.user) redirect(callbackUrl);

  return (
    <AuthScreen brand={t("twoFactor.brand")} title={t("signIn")}>
      <div className="w-full max-w-sm">
        <SignInForm callbackUrl={callbackUrl} />
      </div>
    </AuthScreen>
  );
}
