import {
  MAX_MESSAGE_LENGTH,
  parseServerMessage,
  type ErrorCode,
  type ReactionEmoji,
} from "@strangers/protocol";

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export type ConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

export type ChatPhase =
  | "landing"
  | "queued"
  | "chatting"
  | "partner_reconnecting"
  | "partner_left";

export interface MessageReaction {
  emoji: ReactionEmoji;
  from: "me" | "stranger";
}

export interface ChatMessage {
  id: string;
  from: "me" | "stranger" | "system";
  text: string;
  ts: number;
  systemNotice?: "chat_started" | "partner_left";
  /** Id of the message this one quotes. Resolved by the view against the transcript. */
  replyTo?: string;
  edited?: boolean;
  seen?: boolean;
  /**
   * Who put each emoji here. The server relays a reaction without echoing it to the
   * sender, so the two sides each apply their own half locally; keeping the author
   * lets a removal take back only the emoji this client added. A flat set would
   * diverge the moment both people reacted with the same emoji.
   */
  reactions: MessageReaction[];
}

export interface ChatError {
  code: ErrorCode;
  message: string;
}

export interface ChatSnapshot {
  connection: ConnectionStatus;
  phase: ChatPhase;
  onlineCount: number;
  messages: ChatMessage[];
  partnerTyping: boolean;
  graceSeconds: number | null;
  error: ChatError | null;
  reconnectAttempt: number;
}

export interface ChatSessionOptions {
  url: string;
  createSocket?: (url: string) => WebSocketLike;
  now?: () => number;
  /**
   * Where the resume token lives across a reload. Only the opaque token is ever
   * written — never a message, never an identifier — and it is cleared the moment
   * the pairing ends. Injected so tests do not need a browser.
   */
  sessionStore?: SessionStore | null;
}

/** The slice of Storage this client needs, so tests can pass a plain object. */
export interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const SESSION_STORAGE_KEY = "mu_strangers_session";

function defaultSessionStore(): SessionStore | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    // Access to storage itself throws when the browser blocks it.
    return null;
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_BACKOFF_MS = 30_000;
const BASE_BACKOFF_MS = 1_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const PONG_TIMEOUT_MS = 10_000;
const TYPING_IDLE_MS = 2_000;
const MAX_MESSAGES = 500;

/**
 * Both clients number their own messages from 1, so "m-1" exists on each side of a
 * pairing. A reaction or reply only carries an id, so a bare counter would let a
 * partner's reaction for their "m-1" land on our unrelated "m-1". Prefixing every id
 * with a value drawn once per session makes the two id spaces disjoint.
 */
function createIdPrefix(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return random.replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
}

export function computeReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, attempt);
  return Math.min(BASE_BACKOFF_MS * 2 ** safeAttempt, MAX_BACKOFF_MS);
}

export function validateWebSocketUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "wss:") return true;
    return parsed.protocol === "ws:" && LOCAL_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function errorMessageForCode(code: ErrorCode): string {
  switch (code) {
    case "RATE_LIMITED":
      return "Slow down — limit is 10 messages per 10 seconds.";
    case "MESSAGE_TOO_LONG":
      return `Messages must be ${MAX_MESSAGE_LENGTH} characters or fewer.`;
    case "NOT_MATCHED":
      return "You are not currently connected to a stranger.";
    case "INVALID_MESSAGE":
      return "Message could not be sent.";
  }
}

export class ChatSessionClient {
  private readonly baseUrl: string;
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly now: () => number;
  private readonly sessionStore: SessionStore | null;
  private readonly listeners = new Set<(snapshot: ChatSnapshot) => void>();

  private socket: WebSocketLike | null = null;
  private sessionToken: string | null = null;
  private disposed = false;
  private wantQueuedOnReconnect = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private localTypingSent = false;
  private messageCounter = 0;
  private readonly seenMessageIds = new Set<string>();
  private readonly pendingSeenMessageIds = new Set<string>();
  private readonly idPrefix = createIdPrefix();

  private snapshot: ChatSnapshot = {
    connection: "disconnected",
    phase: "landing",
    onlineCount: 0,
    messages: [],
    partnerTyping: false,
    graceSeconds: null,
    error: null,
    reconnectAttempt: 0,
  };

  constructor(options: ChatSessionOptions) {
    this.baseUrl = options.url;
    this.createSocket =
      options.createSocket ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.now = options.now ?? (() => Date.now());
    this.sessionStore =
      options.sessionStore === undefined
        ? defaultSessionStore()
        : options.sessionStore;
    this.sessionToken = this.readStoredToken();
  }

