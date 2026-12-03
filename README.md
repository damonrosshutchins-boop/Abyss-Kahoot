# Abyss-Kahoot

A password-gated proxy for [the Kahoot client](https://clients.x-network.lol/kahoot).

The gateway asks for a password, then opens the client through a service-worker
proxy. The proxy transport is the existing Bare Worker
(`https://abyss-bare.damonrosshutchins.workers.dev/`); GitHub Pages only serves
the static page and proxy assets. The Bare Worker is a public endpoint that
this repository does not configure or restrict (see the security note).

## How it works

- `index.html` is the password gate. The password is checked against a SHA-256
  hash in the page, then the service worker is unlocked for this browser.
- `sw.js` stores the unlocked state in Cache Storage and refuses top-level
  navigation to the proxy prefix until it is unlocked.
- `services/dynamic/` contains the self-hosted Dynamic proxy worker and client.
  The Pages workflow copies it to `/work/`.
- `sw.js` also rewrites proxied HTML and CSS, and `work/abyss-bridge.js` patches
  the page's runtime URL creation (attributes, `srcset`/`imagesrcset`,
  `innerHTML`, style properties, injected `<style>` rules, `CSSStyleSheet`
  calls). This covers the URLs the launcher and game build after load, including
  Kahoot's own `/_b/<host>/...` asset and API routes.
- The bundled client sends WebSockets through the Worker's old Bare v1
  endpoint, which the Worker does not serve. The bridge routes sockets for the
  Kahoot hosts through the Worker's v3 WebSocket transport instead.

## Deploy

Push to `main`; `.github/workflows/pages.yml` rebuilds and deploys the Pages
site. GitHub Pages must be set to **GitHub Actions** as its source.

## Coverage and limitations

The launcher and its game frame are proxied, including the URLs the page builds
at runtime. The host allowlist covers `x-network.lol`, `kahoot.it`, `kahoot.com`,
`fonts.googleapis.com` and `fonts.gstatic.com`; requests to other third-party
services (Google Tag Manager, analytics) are deliberately rejected, so they can
log console errors but are not needed for the launcher or join page.

The local checks cover the launcher, the game PIN page, runtime-created images,
`srcset`/`imagesrcset`, CSS backgrounds, runtime Google Fonts, and the
`/_b/apis.kahoot.it` fetch/XHR routes with the target hosts blocked. They also
confirm that a target-host WebSocket is opened through the Worker's v3
transport, and that a synthetic socket over that transport connects. They do
not exercise a real Kahoot game, which needs a valid game PIN. Local previews
use the same deployed Bare Worker as the site, so the page-side transport path
is the same in both places.

The launcher's optional shell channel (`kahootx.x-network.lol`) is not
reproduced through the proxy: the target answers its `/status` probe with 401
without its Cloudflare clearance cookie. The launcher and game frame work
without that channel.

## Security note

This is a casual access gate, not server-side authentication. Anyone who can
run JavaScript in the page, or write the same Cache Storage entry from the
browser console, can bypass the gate. The password hash is not stored in plain
text, but it is still public in the page source. Use a server-side login if the
content needs real access control.

The host allowlist in `sw.js` only controls what this site's service worker
will proxy. The Bare Worker itself is a public transport: its URL is in
`config.js`, and it is not restricted to this site or to the allowlist. It
should be treated as an open relay until that Worker is separately limited to
the Pages origin and the same hosts.
