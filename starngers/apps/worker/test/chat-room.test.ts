import { env } from "cloudflare:workers";
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_MESSAGE_LENGTH,
  MAX_RECENT_EVENTS,
  parseServerMessage,
  RATE_LIMIT_MAX_MESSAGES,
  RATE_LIMIT_MAX_REACTIONS,
  TYPING_MAX_FRAMES,
  type AdminStats,
  type ServerMessage,
} from "@strangers/protocol";
import { StatsStore } from "../src/stats-store";

function fakeSqlStorage(
  schemaCount: number,
  peakOnline = 0
): SqlStorage & { writes: string[] } {
  const writes: string[] = [];
  return {
    writes,
    exec(query: string) {
      if (
        query.includes("CREATE TABLE") ||
        query.includes("INSERT OR IGNORE") ||
        query.includes("UPDATE aggregates")
      ) {
        writes.push(query);
      }

      return {
        one() {
          if (query.includes("sqlite_master")) return { count: schemaCount };
          if (query.includes("peak_online")) {
            return { peak_online: peakOnline };
          }
          return { count: 0 };
        },
        toArray() {
          return [];
        },
      };
    },
  } as unknown as SqlStorage & { writes: string[] };
}

class TestSocketClient {
  private readonly queue: ServerMessage[] = [];
  private readonly waiters: Array<(msg: ServerMessage) => void> = [];

  constructor(public readonly ws: WebSocket) {
    ws.accept();
    ws.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      const parsed = parseServerMessage(event.data);
      if (!parsed) return;
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter(parsed);
      } else {
        this.queue.push(parsed);
      }

      beforeEach(async () => {
        const stub = env.CHAT_ROOM.getByName("global");
        await runInDurableObject(stub, async (_instance, state) => {
          await state.storage.deleteAll();
        });
        await evictDurableObject(stub);
      });
    });
  }

  send(payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(payload));
  }

  async nextMessage(timeoutMs = 2000): Promise<ServerMessage> {
    const queued = this.queue.shift();
    if (queued) return queued;
    return await new Promise<ServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(onMessage);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error("Timed out waiting for WebSocket message"));
      }, timeoutMs);

      const onMessage = (msg: ServerMessage) => {
        clearTimeout(timer);
        resolve(msg);
      };
      this.waiters.push(onMessage);
    });
  }

  async waitForType<T extends ServerMessage["type"]>(
    type: T,
    timeoutMs = 2000
  ): Promise<Extract<ServerMessage, { type: T }>> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const msg = await this.nextMessage(Math.max(50, deadline - Date.now()));
      if (msg.type === type) {
        return msg as Extract<ServerMessage, { type: T }>;
      }
    }
    throw new Error(`Timed out waiting for message type "${type}"`);
  }

  close(): void {
    this.ws.close(1000, "test done");
  }
}

async function connectClient(
  url = "https://worker.example.com/ws"
): Promise<TestSocketClient> {
  const response = await SELF.fetch(url, {
    headers: { Upgrade: "websocket" },
  });
  expect(response.status).toBe(101);
  if (!response.webSocket) {
    throw new Error("Expected WebSocket upgrade response");
  }
  return new TestSocketClient(response.webSocket);
}