  private readStoredToken(): string | null {
    try {
      return this.sessionStore?.getItem(SESSION_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  }

  private persistToken(token: string | null): void {
    try {
      if (token === null) {
        this.sessionStore?.removeItem(SESSION_STORAGE_KEY);
      } else {
        this.sessionStore?.setItem(SESSION_STORAGE_KEY, token);
      }
    } catch {
      // The pairing still works in this tab; it just will not survive a reload.
    }
  }

  /** Keeps the in-memory and the stored token in step, in one place. */
  private setSessionToken(token: string | null): void {
    this.sessionToken = token;
    this.persistToken(token);
  }

  getSnapshot(): ChatSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: ChatSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  connect(): void {
    if (!validateWebSocketUrl(this.baseUrl)) {
      this.updateSnapshot({
        connection: "disconnected",
        error: {
          code: "INVALID_MESSAGE",
          message: "Secure WebSocket (WSS) URL is required.",
        },
      });
      return;
    }

    // Re-entrant connect() used to stack a second live socket on top of the first:
    // React strict-mode double effects and repeated visibility changes both reach
    // here, and the orphaned socket kept receiving frames while its handlers were
    // already detached. One client owns exactly one socket.
    if (this.socket || this.reconnectTimer) {
      return;
    }

    this.disposed = false;
    this.openSocket();
  }

  checkConnection(): void {
    if (
      this.snapshot.connection === "reconnecting" ||
      this.snapshot.connection === "disconnected"
    ) {
      this.clearReconnectTimer();
      this.connect();
      return;
    }

    if (this.snapshot.connection === "connected") {
      this.probeHeartbeat();
    }
  }

  disconnect(): void {
    this.disposed = true;
    this.clearTimers();
    if (this.socket) {
      this.socket.onopen = null;
      this.socket.onclose = null;
      this.socket.onerror = null;
      this.socket.onmessage = null;
      this.socket.close(1000, "client unmount");
      this.socket = null;
    }
    // The token survives an unmount on purpose: React strict mode tears the client
    // down and rebuilds it, and a reload has to be able to resume the pairing.
    // Only an explicit leave, or the pairing actually ending, forgets it.
    this.updateSnapshot({
      connection: "disconnected",
      partnerTyping: false,
    });
  }

  startChat(): void {
    // Already in a live pairing — leave it before re-queueing, otherwise the server
    // ignores the join (state === "paired") and the UI sits in the queue forever.
    if (
      this.snapshot.phase === "chatting" ||
      this.snapshot.phase === "partner_reconnecting"
    ) {
      this.leaveChat();
    }

    this.setSessionToken(null);
    this.clearSeenReceipts();
    this.wantQueuedOnReconnect = true;
    this.updateSnapshot({
      phase: "queued",
      messages: [],
      partnerTyping: false,
      graceSeconds: null,
      error: null,
    });
    this.sendRaw({ type: "join" });
  }

  leaveChat(): void {
    this.stopLocalTyping();
    this.setSessionToken(null);
    this.clearSeenReceipts();
    this.wantQueuedOnReconnect = false;
    this.sendRaw({ type: "leave" });
    this.updateSnapshot({
      phase: "landing",
      messages: [],
      partnerTyping: false,
      graceSeconds: null,
      error: null,
    });
  }

  sendMessage(rawText: string, replyTo?: string): boolean {
    const trimmed = rawText.trim();
    if (trimmed.length === 0) {
      return false;
    }
    if (rawText.length > MAX_MESSAGE_LENGTH) {
      this.updateSnapshot({
        error: {
          code: "MESSAGE_TOO_LONG",
          message: errorMessageForCode("MESSAGE_TOO_LONG"),
        },
      });
      return false;
    }
    if (this.snapshot.phase !== "chatting") {
      this.updateSnapshot({
        error: {
          code: "NOT_MATCHED",
          message: errorMessageForCode("NOT_MATCHED"),
        },
      });
      return false;
    }

    this.stopLocalTyping();
    // The id goes over the wire as well as into the local transcript: the partner's
    // reaction and reply frames address this message by it, so the two copies must
    // be the same value.
    const id = `${this.idPrefix}-${++this.messageCounter}`;
    const sent = this.sendRaw({
      type: "message",
      text: rawText,
      id,
      ...(replyTo === undefined ? {} : { replyTo }),
    });
    if (!sent) return false;

    const msg: ChatMessage = {
      id,
      from: "me",
      text: rawText,
      ts: this.now(),
      ...(replyTo === undefined ? {} : { replyTo }),
      reactions: [],
    };
    this.updateSnapshot({
      messages: this.appendMessage(msg),
      error: null,
    });
    return true;
  }

  editMessage(messageId: string, rawText: string): boolean {
    const trimmed = rawText.trim();
    if (trimmed.length === 0) return false;
    if (rawText.length > MAX_MESSAGE_LENGTH) {
      this.updateSnapshot({
        error: {
          code: "MESSAGE_TOO_LONG",
          message: errorMessageForCode("MESSAGE_TOO_LONG"),
        },
      });
      return false;
    }
    if (this.snapshot.phase !== "chatting") return false;

    const target = this.snapshot.messages.find(
      (message) => message.id === messageId
    );
    if (!target || target.from !== "me") return false;

    const sent = this.sendRaw({
      type: "edit",
      id: messageId,
      text: rawText,
    });
    if (!sent) return false;

    this.updateSnapshot({
      messages: this.applyEdit(messageId, rawText),
      error: null,
    });
    return true;
  }

  /**
   * Toggles one of our own emoji on a message. The server never echoes a reaction
   * back to whoever sent it, so this client applies its own half locally and the
   * partner's frames land here as "stranger".
   */
  toggleReaction(messageId: string, emoji: ReactionEmoji): void {
    if (this.snapshot.phase !== "chatting") return;

    const target = this.snapshot.messages.find((m) => m.id === messageId);
    if (!target || target.from === "system") return;

    const has = target.reactions.some(
      (r) => r.emoji === emoji && r.from === "me"
    );
    const op = has ? "remove" : "add";
    if (
      !this.sendRaw({
        type: "reaction",
        messageId,
        emoji,
        op,
      })
    ) {
      return;
    }

    this.updateSnapshot({
      messages: this.applyReaction(messageId, emoji, op, "me"),
    });
  }

  markMessageSeen(messageId: string): void {
    if (
      this.snapshot.phase !== "chatting" &&
      this.snapshot.phase !== "partner_reconnecting"
    ) {
      return;
    }

    const message = this.snapshot.messages.find(
      (candidate) => candidate.id === messageId
    );
    if (
      !message ||
      message.from !== "stranger" ||
      this.seenMessageIds.has(messageId)
    ) {
      return;
    }

    this.seenMessageIds.add(messageId);
    this.pendingSeenMessageIds.add(messageId);
    while (this.seenMessageIds.size > MAX_MESSAGES) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest === undefined) break;
      this.seenMessageIds.delete(oldest);
    }
    this.flushSeenReceipts();
  }

