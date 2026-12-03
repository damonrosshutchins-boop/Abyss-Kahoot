importScripts("./config.js?v=6");
importScripts("./work/dynamic.config.js?v=6");
importScripts("./work/dynamic.worker.js?v=6");

const dynamic = new Dynamic();
const AUTH_CACHE = "abyss-auth-v1";
const AUTH_KEY = "abyss-unlocked";
const AUTH_TTL = 12 * 60 * 60 * 1000;
const ALLOWED_HOSTS = [
  "x-network.lol",
  "kahoot.it",
  "kahoot.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
];

self.dynamic = dynamic;

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.delete("__dynamic$files"));
});

function encodeTarget(value) {
  const config = self.__dynamic$config || {};
  const configured = config.encoding;
  const codecs = self.__dynamic && self.__dynamic.encoding;
  const codec =
    configured && typeof configured === "object"
      ? configured
      : codecs && codecs[configured || "xor"];

  // Use the proxy's configured codec so the service worker encodes exactly
  // what its decoder expects, including a non-default encoding.
  if (codec && typeof codec.encode === "function") {
    try {
      return codec.encode(value);
    } catch (_) {
      // Fall through to the local xor encoder.
    }
  }

  return encodeURIComponent(
    value
      .split("")
      .map((character, index) =>
        index % 2
          ? String.fromCharCode(character.charCodeAt(0) ^ 2)
          : character
      )
      .join("")
  );
}

function proxiedTarget(value) {
  return self.__dynamic$config.prefix + encodeTarget(value);
}

function rewriteTargetValue(value, base) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (
    !trimmed ||
    /^(?:#|\?|data:|blob:|javascript:|mailto:|tel:|about:|chrome-extension:|moz-extension:)/i.test(
      trimmed
    )
  ) {
    return value;
  }

  let resolved;
  try {
    resolved = new URL(trimmed, base).href;
  } catch (_) {
    return value;
  }

  let parsed;
  try {
    parsed = new URL(resolved);
  } catch (_) {
    return value;
  }

  // Already local (the proxy prefix, /_b/... and /work/... are deliberately
  // handled by the proxy itself); never nest them under the prefix again.
  if (parsed.origin === location.origin) return value;
  if (!allowedHost(resolved)) return value;

  return proxiedTarget(resolved);
}

function splitSrcset(value) {
  const parts = [];
  let current = "";
  let state = "start"; // start, url, data, descriptor

  for (let index = 0; index < value.length; index++) {
    const character = value[index];

    if (state === "start") {
      current += character;
      if (!/\s/.test(character)) state = "url";
      continue;
    }

    if (state === "data") {
      // A data: URL cannot contain whitespace, so the first whitespace ends
      // it and starts the descriptor; commas before that are data.
      current += character;
      if (/\s/.test(character)) state = "descriptor";
      continue;
    }

    if (character === ",") {
      parts.push(current);
      current = "";
      state = "start";
      continue;
    }

    current += character;

    if (state === "url") {
      if (/\s/.test(character)) state = "descriptor";
      else if (/^\s*data:/i.test(current)) state = "data";
    }
  }

  parts.push(current);
  return parts;
}

function rewriteSrcset(value, base) {
  if (typeof value !== "string") return value;
  return splitSrcset(value)
    .map((part) => {
      const trimmed = part.trim();
      const match = trimmed.match(/^(\S+)([\s\S]*)$/);
      if (!match) return part;
      return rewriteTargetValue(match[1], base) + match[2];
    })
    .join(", ");
}

function rewriteCssText(value, base) {
  if (typeof value !== "string") return value;
  return value
    .replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, (match, quote, url) => {
      const rewritten = rewriteTargetValue(url, base);
      return rewritten === url
        ? match
        : "url(" + quote + rewritten + quote + ")";
    })
    .replace(/@import\s+(["'])(.*?)\1/gi, (match, quote, url) => {
      const rewritten = rewriteTargetValue(url, base);
      return rewritten === url
        ? match
        : "@import " + quote + rewritten + quote;
    });
}