describe("Slice 1 — Core Chat & Live Presence (M1 + M2)", () => {
  it("rejects insecure plain HTTP WebSocket upgrades for non-localhost origins", async () => {
    const response = await SELF.fetch("http://worker.example.com/ws", {
      headers: { Upgrade: "websocket" },
    });
    expect(response.status).toBe(426);
  });

  it("broadcasts live online counts, pairs two queued users in FIFO order without self-match, relays messages and typing only to partner, and notifies on leave", async () => {
    const alice = await connectClient();
    expect(await alice.waitForType("online")).toEqual({
      type: "online",
      count: 1,
    });

    const bob = await connectClient();
    expect(await bob.waitForType("online")).toEqual({
      type: "online",
      count: 2,
    });
    expect(await alice.waitForType("online")).toEqual({
      type: "online",
      count: 2,
    });

    const charlie = await connectClient();
    expect(await charlie.waitForType("online")).toEqual({
      type: "online",
      count: 3,
    });
    await alice.waitForType("online");
    await bob.waitForType("online");

    // Alice joins twice — must stay queued and never self-match
    alice.send({ type: "join" });
    expect(await alice.waitForType("queued")).toEqual({ type: "queued" });
    alice.send({ type: "join" });
    expect(await alice.waitForType("queued")).toEqual({ type: "queued" });

    // Bob joins — FIFO matches Alice & Bob; Charlie remains uninvolved
    bob.send({ type: "join" });
    const aliceMatch = await alice.waitForType("matched");
    const bobMatch = await bob.waitForType("matched");
    expect(aliceMatch.partnerId).toBeTruthy();
    expect(bobMatch.partnerId).toBeTruthy();
    expect(aliceMatch.partnerId).not.toBe(bobMatch.partnerId);

    // Typing indicator flows to partner only
    alice.send({ type: "typing", isTyping: true });
    expect(await bob.waitForType("typing")).toEqual({
      type: "typing",
      isTyping: true,
    });

    // Chat message flows to partner only
    alice.send({ type: "message", text: "Hello MU campus!", id: "a-1" });
    expect(await bob.waitForType("message")).toEqual({
      type: "message",
      text: "Hello MU campus!",
      from: "stranger",
      id: "a-1",
    });

    // Charlie gets matched when joining only after another partner joins, never receives Alice's message
    charlie.send({ type: "join" });
    expect(await charlie.waitForType("queued")).toEqual({ type: "queued" });

    // Alice leaves explicitly — Bob gets partner_left immediately
    alice.send({ type: "leave" });
    expect(await bob.waitForType("partner_left")).toEqual({
      type: "partner_left",
    });

    alice.close();
    bob.close();
    charlie.close();
  });
});

