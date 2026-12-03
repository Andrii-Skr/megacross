"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { CopySecretButton } from "@/components/auth/RecoveryCodes";
import { SecurityProofForm } from "@/components/auth/SecurityProofForm";
import { requestTwoFactor, type TwoFactorMode } from "@/components/auth/twoFactorClient";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type AdminSecurityAction =
  | { operation: "reset" | "revoke" | "issue"; targetId: number; targetLabel: string }
  | { operation: "policy"; mode: TwoFactorMode };

const modes = ["DISABLED", "OPTIONAL", "REQUIRED"] as const;

export function TwoFactorPolicyControl({
  mode,
  canChange,
  onAction,
}: {
  mode: TwoFactorMode;
  canChange: boolean;
  onAction: (action: AdminSecurityAction) => void;
}) {
  const t = useTranslations("twoFactor");
  const [selectedMode, setSelectedMode] = useState<TwoFactorMode>();
  const selection = selectedMode ?? mode;

  return (
    <section className="grid gap-3 rounded-md border p-4">
      <h3 className="font-semibold">{t("policyTitle")}</h3>
      <p className="text-sm text-muted-foreground">{t("currentMode", { mode: t(`mode.${mode}`) })}</p>
      {canChange && (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={selection}
            onValueChange={(value) => {
              const next = modes.find((candidate) => candidate === value);
              if (next) setSelectedMode(next);
            }}
          >
            <SelectTrigger aria-label={t("newMode")} className="w-full sm:w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {modes.map((item) => (
                <SelectItem key={item} value={item}>
                  {t(`mode.${item}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            disabled={selection === mode}
            onClick={() => onAction({ operation: "policy", mode: selection })}
          >
            {t("admin.policy")}
          </Button>
        </div>
      )}
    </section>
  );
}

export function AdminTwoFactorDialog({ action, onClose }: { action: AdminSecurityAction; onClose: () => void }) {
  const t = useTranslations("twoFactor");
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [activationCode, setActivationCode] = useState<string>();

  function closeDialog() {
    onClose();
    if (activationCode) router.refresh();
  }

  const { operation } = action;
  const label = t(`admin.${operation}`);
  const description =
    operation === "policy"
      ? t("admin.policyDescription", { mode: t(`mode.${action.mode}`) })
      : t(`admin.${operation}Description`, { user: action.targetLabel });

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && closeDialog()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-auto" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {activationCode ? (
          <div className="grid gap-3">
            <h4 className="font-medium">{t("activationCode")}</h4>
            <p className="text-sm text-muted-foreground">{t("admin.shareActivation")}</p>
            <code data-testid="activation-code" className="break-all rounded-md border p-3 text-sm">
              {activationCode}
            </code>
            <CopySecretButton value={activationCode} label={t("copyActivation")} />
            <Button type="button" onClick={closeDialog}>
              {t("done")}
            </Button>
          </div>
        ) : (
          <SecurityProofForm
            actionLabel={label}
            destructive={operation === "reset" || operation === "revoke"}
            onSubmit={async (proof) => {
              setPending(true);
              try {
                const target = operation === "policy" ? { mode: action.mode } : { targetId: action.targetId };
                const response = await requestTwoFactor<{ activationCode?: string }>("admin", {
                  body: { operation, ...target, ...proof, confirm: true },
                });
                if (!response.ok) return response.error;
                if (response.data.activationCode) {
                  setActivationCode(response.data.activationCode);
                } else {
                  toast.success(t("admin.updated"));
                  onClose();
                  router.refresh();
                }
                return null;
              } finally {
                setPending(false);
              }
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