function rewriteHtml(html, target) {
  const bridge =
    location.origin +
    (self.__ABYSS_BASE__ || "/") +
    "work/abyss-bridge.js?v=6";
  const encodedTarget = encodeURIComponent(target);

  const rewriteMarkup = (segment) => {
    if (!segment) return segment;
    return segment
      .replace(/<!--[\s\S]*?-->|<(?:"[^"]*"|'[^']*'|[^>"'])*>/g, (tag) => {
        if (
          tag.startsWith("<!--") ||
          tag.startsWith("<!") ||
          tag.startsWith("<?")
        ) {
          return tag;
        }

        return tag
          .replace(
            /\b(src|href|action|data|poster)=(["'])(.*?)\2/gi,
            (match, attribute, quote, url) =>
              attribute + "=" + quote + rewriteTargetValue(url, target) + quote
          )
          .replace(
            /\b(srcset|imagesrcset)=(["'])(.*?)\2/gi,
            (match, attribute, quote, value) =>
              attribute + "=" + quote + rewriteSrcset(value, target) + quote
          )
          .replace(
            /\bstyle=(["'])(.*?)\1/gi,
            (match, quote, value) =>
              "style=" + quote + rewriteCssText(value, target) + quote
          );
      })
      .replace(
        /<style([^>]*)>([\s\S]*?)<\/style>/gi,
        (match, attributes, css) =>
          "<style" + attributes + ">" + rewriteCssText(css, target) + "</style>"
      );
  };

  // Leave the body of inline scripts alone: a tag-shaped string or a `<`/`>`
  // comparison there is not markup. Dynamic's own HTML rewrite has already
  // handled URLs inside scripts.
  let rewritten = html
    .split(/(<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>[\s\S]*?<\/script\s*>)/gi)
    .map((block) => {
      if (!/^<script\b/i.test(block)) return rewriteMarkup(block);
      const opening = block.match(
        /^<script\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i
      );
      const end = opening ? opening[0].length : block.indexOf(">") + 1;
      return rewriteMarkup(block.slice(0, end)) + block.slice(end);
    })
    .join("");

  if (!/data-abyss-bridge/i.test(rewritten)) {
    const script =
      '<script src="' +
      bridge +
      '" data-target="' +
      encodedTarget +
      '" data-prefix="' +
      self.__dynamic$config.prefix.replace(/"/g, "&quot;") +
      '" data-abyss-bridge="1"></script>';
    if (/<head(?:\s[^>]*)?>/i.test(rewritten)) {
      rewritten = rewritten.replace(/<head(?:\s[^>]*)?>/i, (head) => head + script);
    } else {
      rewritten = script + rewritten;
    }
  }

  return rewritten;
}

function rewriteTargetResponse(response, target) {
  const type = (response.headers.get("content-type") || "").toLowerCase();
  if (!target || !/^https?:\/\//i.test(target)) return response;

  const isHtml = type.includes("text/html");
  const isCss = type.includes("text/css");
  if (!isHtml && !isCss) return response;

  return response.text().then((body) => {
    const rewritten = isHtml
      ? rewriteHtml(body, target)
      : rewriteCssText(body, target);

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(rewritten, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  });
}

function targetFromProxyUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch (_) {
    return null;
  }
  if (url.origin !== location.origin) return null;

  const prefix = self.__dynamic$config.prefix;
  if (!url.pathname.startsWith(prefix)) return null;

  const relative = url.pathname.slice(prefix.length);
  if (!relative || relative.startsWith("caches/")) return null;
  if (relative === "route") return url.searchParams.get("url");

  try {
    return self.__dynamic.url.decode(url.href);
  } catch (_) {
    return null;
  }
}

async function referrerTarget(request) {
  let referrer = request.referrer;
  if (!referrer && request.clientId) {
    const client = await self.clients.get(request.clientId);
    if (client) referrer = client.url;
  }
  if (!referrer) return null;

  const target = targetFromProxyUrl(referrer);
  if (target) return target;

  try {
    return allowedHost(referrer) ? referrer : null;
  } catch (_) {
    return null;
  }
}

async function redirectRelativeTarget(event) {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return null;

  const config = self.__dynamic$config;
  if (!config) return null;

  const base = self.__ABYSS_BASE__ || "/";
  const path = url.pathname;
  if (path.startsWith(config.prefix)) return null;
  if (path.startsWith(base + "work/")) return null;
  if (
    path === base + "sw.js" ||
    path === base + "config.js" ||
    path === base + "index.html" ||
    path === base + "404.html" ||
    path === base + ".nojekyll"
  ) {
    return null;
  }

  const referrer = await referrerTarget(event.request);
  if (!referrer) return null;

  let remote;
  if (path.startsWith("/_b/")) {
    // The Kahoot client rewrites its own HTTPS calls to /_b/<host>/<path>.
    // Resolve that convention before falling back to a page-relative path.
    const rest = path.slice(4);
    const slash = rest.indexOf("/");
    const host = slash === -1 ? rest : rest.slice(0, slash);
    if (!host || host.indexOf(".") === -1) return null;
    remote =
      "https://" +
      host +
      (slash === -1 ? "/" : rest.slice(slash)) +
      url.search;
  } else {
    try {
      remote = new URL(path + url.search, referrer).href;
    } catch (_) {
      return null;
    }
  }

  if (!allowedHost(remote)) return null;
  return Response.redirect(proxiedTarget(remote), 307);
}

function allowedHost(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return ALLOWED_HOSTS.some(
      (allowed) => host === allowed || host.endsWith("." + allowed)
    );
  } catch (_) {
    return false;
  }
}

async function requestedTarget(request) {
  const config = self.__dynamic$config;
  if (!config) return null;

  const url = new URL(request.url);
  if (!url.pathname.startsWith(config.prefix)) return null;

  const rest = url.pathname.slice(config.prefix.length);
  if (rest === "route") {
    if (request.method === "GET") return url.searchParams.get("url");
    if (request.method === "POST") {
      try {
        const form = await request.clone().formData();
        return form.get("url");
      } catch (_) {
        return null;
      }
    }
    return null;
  }
  if (!rest || rest.startsWith("caches/")) return null;

  try {
    return self.__dynamic.url.decode(url.href);
  } catch (_) {
    return null;
  }
}

async function unlocked() {
  const cache = await caches.open(AUTH_CACHE);
  const response = await cache.match(AUTH_KEY);
  if (!response) return false;

  try {
    const state = await response.json();
    if (state.expires && state.expires > Date.now()) return true;
  } catch (_) {
    // Old or malformed state must not keep the gate open.
  }

  await cache.delete(AUTH_KEY);
  return false;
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
      .then((cache) =>
        cache.put(
          AUTH_KEY,
          new Response(JSON.stringify({ expires: Date.now() + AUTH_TTL }), {
            headers: { "content-type": "application/json" },
          })
        )
      )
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
      const target =
        (await requestedTarget(event.request)) ||
        targetFromProxyUrl(event.request.url);
      if (target && /^https?:\/\//i.test(target) && !allowedHost(target)) {
        return new Response("This proxy is limited to the configured target.", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }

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
        return await rewriteTargetResponse(await dynamic.fetch(event), target);
      }

      // Older or third-party code can still ask this origin for a path that
      // belongs to the target (for example /_b/<host>/... or /icons/...).
      // Send that request through the proxy prefix instead of letting it hit
      // the static Pages host.
      const relativeRedirect = await redirectRelativeTarget(event);
      if (relativeRedirect) return relativeRedirect;

      return await fetch(event.request);
    })()
  );
});
