# MU Strangers

MU Strangers is a mobile-first, anonymous 1-on-1 chat for Metropolitan University students. It runs on one Cloudflare Worker origin with static assets, WebSocket chat, and a SQLite-backed Durable Object.

The application source lives in [`starngers/`](./starngers/). Message text and user identifiers are not persisted.

## Stack

- `starngers/apps/web` — Next.js static export, Tailwind CSS, PWA, and admin dashboard
- `starngers/apps/worker` — Cloudflare Worker, WebSocket hibernation, and `ChatRoom` Durable Object
- `starngers/packages/protocol` — Shared protocol types, constants, and runtime parsers

## Local development

```bash
cd starngers
pnpm install
pnpm dev
```

The local Worker runs at `http://localhost:8787`. Open it in two browser tabs to test matching and chat. The admin dashboard is available at `/admin` and requires `ADMIN_TOKEN` from `apps/worker/.dev.vars`.

## Validation

```bash
cd starngers
pnpm test
pnpm typecheck
pnpm build
```

## Deployment

```bash
cd starngers
pnpm run deploy
cd apps/worker
pnpm exec wrangler secret put ADMIN_TOKEN
```

The deploy command builds the static frontend and deploys the Worker, static assets, and Durable Object to Cloudflare.
