import { describe, expect, it, vi } from "vitest";
import {
  ChatSessionClient,
  computeReconnectDelayMs,
  validateWebSocketUrl,
  type WebSocketLike,
} from "../src/lib/chat-session";

class FakeWebSocket implements WebSocketLike {
  static instances: FakeWebSocket[] = [];
  public readyState = 0; // CONNECTING
  public sent: string[] = [];
  public closed = false;
  public onopen: (() => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public onmessage: ((event: { data: unknown }) => void) | null = null;

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  emitMessage(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  emitClose(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("computeReconnectDelayMs", () => {
  it("uses exponential backoff 1s, 2s, 4s, 8s, 16s capped at 30s", () => {
    expect(computeReconnectDelayMs(0)).toBe(1000);
    expect(computeReconnectDelayMs(1)).toBe(2000);
    expect(computeReconnectDelayMs(2)).toBe(4000);
    expect(computeReconnectDelayMs(3)).toBe(8000);
    expect(computeReconnectDelayMs(4)).toBe(16000);
    expect(computeReconnectDelayMs(5)).toBe(30000);
    expect(computeReconnectDelayMs(10)).toBe(30000);
  });
});

describe("validateWebSocketUrl", () => {
  it("allows wss everywhere and ws only on localhost/127.0.0.1", () => {
    expect(validateWebSocketUrl("wss://chat.example.workers.dev/ws")).toBe(true);
    expect(validateWebSocketUrl("ws://localhost:8787/ws")).toBe(true);
    expect(validateWebSocketUrl("ws://127.0.0.1:8787/ws")).toBe(true);
    expect(validateWebSocketUrl("ws://chat.example.workers.dev/ws")).toBe(false);
  });
});

describe("ChatSessionClient", () => {
  it("manages full student chat lifecycle: live online count, queue, match, typing, send/receive, and partner_left", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({ type: "online", count: 17 });
    expect(client.getSnapshot().connection).toBe("connected");
    expect(client.getSnapshot().onlineCount).toBe(17);

    client.startChat();
    expect(ws.sent.at(-1)).toBe(JSON.stringify({ type: "join" }));
    ws.emitMessage({ type: "queued" });
    expect(client.getSnapshot().phase).toBe("queued");

    ws.emitMessage({
      type: "matched",
      partnerId: "partner-1",
      sessionToken: "tok-1",
    });
    expect(client.getSnapshot().phase).toBe("chatting");
    expect(client.getSnapshot().messages[0]).toMatchObject({
      from: "system",
      systemNotice: "chat_started",
    });

    ws.emitMessage({ type: "typing", isTyping: true });
    expect(client.getSnapshot().partnerTyping).toBe(true);

    const xssPayload = `<script>alert("xss")</script><img src=x onerror=alert(1)>`;
    ws.emitMessage({
      type: "message",
      text: xssPayload,
      from: "stranger",
      id: "s-1",
    });
    expect(client.getSnapshot().partnerTyping).toBe(false);
    expect(client.getSnapshot().messages.at(-1)?.text).toBe(xssPayload);

    client.sendMessage("Hey there!");
    const sentFrame = JSON.parse(ws.sent.at(-1)!);
    expect(sentFrame).toMatchObject({ type: "message", text: "Hey there!" });
    expect(client.getSnapshot().messages.at(-1)).toMatchObject({
      from: "me",
      text: "Hey there!",
      // The id on the wire has to be the id in the transcript: the partner's
      // reaction and reply frames address this message by it.
      id: sentFrame.id,
    });

    ws.emitMessage({ type: "partner_left" });
    expect(client.getSnapshot().phase).toBe("partner_left");
    expect(client.getSnapshot().messages.at(-1)).toMatchObject({
      from: "system",
      systemNotice: "partner_left",
    });

    client.disconnect();
  });

  it("reconnects with exponential backoff and passes resume token during active chat", () => {
    vi.useFakeTimers();
    try {
      FakeWebSocket.instances = [];
      const client = new ChatSessionClient({
        url: "wss://chat.example.workers.dev/ws",
        createSocket: (url) => new FakeWebSocket(url),
      });

      client.connect();
      const ws1 = FakeWebSocket.instances[0]!;
      ws1.emitOpen();
      ws1.emitMessage({
        type: "matched",
        partnerId: "p-1",
        sessionToken: "resume-abc",
      });
      client.sendMessage("before drop");

      // Network drop
      ws1.emitClose();
      expect(client.getSnapshot().connection).toBe("reconnecting");

      // First retry after 1s includes ?resume=resume-abc
      vi.advanceTimersByTime(1000);
      expect(FakeWebSocket.instances.length).toBe(2);
      const ws2 = FakeWebSocket.instances[1]!;
      expect(ws2.url).toBe(
        "wss://chat.example.workers.dev/ws?resume=resume-abc"
      );

      // Fail second attempt -> next retry at 2s
      ws2.emitClose();
      vi.advanceTimersByTime(1999);
      expect(FakeWebSocket.instances.length).toBe(2);
      vi.advanceTimersByTime(1);
      expect(FakeWebSocket.instances.length).toBe(3);

      const ws3 = FakeWebSocket.instances[2]!;
      ws3.emitOpen();
      ws3.emitMessage({
        type: "resumed",
        partnerId: "p-1",
        sessionToken: "resume-xyz",
      });

      expect(client.getSnapshot().connection).toBe("connected");
      expect(client.getSnapshot().phase).toBe("chatting");
      expect(client.getSnapshot().reconnectAttempt).toBe(0);
      expect(
        client.getSnapshot().messages.some((m) => m.text === "before drop")
      ).toBe(true);

      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves an existing pairing before re-queueing, so startChat cannot strand the user", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });
    expect(client.getSnapshot().phase).toBe("chatting");

    client.startChat();

    // The server ignores join while paired, so without an explicit leave first the
    // UI would sit in "Looking for a stranger…" with nothing ever matching.
    expect(ws.sent).toContain(JSON.stringify({ type: "leave" }));
    expect(ws.sent.at(-1)).toBe(JSON.stringify({ type: "join" }));
    expect(client.getSnapshot().phase).toBe("queued");

    client.disconnect();
  });

  it("re-queues instead of hanging when the server reports the pairing is gone", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });

    ws.emitMessage({ type: "resume_failed" });

    expect(client.getSnapshot().phase).toBe("queued");
    expect(client.getSnapshot().messages).toEqual([]);
    expect(ws.sent.at(-1)).toBe(JSON.stringify({ type: "join" }));

    client.disconnect();
  });

  it("never opens a second socket when connect() is called again", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    expect(FakeWebSocket.instances.length).toBe(1);

    // React strict mode double-invokes effects, and the visibility handler can fire
    // at any time. A second socket here would receive frames while orphaned.
    client.connect();
    client.connect();
    expect(FakeWebSocket.instances.length).toBe(1);

    client.disconnect();
  });

  it("forces a reconnect when a ping goes unanswered", () => {
    vi.useFakeTimers();
    try {
      FakeWebSocket.instances = [];
      const client = new ChatSessionClient({
        url: "wss://chat.example.workers.dev/ws",
        createSocket: (url) => new FakeWebSocket(url),
      });

      client.connect();
      const ws1 = FakeWebSocket.instances[0]!;
      ws1.emitOpen();
      expect(client.getSnapshot().connection).toBe("connected");

      // A silent network handoff: the socket stays OPEN and no close fires.
      vi.advanceTimersByTime(25_000);
      expect(ws1.sent).toContain("ping");
      expect(ws1.closed).toBe(false);

      vi.advanceTimersByTime(10_000);
      expect(ws1.closed).toBe(true);
      expect(client.getSnapshot().connection).toBe("reconnecting");

      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks a live socket immediately when the app becomes visible", () => {
    vi.useFakeTimers();
    try {
      FakeWebSocket.instances = [];
      const client = new ChatSessionClient({
        url: "wss://chat.example.workers.dev/ws",
        createSocket: (url) => new FakeWebSocket(url),
      });

      client.connect();
      const ws = FakeWebSocket.instances[0]!;
      ws.emitOpen();

      client.checkConnection();
      expect(ws.sent).toContain("ping");

      vi.advanceTimersByTime(10_000);
      expect(ws.closed).toBe(true);
      expect(client.getSnapshot().connection).toBe("reconnecting");

      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips reconnect backoff when a hidden tab becomes visible", () => {
    vi.useFakeTimers();
    try {
      FakeWebSocket.instances = [];
      const client = new ChatSessionClient({
        url: "wss://chat.example.workers.dev/ws",
        createSocket: (url) => new FakeWebSocket(url),
      });

      client.connect();
      const ws = FakeWebSocket.instances[0]!;
      ws.emitOpen();
      ws.emitMessage({
        type: "matched",
        partnerId: "p-1",
        sessionToken: "background-token",
      });
      ws.emitClose();
      expect(client.getSnapshot().connection).toBe("reconnecting");
      expect(client.getSnapshot().phase).toBe("chatting");

      client.checkConnection();

      expect(FakeWebSocket.instances).toHaveLength(2);
      expect(client.getSnapshot().connection).toBe("reconnecting");
      expect(FakeWebSocket.instances[1]!.url).toBe(
        "wss://chat.example.workers.dev/ws?resume=background-token"
      );
      vi.advanceTimersByTime(30_000);
      expect(FakeWebSocket.instances).toHaveLength(2);

      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the transcript bounded over a long conversation", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });

    for (let i = 0; i < 800; i++) {
      client.sendMessage(`message-${i}`);
    }

    const messages = client.getSnapshot().messages;
    expect(messages.length).toBeLessThanOrEqual(500);
    expect(messages.at(-1)?.text).toBe("message-799");

    client.disconnect();
  });

  it("numbers its own message ids apart from the partner's, so a reaction cannot land on the wrong bubble", () => {
    FakeWebSocket.instances = [];
    const url = "wss://chat.example.workers.dev/ws";
    const me = new ChatSessionClient({
      url,
      createSocket: (u) => new FakeWebSocket(u),
    });
    const partner = new ChatSessionClient({
      url,
      createSocket: (u) => new FakeWebSocket(u),
    });

    for (const client of [me, partner]) {
      client.connect();
      const ws = FakeWebSocket.instances.at(-1)!;
      ws.emitOpen();
      ws.emitMessage({
        type: "matched",
        partnerId: "p-1",
        sessionToken: "tok-1",
      });
    }
    const myWs = FakeWebSocket.instances[0]!;
    const theirWs = FakeWebSocket.instances[1]!;

    // Both sides send their first message, so both counters are at 1. With a bare
    // counter the two ids would be equal and a reaction addressed to their message
    // would land on ours.
    partner.sendMessage("theirs");
    myWs.emitMessage({
      type: "message",
      text: "theirs",
      from: "stranger",
      id: JSON.parse(theirWs.sent.at(-1)!).id,
    });
    me.sendMessage("mine");

    const theirs = me.getSnapshot().messages.find((m) => m.text === "theirs")!;
    const mine = me.getSnapshot().messages.find((m) => m.text === "mine")!;
    expect(mine.id).not.toBe(theirs.id);

    // The partner reacts to their own message. The frame arrives on our socket
    // carrying their id, which must resolve to their bubble here and not to ours.
    myWs.emitMessage({
      type: "reaction",
      messageId: theirs.id,
      emoji: "👍",
      op: "add",
    });
    expect(
      me.getSnapshot().messages.find((m) => m.text === "theirs")!.reactions
    ).toEqual([{ emoji: "👍", from: "stranger" }]);
    expect(
      me.getSnapshot().messages.find((m) => m.text === "mine")!.reactions
    ).toEqual([]);

    me.disconnect();
    partner.disconnect();
  });

  it("sends a reply with the referenced id and keeps the quote on the local message", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });

    ws.emitMessage({
      type: "message",
      text: "what is your major?",
      from: "stranger",
      id: "s-7",
    });

    expect(client.sendMessage("CSE", "s-7")).toBe(true);
    expect(JSON.parse(ws.sent.at(-1)!)).toEqual({
      type: "message",
      text: "CSE",
      id: expect.any(String),
      replyTo: "s-7",
    });
    expect(client.getSnapshot().messages.at(-1)?.replyTo).toBe("s-7");

    // A message with no reply must not carry a replyTo key at all, so the
    // recipient can tell "no quote" from "quote of nothing".
    client.sendMessage("and yours?");
    expect(JSON.parse(ws.sent.at(-1)!).replyTo).toBeUndefined();

    client.disconnect();
  });

  it("sends one seen receipt for a received message and marks its own message seen", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });
    ws.emitMessage({
      type: "message",
      text: "incoming",
      from: "stranger",
      id: "s-1",
    });
    client.markMessageSeen("s-1");
    client.markMessageSeen("s-1");

