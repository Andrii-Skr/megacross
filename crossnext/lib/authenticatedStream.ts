import "server-only";

import type { NextRequest } from "next/server";
import { getValidatedSessionToken } from "@/lib/authSession";

const streamRecheckMs = 30_000;

export function authenticatedStream(
  body: ReadableStream<Uint8Array>,
  request: NextRequest,
  allowedRole: (role: string) => boolean | Promise<boolean>,
) {
  const reader = body.getReader();
  let stopped = false;
  let check: ReturnType<typeof setTimeout>;

  async function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(check);
    await reader.cancel().catch(() => undefined);
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const recheck = async () => {
        const validation = getValidatedSessionToken(request)
          .then((token) => typeof token?.role === "string" && allowedRole(token.role))
          .catch(() => false);
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<false>((resolve) => {
          deadline = setTimeout(() => resolve(false), 2_000);
        });
        const allowed = await Promise.race([validation, timeout]);
        clearTimeout(deadline);
        if (stopped) return;
        if (allowed) {
          check = setTimeout(recheck, streamRecheckMs);
          return;
        }
        controller.close();
        await stop();
      };
      check = setTimeout(recheck, streamRecheckMs);
    },
    async pull(controller) {
      try {
        const result = await reader.read();
        if (stopped) return;
        if (result.done) {
          controller.close();
          await stop();
        } else {
          controller.enqueue(result.value);
        }
      } catch (error) {
        if (!stopped) {
          controller.error(error);
          await stop();
        }
      }
    },
    cancel: stop,
  });
}
