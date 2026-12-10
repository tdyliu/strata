# Strata collaboration signaling

Strata collaborates peer to peer: edits, cursors, images and PDF pages go straight between devices over WebRTC. A signaling service only introduces devices to each other (it relays connection offers and holds short invite codes while their owner is online). **It never sees or stores notes.**

Most people never touch this folder: the app uses the hosted service by default (`worker/`, a Cloudflare Worker), and a host's own app runs signaling on the LAN for sessions without internet.

Run your own if you'd rather not depend on the hosted one (a school, a company, a homelab):

```sh
cp .env.example .env        # set PORT; TURN_* only if you run coturn
docker compose up -d        # or: docker compose --profile turn up -d
```

Then put it behind your reverse proxy with TLS and WebSocket upgrade on `/ws`, and in Strata set **Settings > Collaboration > Signaling server** to `wss://your.domain/ws`. Invite links made after that carry your server's address, so guests use it too.

## TURN

About 10–20% of networks (strict school or office firewalls) block direct connections. A TURN relay forwards encrypted traffic for those. The `turn` compose profile runs coturn with `use-auth-secret`; this server hands out one-hour credentials from the shared `TURN_SECRET`. coturn needs UDP/TCP 3478 and its relay port range reachable from the internet.

## Layout

- `shared/protocol.ts`: the protocol and the room/code logic, shared with the Worker and mirrored by the app's LAN server.
- `node/`: this server (Node 24 runs the TypeScript directly).
- `worker/`: the Cloudflare Worker.

Tests: `pnpm install && pnpm test`.