  /**
   * Caps the retained transcript. A long-running chat otherwise grows the snapshot
   * (and every React render of it) without bound; the oldest messages scroll out of
   * view long before this, and nothing is persisted to lose.
   */
  private appendMessage(msg: ChatMessage): ChatMessage[] {
    const next = [...this.snapshot.messages, msg];
    return next.length > MAX_MESSAGES ? next.slice(-MAX_MESSAGES) : next;
  }

  private applyEdit(messageId: string, text: string): ChatMessage[] {
    let changed = false;
    const next = this.snapshot.messages.map((message) => {
      if (message.id !== messageId || message.text === text) return message;
      changed = true;
      return { ...message, text, edited: true };
    });
    return changed ? next : this.snapshot.messages;
  }

  /**
   * Applies a reaction to one message, returning a new array only when something
   * actually changed. A reaction for a message that has already scrolled out of the
   * capped transcript is a no-op rather than an error: the server never stores ids,
   * so neither side can tell whether the reference is stale.
   */
  private applyReaction(
    messageId: string,
    emoji: ReactionEmoji,
    op: "add" | "remove",
    from: "me" | "stranger"
  ): ChatMessage[] {
    let changed = false;
    const next = this.snapshot.messages.map((msg) => {
      if (msg.id !== messageId) return msg;
      const has = msg.reactions.some(
        (r) => r.emoji === emoji && r.from === from
      );
      if (op === "add" && has) return msg;
      if (op === "remove" && !has) return msg;
      changed = true;
      return {
        ...msg,
        reactions:
          op === "add"
            ? [...msg.reactions, { emoji, from }]
            : msg.reactions.filter((r) => !(r.emoji === emoji && r.from === from)),
      };
    });
    return changed ? next : this.snapshot.messages;
  }

