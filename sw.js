importScripts("./config.js");
importScripts("./work/dynamic.config.js");
importScripts("./work/dynamic.worker.js");

const dynamic = new Dynamic();
const AUTH_CACHE = "abyss-auth-v1";
const AUTH_KEY = "abyss-unlocked";

self.dynamic = dynamic;

async function unlocked() {
  const cache = await caches.open(AUTH_CACHE);
  return Boolean(await cache.match(AUTH_KEY));
}

async function redirectDynamicAsset(event) {
  const config = self.__dynamic$config;
  const rewriter = self.__dynamic;
  if (!config || !rewriter || !rewriter.encoding) return null;

  const prefix = config.prefix;
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith(prefix)) return null;

  const relative = url.pathname.slice(prefix.length);
  if (
    !relative ||
    relative === "route" ||
    relative.startsWith("caches/") ||
    /%2f/i.test(relative)
  ) {
    return null;
  }

  let referrer = event.request.referrer;
  if (!referrer && event.clientId) {
    const client = await self.clients.get(event.clientId);
    if (client) referrer = client.url;
  }
  if (!referrer) return null;

  let target;
  try {
    target = rewriter.url.decode(referrer);
  } catch {
    return null;
  }
  if (!/^https?:\/\//i.test(target)) return null;

  const remote = new URL(relative + url.search, target).href;
  const encoded = rewriter.encoding.encode(remote);
  return Response.redirect(url.origin + prefix + encoded, 302);
}

self.addEventListener("message", (event) => {
  if (!event.data || event.data.type !== "abyss-unlock") return;

  event.waitUntil(
    caches
      .open(AUTH_CACHE)
      .then((cache) => cache.put(AUTH_KEY, new Response("1")))
      .then(() => {
        if (event.source && event.source.postMessage) {
          event.source.postMessage({ type: "abyss-unlocked" });
        }
      })
  );
});

self.addEventListener("fetch", (event) => {
  event.respondWith(
    (async function () {
      const config = self.__dynamic$config;
      if (
        config &&
        event.request.mode === "navigate" &&
        event.request.url.startsWith(location.origin + config.prefix)
      ) {
        if (!(await unlocked())) {
          return Response.redirect(
            location.origin + self.__ABYSS_BASE__ + "index.html",
            302
          );
        }
      }

      const assetRedirect = await redirectDynamicAsset(event);
      if (assetRedirect) return assetRedirect;

      if (await dynamic.route(event)) {
        return await dynamic.fetch(event);
      }

      return await fetch(event.request);
    })()
  );
});
