import { DurableObject } from "cloudflare:workers";
import {
  parseClientMessage,
  RATE_LIMIT_MAX_MESSAGES,
  RATE_LIMIT_MAX_REACTIONS,
  RATE_LIMIT_MAX_SEEN,
  RATE_LIMIT_WINDOW_MS,
  RECONNECT_GRACE_MS,
  TYPING_MAX_FRAMES,
  TYPING_WINDOW_MS,
  type AdminStats,
  type ClientMessage,
  type ReactionEmoji,
  type ServerMessage,
} from "@strangers/protocol";
import { StatsStore } from "./stats-store";

export interface SocketAttachment {
  userId: string;
  sessionToken: string;
  state: "idle" | "queued" | "paired";
  queuedAt: number | null;
  partnerId: string | null;
  rateTimestamps: number[];
  typingTimestamps: number[];
  reactionTimestamps: number[];
  seenTimestamps: number[];
  closed?: boolean;
  /**
   * Set while the partner's socket is known to be gone and the pairing is being
   * held for it. A resume only has to tell the partner it reconnected when the
   * partner was actually told the socket dropped.
   */
  partnerLost?: boolean;
}

interface SocketEntry {
  ws: WebSocket;
  attachment: SocketAttachment;
}

export class ChatRoom extends DurableObject<Env> {
  private readonly stats: StatsStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.stats = new StatsStore(ctx.storage.sql);
    ctx.blockConcurrencyWhile(async () => {
      this.stats.initialize(Date.now());
    });
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong")
    );
  }

  async getAdminStats(): Promise<AdminStats> {
    return this.stats.getStats(this.loadSockets().length, Date.now());
  }

  private getAttachment(ws: WebSocket): SocketAttachment | null {
    return (ws.deserializeAttachment() as SocketAttachment | null) ?? null;
  }

  private setAttachment(ws: WebSocket, attachment: SocketAttachment): void {
    ws.serializeAttachment(attachment);
  }

  private send(ws: WebSocket, payload: ServerMessage): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Socket already closing/closed
    }
  }

  /**
   * Reads every live socket's attachment exactly once. Deserializing attachments is
   * the dominant cost of a handler, and the previous code re-scanned the full socket
   * list per lookup, so a single relayed message paid for several full passes.
   * Handlers take one snapshot and reuse it for every lookup they need.
   */
  private loadSockets(): SocketEntry[] {
    const entries: SocketEntry[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const attachment = this.getAttachment(ws);
      if (!attachment || attachment.closed) continue;
      entries.push({ ws, attachment });
    }
    return entries;
  }

  private indexByUserId(
    entries: SocketEntry[],
    exclude?: WebSocket
  ): Map<string, SocketEntry> {
    const index = new Map<string, SocketEntry>();
    for (const entry of entries) {
      if (entry.ws === exclude) continue;
      if (!index.has(entry.attachment.userId)) {
        index.set(entry.attachment.userId, entry);
      }
    }
    return index;
  }

  private broadcastOnline(exclude?: WebSocket): number {
    const sockets = this.loadSockets().filter((entry) => entry.ws !== exclude);
    const count = sockets.length;
    this.stats.recordOnlineCount(count);
    const frame: ServerMessage = { type: "online", count };
    for (const entry of sockets) {
      this.send(entry.ws, frame);
    }
    return count;
  }

  private findOldestQueuedPartner(
    entries: SocketEntry[],
    selfUserId: string
  ): SocketEntry | null {
    let oldest: SocketEntry | null = null;
    for (const entry of entries) {
      const { attachment } = entry;
      if (attachment.state !== "queued" || attachment.userId === selfUserId) {
        continue;
      }
      if (
        !oldest ||
        (attachment.queuedAt ?? Number.MAX_SAFE_INTEGER) <
          (oldest.attachment.queuedAt ?? Number.MAX_SAFE_INTEGER)
      ) {
        oldest = entry;
      }
    }
    return oldest;
  }

  /**
   * Finds a socket that still carries this resume token. Unlike loadSockets this
   * also looks at sockets the runtime has not finished closing, because the whole
   * point is to catch the pairing before its close handler releases it.
   */
  private findBySessionToken(token: string): SocketEntry | null {
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = this.getAttachment(ws);
      if (!attachment || attachment.closed) continue;
      if (attachment.sessionToken === token) return { ws, attachment };
    }
    return null;
  }

  /**
   * Resolves a resume token to the pairing it belongs to.
   *
   * The pending-disconnect row only exists when the server happened to see the old
   * socket close. It very often does not: a mobile network handoff, a laptop lid or
   * a fast reload leaves the old socket open from the server's point of view, the
   * client reconnects, and there is no row to consume. The session token is the
   * credential either way, so the socket still holding it is an equally valid
   * claim — taking the pairing over from it is what stops a reconnect from
   * destroying a live chat.
   */
  private claimPairing(
    resumeToken: string,
    now: number
  ): { userId: string; partnerId: string } | null {
    const pending = this.stats.consumePendingDisconnect(resumeToken, now);
    const stale = this.findBySessionToken(resumeToken);

    const userId = pending?.userId ?? stale?.attachment.userId ?? null;
    const partnerId = pending?.partnerId ?? stale?.attachment.partnerId ?? null;
    if (!userId || !partnerId) return null;

    if (stale) {
      // Detach the socket that still holds the pairing before closing it. Marking
      // it closed first makes its own close event a no-op, so it cannot release
      // the pairing the new socket has just taken over.
      this.setAttachment(stale.ws, {
        ...stale.attachment,
        state: "idle",
        partnerId: null,
        queuedAt: null,
        closed: true,
      });
      try {
        stale.ws.close(4000, "replaced by resume");
      } catch {
        // Already closing
      }
    }

    return { userId, partnerId };
  }

  private async syncAlarm(): Promise<void> {
    const nextExpiry = this.stats.getNextPendingExpiry();
    if (nextExpiry !== null) {
      await this.ctx.storage.setAlarm(nextExpiry);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const url = new URL(request.url);
    const resumeToken = url.searchParams.get("resume");
    const now = Date.now();

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);

    if (resumeToken) {
      const claim = this.claimPairing(resumeToken, now);
      // `server` has no attachment yet, so loadSockets() already excludes it.
      // The stale socket was detached by the claim, so it cannot be indexed here.
      const partner = claim
        ? this.indexByUserId(this.loadSockets()).get(claim.partnerId)
        : undefined;

      if (
        claim &&
        partner &&
        partner.attachment.state === "paired" &&
        partner.attachment.partnerId === claim.userId
      ) {
        const freshToken = crypto.randomUUID();
        this.setAttachment(server, {
          userId: claim.userId,
          sessionToken: freshToken,
          state: "paired",
          queuedAt: null,
          partnerId: claim.partnerId,
          partnerLost: false,
          rateTimestamps: [],
          typingTimestamps: [],
          reactionTimestamps: [],
          seenTimestamps: [],
        });
        await this.syncAlarm();
        this.stats.recordEvent("user_joined", now);
        this.broadcastOnline();
        this.send(server, {
          type: "resumed",
          partnerId: claim.partnerId,
          sessionToken: freshToken,
        });
        // The partner is only told it reconnected if it was actually told the
        // socket dropped. A client that never saw a drop is still in "chatting"
        // and a stray partner_reconnected would be noise, not a correction.
        if (partner.attachment.partnerLost) {
          this.send(partner.ws, { type: "partner_reconnected" });
          this.setAttachment(partner.ws, {
            ...partner.attachment,
            partnerLost: false,
          });
        }
        return new Response(null, { status: 101, webSocket: client });
      }

      await this.syncAlarm();

      // The pairing is unrecoverable (grace expired, or the partner already moved on).
      // Say so: without this frame the client stays in "chatting" against a socket the
      // server considers idle, and every send fails with NOT_MATCHED forever.
      const attachment: SocketAttachment = {
        userId: crypto.randomUUID(),
        sessionToken: crypto.randomUUID(),
        state: "idle",
        queuedAt: null,
        partnerId: null,
        rateTimestamps: [],
        typingTimestamps: [],
        reactionTimestamps: [],
        seenTimestamps: [],
      };
      this.setAttachment(server, attachment);
      this.stats.recordEvent("user_joined", now);
      this.broadcastOnline();
      this.send(server, { type: "resume_failed" });
      return new Response(null, { status: 101, webSocket: client });
    }

    const attachment: SocketAttachment = {
      userId: crypto.randomUUID(),
      sessionToken: crypto.randomUUID(),
      state: "idle",
      queuedAt: null,
      partnerId: null,
      rateTimestamps: [],
      typingTimestamps: [],
      reactionTimestamps: [],
      seenTimestamps: [],
    };
    this.setAttachment(server, attachment);
    this.stats.recordEvent("user_joined", now);
    this.broadcastOnline();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(
    ws: WebSocket,
    rawMessage: string | ArrayBuffer
  ): Promise<void> {
    if (typeof rawMessage !== "string") {
      this.send(ws, { type: "error", code: "INVALID_MESSAGE" });
      return;
    }

    const parsed = parseClientMessage(rawMessage);
    if (!parsed.ok) {
      this.send(ws, { type: "error", code: parsed.code });
      return;
    }

    const attachment = this.getAttachment(ws);
    if (!attachment) {
      this.send(ws, { type: "error", code: "INVALID_MESSAGE" });
      return;
    }

    switch (parsed.message.type) {
      case "join":
        this.handleJoin(ws, attachment);
        break;
      case "leave":
        await this.handleLeave(ws, attachment);
        break;
      case "message":
        this.handleMessage(ws, attachment, parsed.message);
        break;
      case "edit":
        this.handleEdit(ws, attachment, parsed.message);
        break;
      case "typing":
        this.handleTyping(ws, attachment, parsed.message.isTyping);
        break;
      case "reaction":
        this.handleReaction(
          ws,
          attachment,
          parsed.message.messageId,
          parsed.message.emoji,
          parsed.message.op
        );
        break;
      case "seen":
        this.handleSeen(ws, attachment, parsed.message.messageId);
        break;
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string
  ): Promise<void> {
    await this.handleDisconnect(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Runtime may already have completed the close handshake
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const expired = this.stats.popDuePendingDisconnects(now);

    if (expired.length > 0) {
      const byUserId = this.indexByUserId(this.loadSockets());
      for (const item of expired) {
        const partner = byUserId.get(item.partnerId);
        if (
          partner &&
          partner.attachment.state === "paired" &&
          partner.attachment.partnerId === item.userId
        ) {
          this.setAttachment(partner.ws, {
            ...partner.attachment,
            sessionToken: crypto.randomUUID(),
            state: "idle",
            queuedAt: null,
            partnerId: null,
            partnerLost: false,
            rateTimestamps: [],
            typingTimestamps: [],
            reactionTimestamps: [],
            seenTimestamps: [],
          });
          this.send(partner.ws, { type: "partner_left" });
          this.stats.recordEvent("partner_left", now);
        }
      }
    }

    await this.syncAlarm();
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const attachment = this.getAttachment(ws);
    if (attachment?.closed) {
      return;
    }
    const now = Date.now();

    if (attachment) {
      this.setAttachment(ws, { ...attachment, closed: true });
      this.stats.recordEvent("user_left", now);

      if (attachment.state === "paired" && attachment.partnerId) {
        // The partner may already be holding this pairing open for us. A resumed
        // client that took over before this close event was processed has to be
        // treated as present, not as gone — otherwise the close of a socket that
        // was already replaced tears down the chat the replacement just resumed.
        const claim = this.indexByUserId(this.loadSockets(), ws).get(
          attachment.partnerId
        );
        const partner =
          claim &&
          claim.attachment.state === "paired" &&
          claim.attachment.partnerId === attachment.userId
            ? claim
            : null;

        if (partner) {
          this.stats.putPendingDisconnect({
            sessionToken: attachment.sessionToken,
            userId: attachment.userId,
            partnerId: attachment.partnerId,
            expiresAt: now + RECONNECT_GRACE_MS,
          });
          await this.syncAlarm();
          this.setAttachment(partner.ws, {
            ...partner.attachment,
            partnerLost: true,
          });
          this.send(partner.ws, {
            type: "partner_reconnecting",
            graceSeconds: Math.round(RECONNECT_GRACE_MS / 1000),
          });
        } else {
          // Partner already disconnected or left -> clean up any orphan grace entry
          this.stats.deletePendingForUser(attachment.userId);
          this.stats.deletePendingForUser(attachment.partnerId);
          await this.syncAlarm();
        }
      }
    }

    this.broadcastOnline(ws);
  }

  private handleJoin(ws: WebSocket, attachment: SocketAttachment): void {
    if (attachment.state === "paired" && attachment.partnerId) {
      // Re-assert the pairing instead of dropping the join silently. A client that
      // lost its local state (tab restore, re-queue after resume_failed) would
      // otherwise wait in the queue forever with no way back into the chat.
      this.send(ws, {
        type: "matched",
        partnerId: attachment.partnerId,
        sessionToken: attachment.sessionToken,
      });
      return;
    }
    if (attachment.state === "queued") {
      this.send(ws, { type: "queued" });
      return;
    }

    const candidate = this.findOldestQueuedPartner(
      this.loadSockets(),
      attachment.userId
    );
    if (candidate) {
      const selfSessionToken = crypto.randomUUID();
      const partnerSessionToken = crypto.randomUUID();

      const updatedSelf: SocketAttachment = {
        ...attachment,
        sessionToken: selfSessionToken,
        state: "paired",
        queuedAt: null,
        partnerId: candidate.attachment.userId,
        rateTimestamps: [],
        typingTimestamps: [],
        reactionTimestamps: [],
        seenTimestamps: [],
      };
      const updatedPartner: SocketAttachment = {
        ...candidate.attachment,
        sessionToken: partnerSessionToken,
        state: "paired",
        queuedAt: null,
        partnerId: attachment.userId,
        rateTimestamps: [],
        typingTimestamps: [],
        reactionTimestamps: [],
        seenTimestamps: [],
      };

      this.setAttachment(ws, updatedSelf);
      this.setAttachment(candidate.ws, updatedPartner);
      this.stats.recordMatch(Date.now());

      this.send(ws, {
        type: "matched",
        partnerId: candidate.attachment.userId,
        sessionToken: selfSessionToken,
      });
      this.send(candidate.ws, {
        type: "matched",
        partnerId: attachment.userId,
        sessionToken: partnerSessionToken,
      });
      return;
    }

    this.setAttachment(ws, {
      ...attachment,
      state: "queued",
      queuedAt: Date.now(),
      partnerId: null,
    });
    this.send(ws, { type: "queued" });
  }

  private async handleLeave(
    ws: WebSocket,
    attachment: SocketAttachment
  ): Promise<void> {
    const now = Date.now();
    if (attachment.state === "paired" && attachment.partnerId) {
      const removedPending = this.stats.deletePendingForUser(attachment.userId);
      if (removedPending > 0) {
        await this.syncAlarm();
      }

      const partner = this.indexByUserId(this.loadSockets(), ws).get(
        attachment.partnerId
      );
      if (partner) {
        this.setAttachment(partner.ws, {
          ...partner.attachment,
          sessionToken: crypto.randomUUID(),
          state: "idle",
          queuedAt: null,
          partnerId: null,
          partnerLost: false,
          rateTimestamps: [],
          typingTimestamps: [],
          reactionTimestamps: [],
          seenTimestamps: [],
        });
        this.send(partner.ws, { type: "partner_left" });
      }
      this.stats.recordEvent("partner_left", now);
    }

    this.setAttachment(ws, {
      ...attachment,
      sessionToken: crypto.randomUUID(),
      state: "idle",
      queuedAt: null,
      partnerId: null,
      rateTimestamps: [],
      typingTimestamps: [],
      reactionTimestamps: [],
      seenTimestamps: [],
    });
  }

  private handleMessage(
    ws: WebSocket,
    attachment: SocketAttachment,
    message: Extract<ClientMessage, { type: "message" }>
  ): void {
    if (attachment.state !== "paired" || !attachment.partnerId) {
      this.send(ws, { type: "error", code: "NOT_MATCHED" });
      return;
    }

    const partner = this.indexByUserId(this.loadSockets(), ws).get(
      attachment.partnerId
    );
    if (!partner) {
      this.send(ws, { type: "error", code: "NOT_MATCHED" });
      return;
    }

    const now = Date.now();
    const recentTimestamps = attachment.rateTimestamps.filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );

    if (recentTimestamps.length >= RATE_LIMIT_MAX_MESSAGES) {
      this.setAttachment(ws, {
        ...attachment,
        rateTimestamps: recentTimestamps,
      });
      this.stats.recordEvent("rate_limited", now);
      this.send(ws, { type: "error", code: "RATE_LIMITED" });
      return;
    }

    recentTimestamps.push(now);
    this.setAttachment(ws, {
      ...attachment,
      rateTimestamps: recentTimestamps,
    });

    // The id and reply reference are relayed verbatim and never stored. The server
    // cannot verify that a replyTo points at a real message — only the two clients
    // hold the transcript — so it passes the reference through and lets the
    // recipient ignore one it does not recognise.
    this.send(partner.ws, {
      type: "message",
      text: message.text,
      from: "stranger",
      id: message.id,
      ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    });
    this.stats.recordMessage(now);
  }

  private handleEdit(
    ws: WebSocket,
    attachment: SocketAttachment,
    edit: Extract<ClientMessage, { type: "edit" }>
  ): void {
    if (attachment.state !== "paired" || !attachment.partnerId) {
      this.send(ws, { type: "error", code: "NOT_MATCHED" });
      return;
    }

    const partner = this.indexByUserId(this.loadSockets(), ws).get(
      attachment.partnerId
    );
    if (!partner) {
      this.send(ws, { type: "error", code: "NOT_MATCHED" });
      return;
    }

    const now = Date.now();
    const recentTimestamps = attachment.rateTimestamps.filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    if (recentTimestamps.length >= RATE_LIMIT_MAX_MESSAGES) {
      this.setAttachment(ws, {
        ...attachment,
        rateTimestamps: recentTimestamps,
      });
      this.stats.recordEvent("rate_limited", now);
      this.send(ws, { type: "error", code: "RATE_LIMITED" });
      return;
    }

    recentTimestamps.push(now);
    this.setAttachment(ws, {
      ...attachment,
      rateTimestamps: recentTimestamps,
    });
    this.send(partner.ws, {
      type: "edit",
      id: edit.id,
      text: edit.text,
    });
  }

  private handleReaction(
    ws: WebSocket,
    attachment: SocketAttachment,
    messageId: string,
    emoji: ReactionEmoji,
    op: "add" | "remove"
  ): void {
    if (attachment.state !== "paired" || !attachment.partnerId) {
      return;
    }

    // Reactions get their own bucket: a chatty reaction user must not be able to
    // burn the message budget, and a message flood must not block reacting.
    // Excess is dropped silently because a reaction is advisory — erroring would
    // only give a flooder feedback.
    const now = Date.now();
    const recentReactions = attachment.reactionTimestamps.filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    if (recentReactions.length >= RATE_LIMIT_MAX_REACTIONS) {
      this.setAttachment(ws, {
        ...attachment,
        reactionTimestamps: recentReactions,
      });
      return;
    }

    const partner = this.indexByUserId(this.loadSockets(), ws).get(
      attachment.partnerId
    );
    if (!partner) return;

    recentReactions.push(now);
    this.setAttachment(ws, {
      ...attachment,
      reactionTimestamps: recentReactions,
    });
    this.send(partner.ws, { type: "reaction", messageId, emoji, op });
  }

  private handleSeen(
    ws: WebSocket,
    attachment: SocketAttachment,
    messageId: string
  ): void {
    if (attachment.state !== "paired" || !attachment.partnerId) return;

    const now = Date.now();
    const recentSeen = (attachment.seenTimestamps ?? []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    if (recentSeen.length >= RATE_LIMIT_MAX_SEEN) {
      this.setAttachment(ws, {
        ...attachment,
        seenTimestamps: recentSeen,
      });
      return;
    }

    const partner = this.indexByUserId(this.loadSockets(), ws).get(
      attachment.partnerId
    );
    if (!partner) return;

    recentSeen.push(now);
    this.setAttachment(ws, {
      ...attachment,
      seenTimestamps: recentSeen,
    });
    this.send(partner.ws, { type: "seen", messageId });
  }

  private handleTyping(
    ws: WebSocket,
    attachment: SocketAttachment,
    isTyping: boolean
  ): void {
    if (attachment.state !== "paired" || !attachment.partnerId) {
      return;
    }

    // Typing frames are cheap to forge and useless to rate-limit by erroring, so
    // drop the excess quietly: the indicator is advisory, and a flood must not be
    // able to turn into a fan-out amplification channel.
    const now = Date.now();
    const recentTyping = attachment.typingTimestamps.filter(
      (ts) => now - ts < TYPING_WINDOW_MS
    );
    if (recentTyping.length >= TYPING_MAX_FRAMES) {
      this.setAttachment(ws, {
        ...attachment,
        typingTimestamps: recentTyping,
      });
      return;
    }

    const partner = this.indexByUserId(this.loadSockets(), ws).get(
      attachment.partnerId
    );
    if (!partner) return;

    recentTyping.push(now);
    this.setAttachment(ws, {
      ...attachment,
      typingTimestamps: recentTyping,
    });
    this.send(partner.ws, { type: "typing", isTyping });
  }
}
