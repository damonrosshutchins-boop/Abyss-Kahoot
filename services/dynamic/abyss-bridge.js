/*
 * Abyss runtime URL bridge.
 *
 * The target page builds a lot of URLs after load: React sets image src and
 * CSS background URLs, lazy loaders set attributes, and JSONP helpers append
 * script tags. The service worker cannot see those URLs until the browser has
 * already resolved them, so this small same-origin bridge rewrites the target
 * hosts before the browser uses them.
 *
 * It deliberately leaves local URLs alone. The target's own Kahoot client
 * turns kahoot.it requests into /_b/<host>/... on this origin, and the service
 * worker routes those; re-encoding them here would nest the proxy.
 */
(function () {
  "use strict";

  if (window.__ABYSS_BRIDGE__) return;

  var script = document.currentScript;
  var configuredTarget = script && script.getAttribute("data-target");
  var configuredPrefix = script && script.getAttribute("data-prefix");

  var base = window.__dynamic$baseURL;
  if (!base && configuredTarget) {
    try {
      base = decodeURIComponent(configuredTarget);
    } catch (_) {
      base = configuredTarget;
    }
  }
  if (!base) {
    try {
      base = document.baseURI || location.href;
    } catch (_) {
      base = location.href;
    }
  }

  var skipped = /^(?:#|\?|data:|blob:|javascript:|mailto:|tel:|about:|chrome-extension:|moz-extension:)/i;

  // Use an own-property check: a class that extends one of these wrappers
  // inherits the static marker, which would hide the wrapper it replaced.
  function marked(value) {
    return !!(
      value && Object.prototype.hasOwnProperty.call(value, "__abyssBridge")
    );
  }

  function absolute(value) {
    try {
      return new URL(value, base).href;
    } catch (_) {
      return "";
    }
  }

  function prefix() {
    if (
      window.__dynamic$config &&
      typeof window.__dynamic$config.prefix === "string"
    ) {
      return window.__dynamic$config.prefix;
    }
    if (configuredPrefix) return configuredPrefix;
    return "/classes/english/";
  }

  function encode(value) {
    var target = String(value);
    var config = window.__dynamic$config || {};
    var codecs = window.__dynamic && window.__dynamic.encoding;
    var codec = codecs && codecs[config.encoding || "xor"];

    // Prefer the proxy's selected codec so the service worker decodes exactly
    // what the client encoded.
    if (codec && typeof codec.encode === "function") {
      try {
        return location.origin + prefix() + codec.encode(target);
      } catch (_) {
        // Fall through to the local encoder below.
      }
    }

    // The shipped config uses xor with a two-character stride: the first of
    // each pair is left alone and the second is XORed with 2. Encoding every
    // character instead makes the target URL undecodable.
    var encoded = target
      .split("")
      .map(function (character, index) {
        var code = character.charCodeAt(0);
        if (index % 2 === 0 || code < 0 || code > 0xffff) return character;
        return String.fromCharCode(code ^ 2);
      })
      .join("");

    return location.origin + prefix() + encodeURIComponent(encoded);
  }

  function shouldRewrite(value) {
    if (typeof value !== "string") return false;
    var trimmed = value.trim();
    if (!trimmed || skipped.test(trimmed)) return false;
    if (trimmed.indexOf(prefix()) === 0) return false;

    var resolved = absolute(trimmed);
    if (!resolved) return false;

    var parsed;
    try {
      parsed = new URL(resolved);
    } catch (_) {
      return false;
    }

    // This also protects /_b/..., /_ws/..., /work/... and already-proxied
    // URLs from being encoded a second time.
    if (parsed.origin === location.origin) return false;

    var host = parsed.hostname.toLowerCase();
    var targetHost = "";
    try {
      targetHost = new URL(base).hostname.toLowerCase();
    } catch (_) {}

    return (
      host === targetHost ||
      host === "x-network.lol" ||
      host.endsWith(".x-network.lol") ||
      host === "kahoot.it" ||
      host.endsWith(".kahoot.it") ||
      host === "kahoot.com" ||
      host.endsWith(".kahoot.com") ||
      host === "fonts.googleapis.com" ||
      host === "fonts.gstatic.com"
    );
  }

  function rewrite(value) {
    if (!shouldRewrite(value)) return value;
    return encode(absolute(value));
  }

  function splitSrcset(value) {
    var parts = [];
    var current = "";
    var state = "start"; // start, url, data, descriptor

    for (var index = 0; index < value.length; index++) {
      var character = value[index];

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

  function rewriteSrcset(value) {
    if (typeof value !== "string") return value;
    return splitSrcset(value)
      .map(function (part) {
        var trimmed = part.trim();
        var match = trimmed.match(/^(\S+)([\s\S]*)$/);
        if (!match) return part;
        return rewrite(match[1]) + match[2];
      })
      .join(", ");
  }

  function rewriteCss(value) {
    if (typeof value !== "string") return value;
    return value
      .replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, function (match, quote, url) {
        var rewritten = rewrite(url);
        return rewritten === url
          ? match
          : "url(" + quote + rewritten + quote + ")";
      })
      .replace(/@import\s+(["'])(.*?)\1/gi, function (match, quote, url) {
        var rewritten = rewrite(url);
        return rewritten === url
          ? match
          : "@import " + quote + rewritten + quote;
      });
  }

  function rewriteMarkup(markup) {
    if (typeof markup !== "string") return markup;
    return markup
      .replace(/<style([^>]*)>([\s\S]*?)<\/style>/gi, function (match, attributes, css) {
        return "<style" + attributes + ">" + rewriteCss(css) + "</style>";
      })
      .replace(/<(?:"[^"]*"|'[^']*'|[^>"'])*>/g, function (tag) {
        if (tag.startsWith("<!") || tag.startsWith("<?")) return tag;
        return tag
          .replace(
            /\b(src|href|action|data|poster)=(["'])(.*?)\2/gi,
            function (match, attribute, quote, url) {
              return (
                attribute +
                "=" +
                quote +
                rewrite(url) +
                quote
              );
            }
          )
          .replace(
            /\b(srcset|imagesrcset)=(["'])(.*?)\2/gi,
            function (match, attribute, quote, value) {
              return (
                attribute +
                "=" +
                quote +
                rewriteSrcset(value) +
                quote
              );
            }
          )
          .replace(
            /\bstyle=(["'])(.*?)\1/gi,
            function (match, quote, value) {
              return (
                "style=" +
                quote +
                rewriteCss(value) +
                quote
              );
            }
          );
      });
  }

  function installSetAttribute() {
    var native = Element.prototype.setAttribute;
    if (!native || marked(native)) return;
    var setAttribute = function (name, value) {
      var attribute = String(name).toLowerCase();
      if (attribute === "srcset") {
        value = rewriteSrcset(String(value));
      } else if (attribute === "imagesrcset") {
        value = rewriteSrcset(String(value));
      } else if (
        attribute === "src" ||
        attribute === "href" ||
        attribute === "action" ||
        attribute === "data" ||
        attribute === "poster" ||
        attribute === "xlink:href"
      ) {
        value = rewrite(String(value));
      } else if (attribute === "style") {
        value = rewriteCss(String(value));
      }
      return native.call(this, name, value);
    };
    setAttribute.__abyssBridge = true;
    Element.prototype.setAttribute = setAttribute;
  }

  function installSetAttributeNS() {
    var native = Element.prototype.setAttributeNS;
    if (!native || marked(native)) return;
    var setAttributeNS = function (namespace, name, value) {
      if (/(^|:)href$/i.test(String(name))) {
        value = rewrite(String(value));
      }
      return native.call(this, namespace, name, value);
    };
    setAttributeNS.__abyssBridge = true;
    Element.prototype.setAttributeNS = setAttributeNS;
  }

  function isStyleElement(node) {
    return (
      typeof HTMLStyleElement !== "undefined" &&
      node instanceof HTMLStyleElement
    );
  }

  function rewriteStyleText(node) {
    if (node && (node.nodeType === 3 || node.nodeType === 4)) {
      try {
        node.data = rewriteCss(node.data);
      } catch (_) {
        // Read-only text nodes are left alone.
      }
      return node;
    }
    return typeof node === "string" ? rewriteCss(node) : node;
  }

  // The game's CSS-in-JS layer builds asset URLs from the page's logical
  // origin, so its rules point at the target host. It injects them as a new
  // <style> element's text, which never passes through setAttribute or the
  // innerHTML hook. Rewrite that text wherever it arrives.
  function installStyleTextHooks() {
    if (typeof Node !== "undefined" && typeof Element !== "undefined") {
      var textContent = Object.getOwnPropertyDescriptor(
        Node.prototype,
        "textContent"
      );
      if (textContent && textContent.set && !marked(textContent.set)) {
        var setTextContent = function (value) {
          return textContent.set.call(
            this,
            isStyleElement(this) ? rewriteCss(String(value)) : value
          );
        };
        setTextContent.__abyssBridge = true;
        Object.defineProperty(Node.prototype, "textContent", {
          configurable: true,
          enumerable: textContent.enumerable,
          get: textContent.get,
          set: setTextContent,
        });
      }

      var nodeValue = Object.getOwnPropertyDescriptor(
        Node.prototype,
        "nodeValue"
      );
      if (nodeValue && nodeValue.set && !marked(nodeValue.set)) {
        var setNodeValue = function (value) {
          return nodeValue.set.call(
            this,
            this.parentNode && isStyleElement(this.parentNode)
              ? rewriteCss(String(value))
              : value
          );
        };
        setNodeValue.__abyssBridge = true;
        Object.defineProperty(Node.prototype, "nodeValue", {
          configurable: true,
          enumerable: nodeValue.enumerable,
          get: nodeValue.get,
          set: setNodeValue,
        });
      }

      if (typeof CharacterData !== "undefined") {
        var data = Object.getOwnPropertyDescriptor(
          CharacterData.prototype,
          "data"
        );
        if (data && data.set && !marked(data.set)) {
          var setData = function (value) {
            return data.set.call(
              this,
              this.parentNode && isStyleElement(this.parentNode)
                ? rewriteCss(String(value))
                : value
            );
          };
          setData.__abyssBridge = true;
          Object.defineProperty(CharacterData.prototype, "data", {
            configurable: true,
            enumerable: data.enumerable,
            get: data.get,
            set: setData,
          });
        }
      }

      ["appendChild", "insertBefore", "replaceChild"].forEach(function (name) {
        var native = Node.prototype[name];
        if (!native || marked(native)) return;
        var wrapper = function (node, reference) {
          if (isStyleElement(this)) node = rewriteStyleText(node);
          return native.call(this, node, reference);
        };
        wrapper.__abyssBridge = true;
        Node.prototype[name] = wrapper;
      });

      ["append", "prepend"].forEach(function (name) {
        var native = Element.prototype[name];
        if (!native || marked(native)) return;
        var wrapper = function () {
          var args = Array.prototype.slice.call(arguments);
          if (isStyleElement(this)) args = args.map(rewriteStyleText);
          return native.apply(this, args);
        };
        wrapper.__abyssBridge = true;
        Element.prototype[name] = wrapper;
      });
    }
  }

  var NativeWebSocket =
    typeof window.WebSocket === "function" ? window.WebSocket : null;

  function looksNative(value) {
    try {
      return /\{\s*\[native code\]\s*\}/.test(String(value));
    } catch (_) {
      return false;
    }
  }

  // The bundled client can replace WebSocket before this bridge runs, leaving
  // its v1 wrapper as "native". A class wrapper keeps the platform prototype as
  // its parent, so the real constructor can be recovered from that chain.
  function cleanNativeWebSocket() {
    if (NativeWebSocket && looksNative(NativeWebSocket)) return NativeWebSocket;
    try {
      var proto = NativeWebSocket && NativeWebSocket.prototype;
      var parent = proto && Object.getPrototypeOf(proto);
      var candidate = parent && parent.constructor;
      if (
        candidate &&
        candidate !== Object &&
        looksNative(candidate) &&
        candidate.prototype === parent
      ) {
        return candidate;
      }
    } catch (_) {}
    return NativeWebSocket;
  }

  function allowedSocket(value) {
    var resolved = absolute(String(value));
    if (!resolved) return false;
    try {
      var parsed = new URL(resolved);
      if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return false;
      var host = parsed.hostname.toLowerCase();
      var targetHost = "";
      try {
        targetHost = new URL(base).hostname.toLowerCase();
      } catch (_) {}
      return (
        host === targetHost ||
        host === "x-network.lol" ||
        host.endsWith(".x-network.lol") ||
        host === "kahoot.it" ||
        host.endsWith(".kahoot.it") ||
        host === "kahoot.com" ||
        host.endsWith(".kahoot.com")
      );
    } catch (_) {
      return false;
    }
  }

  // The bundled client sends every WebSocket through the old Bare v1 JSON
  // handshake. The deployed worker does not serve /v1/ (it answers 404), but it
  // does serve the v3 WebSocket transport, so route target sockets there and
  // leave unrelated sockets on the native implementation.
  function installWebSocket() {
    var platform = cleanNativeWebSocket();
    if (!platform) return;
    var current = window.WebSocket;
    if (marked(current)) return;

    var AbyssWebSocket = function (url, protocols) {
      if (!(this instanceof AbyssWebSocket)) {
        throw new TypeError(
          "Failed to construct 'WebSocket': Please use the 'new' operator."
        );
      }
      if (allowedSocket(url)) {
        var bare = window.__dynamic && window.__dynamic.bare;
        if (bare && bare.client && typeof bare.createWebSocket === "function") {
          try {
            return bare.createWebSocket(
              absolute(String(url)),
              protocols === undefined ? [] : protocols,
              {}
            );
          } catch (_) {
            // Fall through to the platform implementation.
          }
        }
      }
      return protocols === undefined
        ? new platform(url)
        : new platform(url, protocols);
    };

    AbyssWebSocket.prototype = platform.prototype;
    ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (name) {
      AbyssWebSocket[name] = platform[name];
    });
    try {
      Object.defineProperty(AbyssWebSocket, "name", { value: "WebSocket" });
      Object.defineProperty(AbyssWebSocket, "length", {
        value: platform.length || 1,
      });
    } catch (_) {}
    AbyssWebSocket.__abyssBridge = true;
    window.WebSocket = AbyssWebSocket;
  }

  installSetAttribute();
  installSetAttributeNS();
  installStyleTextHooks();
  installWebSocket();

  // The target's own inline shim also patches setAttribute and the DOM helpers
  // and can replace an earlier wrapper without calling through it. Re-apply
  // once the document's inline scripts have finished, so game-created elements
  // and sockets still pass through this bridge.
  function refreshAttributePatches() {
    installSetAttribute();
    installSetAttributeNS();
    installStyleTextHooks();
    installWebSocket();
  }
  document.addEventListener("DOMContentLoaded", refreshAttributePatches, {
    once: true,
  });
  setTimeout(refreshAttributePatches, 0);

  var innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
  if (innerHTML && innerHTML.set && !marked(innerHTML.set)) {
    var setInnerHTML = function (value) {
      return innerHTML.set.call(
        this,
        isStyleElement(this)
          ? rewriteCss(String(value))
          : rewriteMarkup(String(value))
      );
    };
    setInnerHTML.__abyssBridge = true;
    Object.defineProperty(Element.prototype, "innerHTML", {
      configurable: true,
      enumerable: innerHTML.enumerable,
      get: innerHTML.get,
      set: setInnerHTML,
    });
  }

  var outerHTML = Object.getOwnPropertyDescriptor(Element.prototype, "outerHTML");
  if (outerHTML && outerHTML.set && !marked(outerHTML.set)) {
    var setOuterHTML = function (value) {
      return outerHTML.set.call(this, rewriteMarkup(String(value)));
    };
    setOuterHTML.__abyssBridge = true;
    Object.defineProperty(Element.prototype, "outerHTML", {
      configurable: true,
      enumerable: outerHTML.enumerable,
      get: outerHTML.get,
      set: setOuterHTML,
    });
  }

  var nativeInsertAdjacentHTML = Element.prototype.insertAdjacentHTML;
  if (nativeInsertAdjacentHTML && !marked(nativeInsertAdjacentHTML)) {
    var insertAdjacentHTML = function (position, markup) {
      return nativeInsertAdjacentHTML.call(
        this,
        position,
        rewriteMarkup(String(markup))
      );
    };
    insertAdjacentHTML.__abyssBridge = true;
    Element.prototype.insertAdjacentHTML = insertAdjacentHTML;
  }

  function patchStyleProperty(name) {
    var descriptor = Object.getOwnPropertyDescriptor(
      CSSStyleDeclaration.prototype,
      name
    );
    if (!descriptor || !descriptor.set || marked(descriptor.set)) return;

    var setter = function (value) {
      return descriptor.set.call(this, rewriteCss(String(value)));
    };
    setter.__abyssBridge = true;
    Object.defineProperty(CSSStyleDeclaration.prototype, name, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get: descriptor.get,
      set: setter,
    });
  }

  if (typeof CSSStyleDeclaration !== "undefined") {
    [
      "background",
      "backgroundImage",
      "borderImage",
      "borderImageSource",
      "content",
      "cssText",
      "cursor",
      "listStyleImage",
      "maskImage",
      "webkitMaskImage",
    ].forEach(patchStyleProperty);

    var nativeSetProperty = CSSStyleDeclaration.prototype.setProperty;
    if (nativeSetProperty && !marked(nativeSetProperty)) {
      var setProperty = function (name, value, priority) {
        return nativeSetProperty.call(this, name, rewriteCss(String(value)), priority);
      };
      setProperty.__abyssBridge = true;
      CSSStyleDeclaration.prototype.setProperty = setProperty;
    }
  }

  if (typeof CSSStyleSheet !== "undefined") {
    var sheet = CSSStyleSheet.prototype;
    ["insertRule", "replaceSync"].forEach(function (name) {
      var native = sheet[name];
      if (!native || marked(native)) return;
      var wrapper = function (value, index) {
        return native.call(
          this,
          typeof value === "string" ? rewriteCss(value) : value,
          index
        );
      };
      wrapper.__abyssBridge = true;
      sheet[name] = wrapper;
    });

    var nativeReplace = sheet.replace;
    if (nativeReplace && !marked(nativeReplace)) {
      var replace = function (value) {
        return nativeReplace.call(
          this,
          typeof value === "string" ? rewriteCss(value) : value
        );
      };
      replace.__abyssBridge = true;
      sheet.replace = replace;
    }
  }

  window.__ABYSS_BRIDGE__ = {
    base: base,
    rewrite: rewrite,
    rewriteSrcset: rewriteSrcset,
    rewriteCss: rewriteCss,
    rewriteMarkup: rewriteMarkup,
  };
})();