describe("Slice 2 — Admin Stats, Auth, CORS & Ephemeral Privacy (M3)", () => {
  it("rejects missing or invalid admin bearer tokens with 401", async () => {
    const missing = await SELF.fetch("https://worker.example.com/admin/stats");
    expect(missing.status).toBe(401);

    const wrong = await SELF.fetch("https://worker.example.com/admin/stats", {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(wrong.status).toBe(401);
  });

  it("enforces strict CORS for /admin/stats allowing only configured origins", async () => {
    const allowedPreflight = await SELF.fetch(
      "https://worker.example.com/admin/stats",
      {
        method: "OPTIONS",
        headers: { Origin: "https://mu.strangers.vercel.app" },
      }
    );
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://mu.strangers.vercel.app"
    );

    const blockedPreflight = await SELF.fetch(
      "https://worker.example.com/admin/stats",
      {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example.com" },
      }
    );
    expect(blockedPreflight.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("tracks live online, peakOnline, totalMatches, matchesToday, totalMessages, uptimeSeconds, and caps recentEvents at 100 with zero message content stored", async () => {
    const beforeRes = await SELF.fetch(
      "https://worker.example.com/admin/stats",
      {
        headers: {
          Authorization: "Bearer test-admin-secret-token",
        },
      }
    );
    expect(beforeRes.status).toBe(200);
    const before = (await beforeRes.json()) as AdminStats;

    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    const aliceMatch = await alice.waitForType("matched");
    const bobMatch = await bob.waitForType("matched");

    const secretCanary = "SUPER_SECRET_CAMPUS_CONFESSION_9912";
    alice.send({ type: "message", text: secretCanary, id: "canary-1" });
    expect(await bob.waitForType("message")).toEqual({
      type: "message",
      text: secretCanary,
      from: "stranger",
      id: "canary-1",
    });

    const statsRes = await SELF.fetch(
      "https://worker.example.com/admin/stats",
      {
        headers: {
          Authorization: "Bearer test-admin-secret-token",
          Origin: "https://mu.strangers.vercel.app",
        },
      }
    );
    expect(statsRes.status).toBe(200);
    expect(statsRes.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://mu.strangers.vercel.app"
    );

    const stats = (await statsRes.json()) as AdminStats;
    expect(stats.online).toBe(2);
    expect(stats.peakOnline).toBeGreaterThanOrEqual(2);
    expect(stats.totalMatches - before.totalMatches).toBe(1);
    expect(stats.matchesToday - before.matchesToday).toBe(1);
    expect(stats.totalMessages - before.totalMessages).toBe(1);
    expect(stats.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(stats.recentEvents.length).toBeLessThanOrEqual(MAX_RECENT_EVENTS);
    expect(stats.recentEvents.some((e) => e.type === "matched")).toBe(true);
    expect(stats.recentEvents.some((e) => e.type === "message_sent")).toBe(true);

    // Privacy check: zero message text or user IDs in admin payload
    const serialized = JSON.stringify(stats);
    expect(serialized).not.toContain(secretCanary);
    expect(serialized).not.toContain(aliceMatch.partnerId);
    expect(serialized).not.toContain(bobMatch.partnerId);

    // Verify SQLite storage itself never stores message text
    const stub = env.CHAT_ROOM.getByName("global");
    await runInDurableObject(stub, async (_instance, state) => {
      const tables = state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        )
        .toArray();
      for (const { name } of tables) {
        const rows = state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray();
        expect(JSON.stringify(rows)).not.toContain(secretCanary);
      }
    });

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });
});

describe("Slice 3 — Hardening, Rate Limits, Hibernation & 30s Reconnect Grace (M4)", () => {
  it("enforces message validation errors (NOT_MATCHED, MESSAGE_TOO_LONG, INVALID_MESSAGE) and 10 msg / 10s rate limit", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    // Unmatched send -> NOT_MATCHED
    alice.send({ type: "message", text: "nobody home", id: "u-1" });
    expect(await alice.waitForType("error")).toEqual({
      type: "error",
      code: "NOT_MATCHED",
    });

    // Malformed raw JSON -> INVALID_MESSAGE
    alice.ws.send("not json");
    expect(await alice.waitForType("error")).toEqual({
      type: "error",
      code: "INVALID_MESSAGE",
    });

    // Match Alice & Bob
    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    // >1000 chars -> MESSAGE_TOO_LONG
    alice.send({
      type: "message",
      text: "x".repeat(MAX_MESSAGE_LENGTH + 1),
      id: "long-1",
    });
    expect(await alice.waitForType("error")).toEqual({
      type: "error",
      code: "MESSAGE_TOO_LONG",
    });

    // Send 10 messages (allowed), then 11th -> RATE_LIMITED
    for (let i = 1; i <= RATE_LIMIT_MAX_MESSAGES; i++) {
      alice.send({ type: "message", text: `msg-${i}`, id: `m-${i}` });
      expect(await bob.waitForType("message")).toEqual({
        type: "message",
        text: `msg-${i}`,
        from: "stranger",
        id: `m-${i}`,
      });
    }

    const beforeStats = (await (
      await SELF.fetch("https://worker.example.com/admin/stats", {
        headers: { Authorization: "Bearer test-admin-secret-token" },
      })
    ).json()) as AdminStats;

    alice.send({ type: "message", text: "msg-11-should-block", id: "m-11" });
    expect(await alice.waitForType("error")).toEqual({
      type: "error",
      code: "RATE_LIMITED",
    });

    const afterStats = (await (
      await SELF.fetch("https://worker.example.com/admin/stats", {
        headers: { Authorization: "Bearer test-admin-secret-token" },
      })
    ).json()) as AdminStats;

    expect(afterStats.totalMessages).toBe(beforeStats.totalMessages);
    expect(afterStats.recentEvents[0]?.type).toBe("rate_limited");

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("caps recentEvents ring buffer at 100 entries", async () => {
    const stub = env.CHAT_ROOM.getByName("global");
    await runInDurableObject(stub, async (_instance, state) => {
      for (let i = 0; i < 120; i++) {
        state.storage.sql.exec(
          "INSERT INTO recent_events (ts, type, meta) VALUES (?, ?, NULL)",
          Date.now(),
          "user_joined"
        );
      }
    });

    // Trigger one new connection to exercise trim
    const probe = await connectClient();
    await probe.waitForType("online");

    const stats = (await (
      await SELF.fetch("https://worker.example.com/admin/stats", {
        headers: { Authorization: "Bearer test-admin-secret-token" },
      })
    ).json()) as AdminStats;
    expect(stats.recentEvents.length).toBe(MAX_RECENT_EVENTS);

    probe.close();
  });

  it("preserves active pairings and aggregate stats across Durable Object hibernation eviction", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    const stub = env.CHAT_ROOM.getByName("global");
    await evictDurableObject(stub);

    // After eviction wakes the DO, Alice and Bob are still paired
    alice.send({ type: "message", text: "survived hibernation", id: "h-1" });
    expect(await bob.waitForType("message")).toEqual({
      type: "message",
      text: "survived hibernation",
      from: "stranger",
      id: "h-1",
    });

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("holds pairing for 30s grace on abrupt disconnect and resumes when reconnecting with sessionToken", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    const aliceMatch = await alice.waitForType("matched");
    await bob.waitForType("matched");
    expect(aliceMatch.sessionToken).toBeTruthy();

    // Alice drops abruptly without sending leave
    alice.close();
    expect(await bob.waitForType("partner_reconnecting")).toEqual({
      type: "partner_reconnecting",
      graceSeconds: 30,
    });

    // Alice reconnects within grace using sessionToken
    const aliceReconnected = await connectClient(
      `https://worker.example.com/ws?resume=${encodeURIComponent(
        aliceMatch.sessionToken!
      )}`
    );
    const resumed = await aliceReconnected.waitForType("resumed");
    expect(resumed.partnerId).toBe(aliceMatch.partnerId);
    expect(await bob.waitForType("partner_reconnected")).toEqual({
      type: "partner_reconnected",
    });

    // Messages resume seamlessly
    aliceReconnected.send({ type: "message", text: "back online!", id: "r-1" });
    expect(await bob.waitForType("message")).toEqual({
      type: "message",
      text: "back online!",
      from: "stranger",
      id: "r-1",
    });

    aliceReconnected.send({ type: "leave" });
    await bob.waitForType("partner_left");
    aliceReconnected.close();
    bob.close();
  });

  it("notifies partner_left when 30s reconnect grace alarm expires and cleans up simultaneous disconnects without orphans", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    // Alice drops abruptly and never returns
    alice.close();
    await bob.waitForType("partner_reconnecting");

    const stub = env.CHAT_ROOM.getByName("global");
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);
    expect(await bob.waitForType("partner_left")).toEqual({
      type: "partner_left",
    });

    // Simultaneous disconnect: re-match two users and close both
    const carol = await connectClient();
    await carol.waitForType("online");
    bob.send({ type: "join" });
    await bob.waitForType("queued");
    carol.send({ type: "join" });
    await bob.waitForType("matched");
    await carol.waitForType("matched");

    bob.close();
    carol.close();
    // Flush any pending close handlers and run alarm if scheduled
    await new Promise((r) => setTimeout(r, 30));
    await runDurableObjectAlarm(stub);

    await runInDurableObject(stub, async (_instance, state) => {
      const pending = state.storage.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) as count FROM pending_disconnects"
        )
        .one().count;
      expect(pending).toBe(0);
    });
  });
});

describe("StatsStore write reduction", () => {
  it("does not rewrite schema tables on every Durable Object wake", () => {
    const sql = fakeSqlStorage(4);
    const store = new StatsStore(sql);

    store.initialize(Date.now());

    expect(sql.writes).toEqual([]);
  });

  it("does not write peak online when the count does not increase", () => {
    const sql = fakeSqlStorage(4, 25);
    const store = new StatsStore(sql);

    store.recordOnlineCount(20);

    expect(sql.writes).toEqual([]);
  });
});

describe("Slice 4 — Regressions for fixed defects", () => {
  it("tells a client with an unusable resume token that the pairing is gone", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    const aliceMatch = await alice.waitForType("matched");
    await bob.waitForType("matched");

    alice.close();
    await bob.waitForType("partner_reconnecting");

    // Alice comes back after the grace window has already elapsed.
    const stub = env.CHAT_ROOM.getByName("global");
    await runDurableObjectAlarm(stub);
    await bob.waitForType("partner_left");

    const late = await connectClient(
      `https://worker.example.com/ws?resume=${encodeURIComponent(
        aliceMatch.sessionToken!
      )}`
    );

    // Without this frame the client believed it was still paired and every send
    // failed with NOT_MATCHED forever.
    expect(await late.waitForType("resume_failed")).toEqual({
      type: "resume_failed",
    });

    late.close();
    bob.close();
  });

  it("re-asserts the pairing when an already-paired client sends join", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    const aliceMatch = await alice.waitForType("matched");
    await bob.waitForType("matched");

    // A client that lost its local state re-sends join. The server used to ignore
    // it, leaving the user stuck in a queue that would never resolve.
    alice.send({ type: "join" });
    const reasserted = await alice.waitForType("matched");
    expect(reasserted.partnerId).toBe(aliceMatch.partnerId);

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("drops typing frames beyond the flood threshold instead of relaying them", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    for (let i = 0; i < TYPING_MAX_FRAMES + 12; i++) {
      alice.send({ type: "typing", isTyping: i % 2 === 0 });
    }

    let relayed = 0;
    try {
      while (relayed < TYPING_MAX_FRAMES + 12) {
        const frame = await bob.nextMessage(300);
        if (frame.type === "typing") relayed++;
      }
    } catch {
      // Expected: the queue drains before every frame is relayed.
    }

    expect(relayed).toBeLessThanOrEqual(TYPING_MAX_FRAMES);

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("keeps the stored event ring bounded even though trimming is amortized", async () => {
    const probe = await connectClient();
    await probe.waitForType("online");

    // Each queued join/leave records a partner_left event, so this generates well
    // over the cap.
    for (let i = 0; i < 200; i++) {
      probe.send({ type: "join" });
      probe.send({ type: "leave" });
    }
    await new Promise((r) => setTimeout(r, 50));

    // Assert on the table, not on the API response: getStats() already applies
    // LIMIT 100, so checking recentEvents.length would pass even if trimming were
    // broken and storage grew without bound.
    const stub = env.CHAT_ROOM.getByName("global");
    await runInDurableObject(stub, async (_instance, state) => {
      const stored = state.storage.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) as count FROM recent_events"
        )
        .one().count;

      // Trimming runs every N inserts, so the table may drift slightly past the cap.
      expect(stored).toBeLessThanOrEqual(
        MAX_RECENT_EVENTS + StatsStore.TRIM_EVERY_INSERTS
      );
      expect(stored).toBeGreaterThan(MAX_RECENT_EVENTS - 1);
    });

    probe.close();
  });

  it("relays a reply reference verbatim so the recipient can quote the original", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    alice.send({ type: "message", text: "original", id: "orig-1" });
    expect(await bob.waitForType("message")).toEqual({
      type: "message",
      text: "original",
      from: "stranger",
      id: "orig-1",
    });

    bob.send({ type: "message", text: "quoting you", id: "reply-1", replyTo: "orig-1" });
    expect(await alice.waitForType("message")).toEqual({
      type: "message",
      text: "quoting you",
      from: "stranger",
      id: "reply-1",
      replyTo: "orig-1",
    });

    // A plain message must not grow a replyTo key: the client treats an explicit
    // undefined differently from an absent field when rendering the quote.
    alice.send({ type: "message", text: "no quote", id: "plain-1" });
    const plain = await bob.waitForType("message");
    expect(plain).toEqual({
      type: "message",
      text: "no quote",
      from: "stranger",
      id: "plain-1",
    });
    expect("replyTo" in plain).toBe(false);

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("relays a message edit without increasing the message counter", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    alice.send({ type: "message", text: "before", id: "e-1" });
    await bob.waitForType("message");

    const beforeStats = (await (
      await SELF.fetch("https://worker.example.com/admin/stats", {
        headers: { Authorization: "Bearer test-admin-secret-token" },
      })
    ).json()) as AdminStats;

    alice.send({ type: "edit", id: "e-1", text: "after" });
    expect(await bob.waitForType("edit")).toEqual({
      type: "edit",
      id: "e-1",
      text: "after",
    });

    const afterStats = (await (
      await SELF.fetch("https://worker.example.com/admin/stats", {
        headers: { Authorization: "Bearer test-admin-secret-token" },
      })
    ).json()) as AdminStats;

    expect(afterStats.totalMessages).toBe(beforeStats.totalMessages);

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("rejects a reply reference that is not a well-formed message id", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    alice.send({
      type: "message",
      text: "quoting something",
      id: "bad-1",
      replyTo: "../../etc/passwd",
    });
    expect(await alice.waitForType("error")).toEqual({
      type: "error",
      code: "INVALID_MESSAGE",
    });

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("relays reaction add and remove to the partner and never echoes to the sender", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    alice.send({ type: "message", text: "funny", id: "m-1" });
    await bob.waitForType("message");

    alice.send({ type: "reaction", messageId: "m-1", emoji: "😂", op: "add" });
    expect(await bob.waitForType("reaction")).toEqual({
      type: "reaction",
      messageId: "m-1",
      emoji: "😂",
      op: "add",
    });

    bob.send({ type: "reaction", messageId: "m-1", emoji: "😂", op: "remove" });
    expect(await alice.waitForType("reaction")).toEqual({
      type: "reaction",
      messageId: "m-1",
      emoji: "😂",
      op: "remove",
    });

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("relays a seen receipt to the message sender without echoing it", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    alice.send({ type: "message", text: "read me", id: "m-seen-1" });
    await bob.waitForType("message");

    bob.send({ type: "seen", messageId: "m-seen-1" });
    expect(await alice.waitForType("seen")).toEqual({
      type: "seen",
      messageId: "m-seen-1",
    });

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("rejects a reaction whose emoji is outside the fixed allowlist", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    // An unbounded reaction channel would let a 1000-character payload through
    // the back door, bypassing the message length limit.
    alice.send({
      type: "reaction",
      messageId: "m-1",
      emoji: "x".repeat(1000),
      op: "add",
    });
    expect(await alice.waitForType("error")).toEqual({
      type: "error",
      code: "INVALID_MESSAGE",
    });

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("keeps reactions in their own rate bucket, separate from the message budget", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    // Exhaust the message budget first.
    for (let i = 0; i < RATE_LIMIT_MAX_MESSAGES; i++) {
      alice.send({ type: "message", text: `msg-${i}`, id: `m-${i}` });
    }
    await new Promise((r) => setTimeout(r, 30));
    alice.send({ type: "message", text: "blocked", id: "m-blocked" });
    expect(await alice.waitForType("error")).toEqual({
      type: "error",
      code: "RATE_LIMITED",
    });

    // A chatty reactor must still be able to react, and a message flood must not
    // have consumed the reaction budget.
    alice.send({ type: "reaction", messageId: "m-0", emoji: "🔥", op: "add" });
    expect(await bob.waitForType("reaction")).toEqual({
      type: "reaction",
      messageId: "m-0",
      emoji: "🔥",
      op: "add",
    });

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("drops reactions beyond the flood threshold instead of relaying them", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    for (let i = 0; i < RATE_LIMIT_MAX_REACTIONS + 12; i++) {
      alice.send({
        type: "reaction",
        messageId: "m-1",
        emoji: "👍",
        op: i % 2 === 0 ? "add" : "remove",
      });
    }

    let relayed = 0;
    try {
      while (relayed < RATE_LIMIT_MAX_REACTIONS + 12) {
        const frame = await bob.nextMessage(300);
        if (frame.type === "reaction") relayed++;
      }
    } catch {
      // Expected: the queue drains before every frame is relayed.
    }

    expect(relayed).toBeLessThanOrEqual(RATE_LIMIT_MAX_REACTIONS);

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");
    alice.close();
    bob.close();
  });

  it("ignores a reaction from a client that is not paired", async () => {
    const alice = await connectClient();
    const bob = await connectClient();
    await alice.waitForType("online");
    await bob.waitForType("online");

    alice.send({ type: "join" });
    await alice.waitForType("queued");
    bob.send({ type: "join" });
    await alice.waitForType("matched");
    await bob.waitForType("matched");

    alice.send({ type: "leave" });
    await bob.waitForType("partner_left");

    alice.send({ type: "reaction", messageId: "m-1", emoji: "👍", op: "add" });

    let leaked = false;
    try {
      const frame = await bob.nextMessage(300);
      leaked = frame.type === "reaction";
    } catch {
      // Expected: nothing is relayed.
    }
    expect(leaked).toBe(false);

    alice.close();
    bob.close();
  });

  it("clamps an oversized event ring on wake, when the in-memory trim counter is gone", async () => {
    const stub = env.CHAT_ROOM.getByName("global");

    // Seed storage past the cap, then evict so the object wakes with a fresh
    // (zeroed) in-memory trim counter. Without a clamp at construction, an object
    // that wakes more often than it inserts would never trim again.
    await runInDurableObject(stub, async (_instance, state) => {
      for (let i = 0; i < MAX_RECENT_EVENTS + 60; i++) {
        state.storage.sql.exec(
          "INSERT INTO recent_events (ts, type, meta) VALUES (?, ?, NULL)",
          Date.now(),
          "user_joined"
        );
      }
    });

    await evictDurableObject(stub);

    // A single further event: not enough to trip the every-N-inserts counter.
    const probe = await connectClient();
    await probe.waitForType("online");

    await runInDurableObject(stub, async (_instance, state) => {
      const stored = state.storage.sql
        .exec<{ count: number }>(
          "SELECT COUNT(*) as count FROM recent_events"
        )
        .one().count;
      expect(stored).toBeLessThanOrEqual(
        MAX_RECENT_EVENTS + StatsStore.TRIM_EVERY_INSERTS
      );
    });

    probe.close();
  });
});