    expect(ws.sent.filter((frame) => JSON.parse(frame).type === "seen")).toEqual(
      [JSON.stringify({ type: "seen", messageId: "s-1" })]
    );

    client.sendMessage("outgoing");
    const outgoingId = client.getSnapshot().messages.at(-1)!.id;
    ws.emitMessage({ type: "seen", messageId: outgoingId });
    expect(client.getSnapshot().messages.at(-1)).toMatchObject({
      id: outgoingId,
      seen: true,
    });

    client.disconnect();
  });

  it("flushes a queued seen receipt after reconnecting", () => {
    vi.useFakeTimers();
    try {
      FakeWebSocket.instances = [];
      const client = new ChatSessionClient({
        url: "wss://chat.example.workers.dev/ws",
        createSocket: (url) => new FakeWebSocket(url),
      });

      client.connect();
      const firstSocket = FakeWebSocket.instances[0]!;
      firstSocket.emitOpen();
      firstSocket.emitMessage({
        type: "matched",
        partnerId: "p-1",
        sessionToken: "tok-1",
      });
      firstSocket.emitMessage({
        type: "message",
        text: "seen while reconnecting",
        from: "stranger",
        id: "s-pending",
      });
      firstSocket.emitClose();

      client.markMessageSeen("s-pending");
      expect(firstSocket.sent.some((frame) => JSON.parse(frame).type === "seen")).toBe(
        false
      );

      vi.advanceTimersByTime(1_000);
      const resumedSocket = FakeWebSocket.instances[1]!;
      resumedSocket.emitOpen();
      expect(resumedSocket.sent).toContain(
        JSON.stringify({ type: "seen", messageId: "s-pending" })
      );

      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("edits one of our messages locally and relays the edit", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });

    client.sendMessage("before edit");
    const messageId = client.getSnapshot().messages.at(-1)!.id;

    expect(client.editMessage(messageId, "after edit")).toBe(true);
    expect(JSON.parse(ws.sent.at(-1)!)).toEqual({
      type: "edit",
      id: messageId,
      text: "after edit",
    });
    expect(client.getSnapshot().messages.at(-1)).toMatchObject({
      id: messageId,
      text: "after edit",
      edited: true,
    });

    client.disconnect();
  });

  it("applies a partner edit to the matching message", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });
    ws.emitMessage({
      type: "message",
      text: "before",
      from: "stranger",
      id: "s-1",
    });

    ws.emitMessage({
      type: "edit",
      id: "s-1",
      text: "after",
    });

    expect(client.getSnapshot().messages.at(-1)).toMatchObject({
      id: "s-1",
      text: "after",
      edited: true,
    });

    client.disconnect();
  });

  it("keeps a reply reference whose target has already scrolled out of the transcript", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });

    // The server never stores ids, so a reference to a message we no longer hold is
    // not an error — the quote just has nothing to render.
    ws.emitMessage({
      type: "message",
      text: "quoting a ghost",
      from: "stranger",
      id: "s-99",
      replyTo: "gone-1",
    });
    expect(client.getSnapshot().messages.at(-1)?.replyTo).toBe("gone-1");

    client.disconnect();
  });

  it("applies our own reaction locally and toggles it off without touching the partner's copy", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });

    ws.emitMessage({ type: "message", text: "lol", from: "stranger", id: "s-1" });

    // The server never echoes a reaction back to the sender, so our half is applied
    // here and the partner's arrives as a frame.
    client.toggleReaction("s-1", "😂");
    expect(JSON.parse(ws.sent.at(-1)!)).toEqual({
      type: "reaction",
      messageId: "s-1",
      emoji: "😂",
      op: "add",
    });
    expect(client.getSnapshot().messages.at(-1)?.reactions).toEqual([
      { emoji: "😂", from: "me" },
    ]);

    ws.emitMessage({
      type: "reaction",
      messageId: "s-1",
      emoji: "😂",
      op: "add",
    });
    expect(client.getSnapshot().messages.at(-1)?.reactions).toEqual([
      { emoji: "😂", from: "me" },
      { emoji: "😂", from: "stranger" },
    ]);

    // Toggling ours off must leave theirs in place. A flat set would remove both.
    client.toggleReaction("s-1", "😂");
    expect(JSON.parse(ws.sent.at(-1)!).op).toBe("remove");
    expect(client.getSnapshot().messages.at(-1)?.reactions).toEqual([
      { emoji: "😂", from: "stranger" },
    ]);

    // An emoji only the partner has used is still ours to add: the toggle asks
    // "have I reacted with this", not "does this reaction exist".
    ws.emitMessage({
      type: "reaction",
      messageId: "s-1",
      emoji: "🔥",
      op: "add",
    });
    client.toggleReaction("s-1", "🔥");
    expect(JSON.parse(ws.sent.at(-1)!)).toMatchObject({
      emoji: "🔥",
      op: "add",
    });
    expect(client.getSnapshot().messages.at(-1)?.reactions).toEqual([
      { emoji: "😂", from: "stranger" },
      { emoji: "🔥", from: "stranger" },
      { emoji: "🔥", from: "me" },
    ]);

    client.disconnect();
  });

  it("ignores a reaction for a message it no longer holds, and one sent while not chatting", () => {
    FakeWebSocket.instances = [];
    const client = new ChatSessionClient({
      url: "wss://chat.example.workers.dev/ws",
      createSocket: (url) => new FakeWebSocket(url),
    });

    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "tok-1",
    });

    const before = client.getSnapshot().messages;
    ws.emitMessage({
      type: "reaction",
      messageId: "already-scrolled-out",
      emoji: "🔥",
      op: "add",
    });
    expect(client.getSnapshot().messages).toBe(before);

    ws.emitMessage({ type: "partner_left" });
    client.toggleReaction("s-1", "👍");
    expect(ws.sent.some((frame) => frame.includes('"reaction"'))).toBe(false);

    client.disconnect();
  });
});
