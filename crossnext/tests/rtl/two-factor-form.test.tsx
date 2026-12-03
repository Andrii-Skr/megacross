import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FactorCodeForm } from "@/components/auth/TwoFactorFlow";

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: () => (key: string) => key,
}));

describe("2FA verification form", () => {
  const originalElementFromPoint = Object.getOwnPropertyDescriptor(document, "elementFromPoint");

  beforeAll(() => {
    // jsdom has no hit testing for the password-manager badge detection in input-otp.
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
  });

  afterAll(() => {
    if (originalElementFromPoint) {
      Object.defineProperty(document, "elementFromPoint", originalElementFromPoint);
    } else {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });

  it("focuses the numeric input and submits a pasted six-digit code", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => null);
    const { container } = render(<FactorCodeForm method="totp" onSubmit={onSubmit} />);
    const input = screen.getByRole("textbox", { name: "authenticatorCode" });
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
    await user.paste("038742");
    const slots = container.querySelectorAll('[data-slot="input-otp-slot"]');
    expect(Array.from(slots, (slot) => slot.textContent)).toEqual(["0", "3", "8", "7", "4", "2"]);
    await user.click(screen.getByRole("button", { name: "verifyCode" }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("038742");
  });

  it("announces a server rejection and allows the user to enter a different recovery code", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => "INVALID_FACTOR" as const);
    render(<FactorCodeForm method="recovery" onSubmit={onSubmit} />);
    const input = screen.getByRole("textbox", { name: "recoveryCode" });
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("autocomplete", "off");
    await user.paste("00000001-00000002-00000003-00000004");
    await user.click(screen.getByRole("button", { name: "verifyCode" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("errors.INVALID_FACTOR");
    expect(input).toHaveValue("");
    expect(screen.getByRole("button", { name: "verifyCode" })).toBeEnabled();
  });
});
