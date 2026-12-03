import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";

const devOrigin = "http://localhost:3000";
const signInPath = "/ru/auth/sign-in";
const workerPath = "/sw.js";
const staleChunk = "chunk from the previous Next.js installation";

test("localhost dev retires the old service worker and serves the current Next.js chunk", async ({ page, request }) => {
  await page.goto(`${devOrigin}${signInPath}`);
  const chunkPath = await page
    .locator('script[src^="/_next/static/chunks/"][src$=".js"]')
    .first()
    .evaluate((script: HTMLScriptElement) => new URL(script.src).pathname);
  const currentChunk = await request.get(`${devOrigin}${chunkPath}`);
  await expect(currentChunk).toBeOK();
  expect(currentChunk.headers()["content-type"]).toMatch(/javascript/);
  const currentDigest = createHash("sha256")
    .update(await currentChunk.body())
    .digest("hex");

  // Keep the seeded worker on a separate origin from the developer's app.
  // Once the simulated update is live, serve the worker and chunk from localhost:3000.
  let updated = false;
  let servedReplacement = false;
  const fixture = createServer(async (incoming, response) => {
    const path = incoming.url;
    if (path === "/fixture.html") {
      response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
      response.end("<!doctype html><title>Next.js upgrade test</title>");
    } else if (path === workerPath && !updated) {
      response.writeHead(200, { "Content-Type": "application/javascript", "Cache-Control": "no-store" });
      response.end(`
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  if (new URL(event.request.url).pathname === ${JSON.stringify(chunkPath)}) {
    event.respondWith(new Response(${JSON.stringify(staleChunk)}));
  }
});
`);
    } else if (path === workerPath || path === chunkPath) {
      try {
        const upstream = await fetch(`${devOrigin}${path}`);
        const body = Buffer.from(await upstream.arrayBuffer());
        const contentType = upstream.headers.get("content-type") ?? "";
        if (path === workerPath) servedReplacement = upstream.ok && contentType.includes("javascript");
        response.writeHead(upstream.status, {
          "Content-Type": contentType,
          "Cache-Control": upstream.headers.get("cache-control") ?? "no-store",
        });
        response.end(body);
      } catch {
        response.writeHead(502).end();
      }
    } else {
      response.writeHead(404).end();
    }
  });

  fixture.listen(0, "localhost");
  await once(fixture, "listening");
  const { port } = fixture.address() as AddressInfo;

  try {
    await page.goto(`http://localhost:${port}/fixture.html`);
    await page.evaluate(async (path) => {
      await navigator.serviceWorker.register(path);
    }, workerPath);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const readChunk = () => page.evaluate(async (path) => (await fetch(path)).text(), chunkPath);
    expect(await readChunk()).toBe(staleChunk);

    updated = true;
    await page.reload();
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length))
      .toBe(0);
    expect(servedReplacement).toBe(true);

    await page.reload();
    expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);
    const receivedDigest = createHash("sha256")
      .update(await readChunk())
      .digest("hex");
    expect(receivedDigest).toBe(currentDigest);
  } finally {
    fixture.closeAllConnections();
    await new Promise<void>((resolve, reject) => fixture.close((error) => (error ? reject(error) : resolve())));
  }
});
