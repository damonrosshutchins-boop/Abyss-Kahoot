# Abyss-Kahoot

A private, password-gated proxy for [the Kahoot client](https://clients.x-network.lol/kahoot).

The gateway asks for a password, then opens the client through a service-worker
proxy. The proxy transport is the existing Bare Worker
(`https://abyss-bare.damonrosshutchins.workers.dev/`); GitHub Pages only serves
the static page and proxy assets.

## How it works

- `index.html` is the password gate. The password is checked against a SHA-256
  hash in the page, then the service worker is unlocked for this browser.
- `sw.js` stores the unlocked state in Cache Storage and refuses top-level
  navigation to the proxy prefix until it is unlocked.
- `services/dynamic/` contains the self-hosted Dynamic proxy worker and client.
  The Pages workflow copies it to `/work/`.

## Deploy

Push to `main`; `.github/workflows/pages.yml` rebuilds and deploys the Pages
site. GitHub Pages must be set to **GitHub Actions** as its source.

## Security note

This is a casual access gate, not server-side authentication. Anyone who can
run JavaScript in the page can bypass a browser-side password check. The
password hash is not stored in plain text, but it is still in the page source.
