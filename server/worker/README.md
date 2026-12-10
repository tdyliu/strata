# Strata signaling Worker (the default service)

The hosted signaling service the app uses by default. One Durable Object per room relays WebRTC offers, answers and ICE candidates; `CodesDO` holds invite codes while their owner is online (at most 24 h). It stores no notes, and the WebSocket Hibernation API keeps idle rooms free of duration charges.

## Deploy (once, on the owner's Cloudflare account)

```sh
pnpm install
pnpm exec wrangler login
pnpm exec wrangler deploy
```

Wrangler prints the URL (`https://strata-signal.<subdomain>.workers.dev`). Put `wss://strata-signal.<subdomain>.workers.dev/ws` into `DEFAULT_SIGNALING` in `app/src/lib/collab/settings.ts` and release.

## TURN (optional, opt-in)

Without TURN the app uses STUN only, which works for most networks. About 10–20% of strict networks need a relay. Cloudflare TURN may be billed per GB, so it stays off unless you add a key:

```sh
pnpm exec wrangler secret put TURN_KEY_ID
pnpm exec wrangler secret put TURN_KEY_TOKEN
```

## Limits (checked 2026-12-10)

Workers Free: 100,000 Durable Object requests a day (incoming WebSocket messages count at a 20:1 ratio), SQLite-backed objects only. A session's signaling is a few dozen messages per pair of people, so this covers thousands of sessions a day. See docs/DECISIONS.md.

Local run: `pnpm exec wrangler dev`.
