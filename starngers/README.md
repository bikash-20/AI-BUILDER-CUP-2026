# MU Strangers — Ephemeral University Chat (Metropolitan University)

Mobile-first anonymous 1-on-1 real-time text chat for Metropolitan University students, hosted **100% on Cloudflare** (Workers Static Assets + Cloudflare Worker + SQLite-backed `ChatRoom` Durable Object on a single origin).

Zero message content or user identifiers are ever persisted.

## Architecture (All-in-One Cloudflare Workers)

- `packages/protocol` — Shared TypeScript protocol types, constants (`1000` char limit, `10 msg / 10s` rate limit, `30s` reconnect grace), and runtime frame parsers.
- `apps/web` — Mobile-first Next.js App Router + Tailwind CSS v4 static export (`apps/web/out`) featuring an MU Strangers wordmark, full-bleed campus background, PWA install support, safe-area thumb-zone UI, student chat (`/`), and live 5s-polling admin dashboard (`/admin`). Automatically uses same-origin `wss://<host>/ws` and `<origin>/admin/stats`.
- `apps/worker` — Single Cloudflare Worker (`mu-strangers`) serving static assets via `env.ASSETS`, WebSocket Hibernation (`ctx.acceptWebSocket` + `serializeAttachment`) on `/ws`, SQLite-backed `ChatRoom` Durable Object (`new_sqlite_classes`, free-tier compatible), DO alarm for 30s reconnect grace, and constant-time SHA-256 Bearer auth on `GET /admin/stats`.

## Local Development

```bash
pnpm install
pnpm dev          # Builds apps/web/out and runs wrangler dev at http://localhost:8787
```

Open `http://localhost:8787` in two tabs to test matching and chat, and `http://localhost:8787/admin` with `ADMIN_TOKEN` from `apps/worker/.dev.vars`.

## Tests & Checks

```bash
pnpm test         # Runs @strangers/protocol, @strangers/worker (Workers runtime), and @strangers/web tests
pnpm typecheck    # Strict TypeScript checks across all packages
pnpm build        # Static Next.js export into apps/web/out
```

## Deployment (Single CLI — Cloudflare Only)

```bash
pnpm run deploy                                # Builds static frontend + deploys Worker, Assets, and ChatRoom DO
cd apps/worker && pnpm exec wrangler secret put ADMIN_TOKEN
```
