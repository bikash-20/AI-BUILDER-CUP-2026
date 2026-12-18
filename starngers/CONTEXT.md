# CONTEXT — Strangers Chat (MU University Community)

## Domain Vocabulary

- **Student**: Anonymous university visitor on `/` with no account or persistent identifier.
- **Session**: A single browser tab's live WebSocket connection to `ChatRoom`, assigned a random `userId` (UUID) and an ephemeral `sessionToken` (UUID) used only for 30-second reconnect grace.
- **Queue**: FIFO waiting pool of connected sessions looking for a partner (`state === "queued"`, ordered by `queuedAt`).
- **Match / Pairing**: Exclusive 1-on-1 link between two distinct sessions (`userId !== partnerId`).
- **Grace Window**: 30-second period after an unintentional socket drop during an active match where the pairing is held in an ephemeral coordination row until the dropped client reconnects via `/ws?resume=<sessionToken>` or the Durable Object alarm expires.
- **Aggregate Store**: SQLite storage inside the single global `ChatRoom` Durable Object (`getByName("global")`) holding only non-content metrics (`totalMessages`, `totalMatches`, `matchesByDay`, `peakOnline`, `startedAt`) and a 100-item ring buffer of content-free system events.
- **Admin**: Operator authenticated at `/admin` via a Bearer token compared in constant time against the `ADMIN_TOKEN` Worker secret.

## Non-Negotiable Privacy & Platform Invariants

1. **Zero message persistence**: Message text is never written to DO storage, SQLite, logs, or admin responses.
2. **No user identifiers in aggregates**: `recentEvents` and counters never store `userId`, `partnerId`, `sessionToken`, or IP addresses.
3. **Hibernation safety**: Active connections use `ctx.acceptWebSocket(server)` with per-socket state serialized via `ws.serializeAttachment(...)` and rebuilt from `ctx.getWebSockets()` on wake.
4. **Cloudflare Free Tier**: `ChatRoom` uses SQLite-backed Durable Objects (`new_sqlite_classes` in `wrangler.jsonc`).
5. **XSS safety**: Client renders all incoming messages strictly as text nodes (never `innerHTML` / `dangerouslySetInnerHTML`).
6. **Transport & Auth**: WSS enforced for non-localhost upgrades; `/admin/stats` enforces strict CORS (`ALLOWED_ORIGINS`) and constant-time SHA-256 Bearer comparison.

## Module Map & Test Seams

1. **`@strangers/protocol`** (`packages/protocol/src/protocol.ts`)
   - **Seam**: Pure message parser/validator (`parseClientMessage`, `parseServerMessage`) and protocol constants (`MAX_MESSAGE_LENGTH = 1000`, `RATE_LIMIT_MAX = 10`, `RATE_LIMIT_WINDOW_MS = 10_000`, `RECONNECT_GRACE_MS = 30_000`).
2. **`@strangers/worker`** (`apps/worker/src/`)
   - **Primary seam**: Worker HTTP + WebSocket interface (`/ws`, `/admin/stats`, `/health`) exercised inside the Workers runtime (`@cloudflare/vitest-plugin`), including hibernation eviction (`evictDurableObject`) and alarm execution (`runDurableObjectAlarm`).
   - **Deep internal modules**:
     - `ChatRoom` (`chat-room.ts`): WebSocket hibernation lifecycle, FIFO matcher, relay, rate limiter, typing relay, grace alarm.
     - `StatsStore` (`stats-store.ts`): SQLite schema, atomic counter updates, 100-event ring buffer, ephemeral pending-disconnect table.
     - `admin-auth.ts`: Constant-time Bearer verification and CORS origin validation.
3. **`@strangers/web`** (`apps/web/src/`)
   - **Seam**: `ChatSessionClient` (`lib/chat-session.ts`) tested against a fake WebSocket adapter (connection states, exponential backoff 1s→30s, resume token handoff, typing debounce, XSS-safe message records) + `AdminClient` (`lib/admin-client.ts`) tested against a fake `fetch` adapter.
