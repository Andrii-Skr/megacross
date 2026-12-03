import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticatedStream } from "@/lib/authenticatedStream";

const { validate } = vi.hoisted(() => ({ validate: vi.fn() }));
vi.mock("@/lib/authSession", () => ({ getValidatedSessionToken: validate }));

function openStream() {
  const cancel = vi.fn();
  const upstream = new ReadableStream<Uint8Array>({ cancel });
  const request = new NextRequest("http://localhost/api/cross/api/fill/1/stream");
  const reader = authenticatedStream(upstream, request, (role) => role === "EDITOR").getReader();
  return { reader, cancel };
}

describe("Cross event stream authorization", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    validate.mockReset();
  });

  afterEach(() => vi.useRealTimers());

  it("rechecks an open stream and closes it when the session is revoked", async () => {
    validate.mockResolvedValueOnce({ role: "EDITOR" }).mockResolvedValueOnce(null);
    const { reader, cancel } = openStream();
    const next = reader.read();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(validate).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    await expect(next).resolves.toEqual({ done: true, value: undefined });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("closes the stream if revalidation stalls", async () => {
    validate.mockReturnValue(new Promise(() => {}));
    const { reader, cancel } = openStream();
    const next = reader.read();

    await vi.advanceTimersByTimeAsync(32_000);
    await expect(next).resolves.toEqual({ done: true, value: undefined });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