  setTyping(isTyping: boolean): void {
    if (this.snapshot.phase !== "chatting") return;

    if (isTyping) {
      if (!this.localTypingSent) {
        this.localTypingSent = true;
        this.sendRaw({ type: "typing", isTyping: true });
      }
      if (this.typingTimer) clearTimeout(this.typingTimer);
      this.typingTimer = setTimeout(() => {
        this.stopLocalTyping();
      }, TYPING_IDLE_MS);
    } else {
      this.stopLocalTyping();
    }
  }

  clearError(): void {
    if (this.snapshot.error) {
      this.updateSnapshot({ error: null });
    }
  }

  private stopLocalTyping(): void {
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
    }
    if (this.localTypingSent) {
      this.localTypingSent = false;
      this.sendRaw({ type: "typing", isTyping: false });
    }
  }

  /**
   * A stored token means "we were in a pairing", whatever the phase says. After a
   * reload the client wakes on the landing screen with no transcript, and the only
   * thing that can get the user back to their partner is this token — gating it on
   * the local phase would drop it exactly when it is needed most.
   */
  private buildConnectUrl(): string {
    if (!this.sessionToken) return this.baseUrl;
    const url = new URL(this.baseUrl);
    url.searchParams.set("resume", this.sessionToken);
    return url.toString();
  }

  private openSocket(): void {
    this.clearReconnectTimer();
    const isRetry = this.snapshot.reconnectAttempt > 0;
    this.updateSnapshot({
      connection: isRetry ? "reconnecting" : "connecting",
    });

    const targetUrl = this.buildConnectUrl();
    const ws = this.createSocket(targetUrl);
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws || this.disposed) return;
      this.updateSnapshot({
        connection: "connected",
        reconnectAttempt: 0,
        error: null,
      });
      this.startHeartbeat();
      this.flushSeenReceipts();
      if (this.wantQueuedOnReconnect && this.snapshot.phase === "queued") {
        this.sendRaw({ type: "join" });
      }
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws || this.disposed) return;
      if (typeof event.data !== "string") return;
      if (event.data === "pong") {
        this.clearPongTimer();
        return;
      }
      const frame = parseServerMessage(event.data);
      if (!frame) return;
      this.handleServerMessage(frame);
    };

    ws.onerror = () => {
      // onclose handles backoff reconnection
    };

    ws.onclose = () => {
      this.handleSocketGone(ws);
    };
  }

  /**
   * Single teardown path for a socket that is no longer usable, whether the runtime
   * reported it or we decided it is dead ourselves.
   */
  private handleSocketGone(ws: WebSocketLike): void {
    if (this.socket !== ws) return;
    this.socket = null;
    this.stopHeartbeat();
    if (this.disposed) return;

    const delay = computeReconnectDelayMs(this.snapshot.reconnectAttempt);
    this.updateSnapshot({
      connection: "reconnecting",
      partnerTyping: false,
      reconnectAttempt: this.snapshot.reconnectAttempt + 1,
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed) {
        this.openSocket();
      }
    }, delay);
  }

  private handleServerMessage(
    frame: NonNullable<ReturnType<typeof parseServerMessage>>
  ): void {
    switch (frame.type) {
      case "online":
        this.updateSnapshot({ onlineCount: frame.count });
        break;
      case "queued":
        this.updateSnapshot({ phase: "queued", error: null });
        break;
      case "matched":
        this.wantQueuedOnReconnect = false;
        this.clearSeenReceipts();
        this.setSessionToken(frame.sessionToken ?? null);
        this.updateSnapshot({
          phase: "chatting",
          messages: [
            {
              id: `sys-${++this.messageCounter}`,
              from: "system",
              text: "You're now chatting with a stranger — messages disappear when either of you leaves.",
              ts: this.now(),
              systemNotice: "chat_started",
              reactions: [],
            },
          ],
          partnerTyping: false,
          graceSeconds: null,
          error: null,
        });
        break;
      case "resumed":
        this.wantQueuedOnReconnect = false;
        this.setSessionToken(frame.sessionToken ?? this.sessionToken);
        this.updateSnapshot({
          phase: "chatting",
          partnerTyping: false,
          graceSeconds: null,
          error: null,
        });
        break;
      case "message":
        this.updateSnapshot({
          partnerTyping: false,
          messages: this.appendMessage({
            id: frame.id,
            from: "stranger",
            text: frame.text,
            ts: this.now(),
            ...(frame.replyTo === undefined ? {} : { replyTo: frame.replyTo }),
            reactions: [],
          }),
        });
        break;
      case "edit":
        this.updateSnapshot({
          messages: this.applyEdit(frame.id, frame.text),
        });
        break;
      case "reaction":
        this.updateSnapshot({
          messages: this.applyReaction(
            frame.messageId,
            frame.emoji,
            frame.op,
            "stranger"
          ),
        });
        break;
      case "seen":
        this.applySeen(frame.messageId);
        break;
      case "typing":
        if (this.snapshot.phase === "chatting") {
          this.updateSnapshot({ partnerTyping: frame.isTyping });
        }
        break;
      case "partner_reconnecting":
        this.updateSnapshot({
          phase: "partner_reconnecting",
          partnerTyping: false,
          graceSeconds: frame.graceSeconds,
        });
        break;
      case "partner_reconnected":
        this.updateSnapshot({
          phase: "chatting",
          graceSeconds: null,
        });
        break;
      case "partner_left":
        // The pairing is over, so the token must not survive a reload: it would
        // otherwise try to resume a chat that no longer exists.
        this.setSessionToken(null);
        this.clearSeenReceipts();
        this.wantQueuedOnReconnect = false;
        this.stopLocalTyping();
        this.updateSnapshot({
          phase: "partner_left",
          partnerTyping: false,
          graceSeconds: null,
          messages: this.appendMessage({
            id: `sys-${++this.messageCounter}`,
            from: "system",
            text: "Stranger left the chat.",
            ts: this.now(),
            systemNotice: "partner_left",
            reactions: [],
          }),
        });
        break;
      case "resume_failed":
        // The grace window expired while we were away, so the pairing is gone. Drop
        // back to a clean queue instead of leaving the user in a chat that can no
        // longer send anything.
        this.setSessionToken(null);
        this.clearSeenReceipts();
        this.wantQueuedOnReconnect = true;
        this.stopLocalTyping();
        this.updateSnapshot({
          phase: "queued",
          messages: [],
          partnerTyping: false,
          graceSeconds: null,
          error: null,
        });
        this.sendRaw({ type: "join" });
        break;
      case "error":
        this.updateSnapshot({
          error: {
            code: frame.code,
            message: errorMessageForCode(frame.code),
          },
        });
        break;
    }
  }

  private sendRaw(payload: Record<string, unknown>): boolean {
    if (!this.socket || this.socket.readyState !== 1) {
      return false;
    }
    try {
      this.socket.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private flushSeenReceipts(): void {
    if (
      this.snapshot.phase !== "chatting" &&
      this.snapshot.phase !== "partner_reconnecting"
    ) {
      return;
    }

    for (const messageId of this.pendingSeenMessageIds) {
      if (!this.sendRaw({ type: "seen", messageId })) return;
      this.pendingSeenMessageIds.delete(messageId);
    }
  }

  private clearSeenReceipts(): void {
    this.seenMessageIds.clear();
    this.pendingSeenMessageIds.clear();
  }

  private applySeen(messageId: string): void {
    let changed = false;
    const messages = this.snapshot.messages.map((message) => {
      if (message.id !== messageId || message.from !== "me" || message.seen) {
        return message;
      }
      changed = true;
      return { ...message, seen: true };
    });
    if (changed) this.updateSnapshot({ messages });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.probeHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private probeHeartbeat(): void {
    const socket = this.socket;
    if (!socket) return;

    if (socket.readyState !== 1) {
      this.handleSocketGone(socket);
      return;
    }

    try {
      socket.send("ping");
    } catch {
      this.handleSocketGone(socket);
      return;
    }

    // A mobile network handoff leaves the socket OPEN while nothing is actually
    // delivered, so no close event ever fires and the chat hangs indefinitely.
    // Demand a pong within the window, and if it never arrives tear the socket
    // down here. Waiting for the runtime to report the close is exactly what
    // cannot be trusted on a dead network.
    this.clearPongTimer();
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      const stale = this.socket;
      if (!stale) return;
      try {
        stale.close(4000, "pong timeout");
      } catch {
        // Already closing
      }
      this.handleSocketGone(stale);
    }, PONG_TIMEOUT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clearPongTimer();
  }

  private clearPongTimer(): void {
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearReconnectTimer();
    this.stopHeartbeat();
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
    }
  }

  private updateSnapshot(patch: Partial<ChatSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }
}
