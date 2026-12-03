"use client";

import { REGEXP_ONLY_DIGITS } from "input-otp";
import type { ComponentProps } from "react";
import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "@/components/ui/input-otp";

type TotpInputProps = Omit<ComponentProps<typeof InputOTP>, "children" | "maxLength" | "pattern" | "render">;

export function TotpInput({ "aria-invalid": invalid, ...props }: TotpInputProps) {
  const slotClass = "h-12 min-w-0 flex-1 bg-background/60 font-mono text-lg font-semibold tabular-nums";

  return (
    <InputOTP
      {...props}
      aria-invalid={invalid}
      autoComplete="one-time-code"
      inputMode="numeric"
      maxLength={6}
      pattern={REGEXP_ONLY_DIGITS}
      containerClassName="w-full max-w-xs"
    >
      <InputOTPGroup className="min-w-0 flex-1">
        {[0, 1, 2].map((index) => (
          <InputOTPSlot key={index} index={index} className={slotClass} aria-invalid={invalid} />
        ))}
      </InputOTPGroup>
      <InputOTPSeparator className="text-muted-foreground" />
      <InputOTPGroup className="min-w-0 flex-1">
        {[3, 4, 5].map((index) => (
          <InputOTPSlot key={index} index={index} className={slotClass} aria-invalid={invalid} />
        ))}
      </InputOTPGroup>
    </InputOTP>
  );
}
