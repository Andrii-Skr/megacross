const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

// An existing /sw.js registration can serve obsolete Next.js chunks even
// after Turbopack rebuilds them. Its update replaces it with a worker that
// leaves requests to the browser and removes its own registration.
const retireWorker = `
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    await self.clients.claim();
    await self.registration.unregister();
  })());
});
`;

export function GET(request: Request) {
  if (process.env.NODE_ENV !== "development" || !loopbackHost.test(request.headers.get("host") ?? "")) {
    return new Response(null, { status: 404 });
  }

  return new Response(retireWorker, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/javascript; charset=utf-8",
    },
  });
}
