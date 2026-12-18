export const MAX_MESSAGE_LENGTH = 1000;
export const RATE_LIMIT_MAX_MESSAGES = 10;
export const RATE_LIMIT_WINDOW_MS = 10_000;
/**
 * How long a pairing is held after a socket drops. The client's backoff is
 * 1s, 2s, 4s, 8s, 16s, so a 10s window was gone before the fourth attempt could
 * even start; 30s covers four attempts and still frees a partner who has really
 * gone within a sensible time.
 */
export const RECONNECT_GRACE_MS = 30_000;
export const MAX_RECENT_EVENTS = 100;
export const TYPING_WINDOW_MS = 3_000;
export const TYPING_MAX_FRAMES = 6;
export const RATE_LIMIT_MAX_REACTIONS = 20;
export const RATE_LIMIT_MAX_SEEN = 100;
export const MAX_MESSAGE_ID_LENGTH = 64;

/**
 * Reactions are relayed as free-form strings and rendered back to the partner, so
 * the allowed set is fixed on both ends. Without this an attacker could push
 * arbitrary text (or a full 1000-character payload) through the reaction channel,
 * bypassing the message length limit entirely.
 */
export const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🔥"] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

const REACTION_EMOJI_SET = new Set<string>(REACTION_EMOJIS);

/**
 * Message ids are opaque, client-generated, and only ever used to correlate a
 * reaction or reply with a message the two clients already hold in memory. The
 * server never stores them, so it cannot check that a referenced id exists.
 */
const MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidMessageId(value: unknown): value is string {
  return typeof value === "string" && MESSAGE_ID_PATTERN.test(value);
}

export function isReactionEmoji(value: unknown): value is ReactionEmoji {
  return typeof value === "string" && REACTION_EMOJI_SET.has(value);
}

export type ErrorCode =
  | "RATE_LIMITED"
  | "NOT_MATCHED"
  | "MESSAGE_TOO_LONG"
  | "INVALID_MESSAGE";

export type ActivityEventType =
  | "user_joined"
  | "user_left"
  | "matched"
  | "partner_left"
  | "message_sent"
  | "rate_limited";

export type ClientMessage =
  | { type: "join" }
  | { type: "leave" }
  | { type: "message"; text: string; id: string; replyTo?: string }
  | { type: "edit"; text: string; id: string }
  | { type: "seen"; messageId: string }
  | { type: "typing"; isTyping: boolean }
  | {
      type: "reaction";
      messageId: string;
      emoji: ReactionEmoji;
      op: "add" | "remove";
    };

export type ServerMessage =
  | { type: "online"; count: number }
  | { type: "queued" }
  | { type: "matched"; partnerId: string; sessionToken?: string }
  | { type: "resumed"; partnerId: string; sessionToken?: string }
  | { type: "resume_failed" }
  | {
      type: "message";
      text: string;
      from: "stranger";
      id: string;
      replyTo?: string;
    }
  | { type: "edit"; text: string; id: string }
  | { type: "seen"; messageId: string }
  | { type: "typing"; isTyping: boolean }
  | {
      type: "reaction";
      messageId: string;
      emoji: ReactionEmoji;
      op: "add" | "remove";
    }
  | { type: "partner_reconnecting"; graceSeconds: number }
  | { type: "partner_reconnected" }
  | { type: "partner_left" }
  | { type: "error"; code: ErrorCode };

export interface ActivityEvent {
  ts: number;
  type: ActivityEventType;
  meta?: Record<string, string | number | boolean>;
}

export interface AdminStats {
  online: number;
  totalMessages: number;
  totalMatches: number;
  matchesToday: number;
  peakOnline: number;
  uptimeSeconds: number;
  recentEvents: ActivityEvent[];
}

export type ParseClientMessageResult =
  | { ok: true; message: ClientMessage }
  | { ok: false; code: "INVALID_MESSAGE" | "MESSAGE_TOO_LONG" };

