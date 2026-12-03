"use client";
import { LogOut, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { signOut, useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export function UserMenu({ name }: { name?: string }) {
  const t = useTranslations();
  const tSecurity = useTranslations("twoFactor");
  const { data } = useSession();
  const sessionName = name ?? data?.user?.name ?? null;
  const currentLocale = useLocale();
  return (
    <nav className="flex min-w-0 items-center gap-2 sm:gap-3">
      <TooltipProvider>
        {sessionName && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="min-w-0 max-w-48 truncate text-sm text-muted-foreground">{sessionName}</span>
            </TooltipTrigger>
            <TooltipContent>{sessionName}</TooltipContent>
          </Tooltip>
        )}
        {data?.user && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild variant="outline" size="icon">
                <Link href={`/${currentLocale}/profile/security`} aria-label={tSecurity("security")}>
                  <ShieldCheck className="size-4" aria-hidden />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{tSecurity("security")}</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              variant="outline"
              onClick={() => signOut({ callbackUrl: `/${currentLocale}/auth/sign-in` })}
              aria-label={t("logout")}
            >
              <LogOut className="size-4" aria-hidden />
              <span className="sr-only">{t("logout")}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("logout")}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </nav>
  );
}
