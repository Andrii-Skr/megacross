import "server-only";

import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { getLocale } from "next-intl/server";
import { cache } from "react";
import { authOptions } from "@/auth";

const getPageSession = cache(() => getServerSession(authOptions));

export async function requirePageSession(path: string) {
  const session = await getPageSession();
  if (session?.user?.id) return session;

  const locale = await getLocale();
  const query = new URLSearchParams({ callbackUrl: `/${locale}${path}` });
  redirect(`/${locale}/auth/sign-in?${query}`);
}