const VALID_ERROR_CODES = new Set<ErrorCode>([
  "RATE_LIMITED",
  "NOT_MATCHED",
  "MESSAGE_TOO_LONG",
  "INVALID_MESSAGE",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseClientMessage(raw: string): ParseClientMessageResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: "INVALID_MESSAGE" };
  }

  if (!isRecord(parsed) || typeof parsed.type !== "string") {
    return { ok: false, code: "INVALID_MESSAGE" };
  }

  switch (parsed.type) {
    case "join":
      return { ok: true, message: { type: "join" } };
    case "leave":
      return { ok: true, message: { type: "leave" } };
    case "message": {
      if (typeof parsed.text !== "string") {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      if (parsed.text.trim().length === 0) {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      if (parsed.text.length > MAX_MESSAGE_LENGTH) {
        return { ok: false, code: "MESSAGE_TOO_LONG" };
      }
      if (!isValidMessageId(parsed.id)) {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      if (parsed.replyTo !== undefined && !isValidMessageId(parsed.replyTo)) {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      return {
        ok: true,
        message:
          parsed.replyTo === undefined
            ? { type: "message", text: parsed.text, id: parsed.id }
            : {
                type: "message",
                text: parsed.text,
                id: parsed.id,
                replyTo: parsed.replyTo,
              },
      };
    }
    case "typing": {
      if (typeof parsed.isTyping !== "boolean") {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      return {
        ok: true,
        message: { type: "typing", isTyping: parsed.isTyping },
      };
    }
    case "edit": {
      if (typeof parsed.text !== "string") {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      if (parsed.text.trim().length === 0) {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      if (parsed.text.length > MAX_MESSAGE_LENGTH) {
        return { ok: false, code: "MESSAGE_TOO_LONG" };
      }
      if (!isValidMessageId(parsed.id)) {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      return {
        ok: true,
        message: { type: "edit", text: parsed.text, id: parsed.id },
      };
    }
    case "seen": {
      if (!isValidMessageId(parsed.messageId)) {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      return {
        ok: true,
        message: { type: "seen", messageId: parsed.messageId },
      };
    }
    case "reaction": {
      if (!isValidMessageId(parsed.messageId)) {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      if (!isReactionEmoji(parsed.emoji)) {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      if (parsed.op !== "add" && parsed.op !== "remove") {
        return { ok: false, code: "INVALID_MESSAGE" };
      }
      return {
        ok: true,
        message: {
          type: "reaction",
          messageId: parsed.messageId,
          emoji: parsed.emoji,
          op: parsed.op,
        },
      };
    }
    default:
      return { ok: false, code: "INVALID_MESSAGE" };
  }
}

export function parseServerMessage(raw: string): ServerMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || typeof parsed.type !== "string") {
    return null;
  }

  switch (parsed.type) {
    case "online":
      return typeof parsed.count === "number" && Number.isFinite(parsed.count)
        ? { type: "online", count: parsed.count }
        : null;
    case "queued":
      return { type: "queued" };
    case "matched":
      if (typeof parsed.partnerId !== "string") return null;
      return typeof parsed.sessionToken === "string"
        ? {
            type: "matched",
            partnerId: parsed.partnerId,
            sessionToken: parsed.sessionToken,
          }
        : { type: "matched", partnerId: parsed.partnerId };
    case "resumed":
      if (typeof parsed.partnerId !== "string") return null;
      return typeof parsed.sessionToken === "string"
        ? {
            type: "resumed",
            partnerId: parsed.partnerId,
            sessionToken: parsed.sessionToken,
          }
        : { type: "resumed", partnerId: parsed.partnerId };
    case "resume_failed":
      return { type: "resume_failed" };
    case "message": {
      if (typeof parsed.text !== "string" || parsed.from !== "stranger") {
        return null;
      }
      if (!isValidMessageId(parsed.id)) return null;
      return parsed.replyTo === undefined || isValidMessageId(parsed.replyTo)
        ? {
            type: "message",
            text: parsed.text,
            from: "stranger",
            id: parsed.id,
            ...(parsed.replyTo === undefined ? {} : { replyTo: parsed.replyTo }),
          }
        : null;
    }
    case "edit": {
      if (
        typeof parsed.text !== "string" ||
        !isValidMessageId(parsed.id)
      ) {
        return null;
      }
      return { type: "edit", text: parsed.text, id: parsed.id };
    }
    case "seen":
      return isValidMessageId(parsed.messageId)
        ? { type: "seen", messageId: parsed.messageId }
        : null;
    case "reaction": {
      if (!isValidMessageId(parsed.messageId)) return null;
      if (!isReactionEmoji(parsed.emoji)) return null;
      if (parsed.op !== "add" && parsed.op !== "remove") return null;
      return {
        type: "reaction",
        messageId: parsed.messageId,
        emoji: parsed.emoji,
        op: parsed.op,
      };
    }
    case "typing":
      return typeof parsed.isTyping === "boolean"
        ? { type: "typing", isTyping: parsed.isTyping }
        : null;
    case "partner_reconnecting":
      return typeof parsed.graceSeconds === "number"
        ? { type: "partner_reconnecting", graceSeconds: parsed.graceSeconds }
        : null;
    case "partner_reconnected":
      return { type: "partner_reconnected" };
    case "partner_left":
      return { type: "partner_left" };
    case "error":
      return typeof parsed.code === "string" &&
        VALID_ERROR_CODES.has(parsed.code as ErrorCode)
        ? { type: "error", code: parsed.code as ErrorCode }
        : null;
    default:
      return null;
  }
}
