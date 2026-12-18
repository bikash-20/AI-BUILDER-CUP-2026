import { describe, expect, it } from "vitest";
import {
  MAX_MESSAGE_LENGTH,
  parseClientMessage,
  parseServerMessage,
  REACTION_EMOJIS,
} from "../src/protocol.js";

describe("parseClientMessage", () => {
  it("parses join and leave frames", () => {
    expect(parseClientMessage(JSON.stringify({ type: "join" }))).toEqual({
      ok: true,
      message: { type: "join" },
    });
    expect(parseClientMessage(JSON.stringify({ type: "leave" }))).toEqual({
      ok: true,
      message: { type: "leave" },
    });
  });

  it("parses valid chat messages up to 1000 characters", () => {
    const exactLimit = "a".repeat(MAX_MESSAGE_LENGTH);
    expect(
      parseClientMessage(
        JSON.stringify({ type: "message", text: exactLimit, id: "m-1" })
      )
    ).toEqual({
      ok: true,
      message: { type: "message", text: exactLimit, id: "m-1" },
    });

  });

  it("parses message edits and rejects empty or oversized edits", () => {
    expect(
      parseClientMessage(
        JSON.stringify({ type: "edit", id: "m-1", text: "edited" })
      )
    ).toEqual({
      ok: true,
      message: { type: "edit", id: "m-1", text: "edited" },
    });

    expect(
      parseClientMessage(
        JSON.stringify({ type: "edit", id: "m-1", text: "   " })
      )
    ).toEqual({ ok: false, code: "INVALID_MESSAGE" });

    expect(
      parseClientMessage(
        JSON.stringify({
          type: "edit",
          id: "m-1",
          text: "a".repeat(MAX_MESSAGE_LENGTH + 1),
        })
      )
    ).toEqual({ ok: false, code: "MESSAGE_TOO_LONG" });
  });

  it("returns MESSAGE_TOO_LONG when message exceeds 1000 characters", () => {
    const tooLong = "a".repeat(MAX_MESSAGE_LENGTH + 1);
    expect(
      parseClientMessage(
        JSON.stringify({ type: "message", text: tooLong, id: "m-1" })
      )
    ).toEqual({
      ok: false,
      code: "MESSAGE_TOO_LONG",
    });
  });

  it("returns INVALID_MESSAGE for malformed JSON, empty text, or unknown type", () => {
    expect(parseClientMessage("{not-json")).toEqual({
      ok: false,
      code: "INVALID_MESSAGE",
    });
    expect(
      parseClientMessage(
        JSON.stringify({ type: "message", text: "   ", id: "m-1" })
      )
    ).toEqual({
      ok: false,
      code: "INVALID_MESSAGE",
    });
    expect(parseClientMessage(JSON.stringify({ type: "unknown" }))).toEqual({
      ok: false,
      code: "INVALID_MESSAGE",
    });
  });

  it("parses typing indicator frames and rejects non-boolean isTyping", () => {
    expect(
      parseClientMessage(JSON.stringify({ type: "typing", isTyping: true }))
    ).toEqual({
      ok: true,
      message: { type: "typing", isTyping: true },
    });
    expect(
      parseClientMessage(JSON.stringify({ type: "typing", isTyping: "yes" }))
    ).toEqual({
      ok: false,
      code: "INVALID_MESSAGE",
    });
  });

  it("parses seen receipts only for valid message ids", () => {
    expect(
      parseClientMessage(JSON.stringify({ type: "seen", messageId: "m-1" }))
    ).toEqual({
      ok: true,
      message: { type: "seen", messageId: "m-1" },
    });
    expect(
      parseClientMessage(
        JSON.stringify({ type: "seen", messageId: "../invalid" })
      )
    ).toEqual({ ok: false, code: "INVALID_MESSAGE" });
    expect(
      parseServerMessage(JSON.stringify({ type: "seen", messageId: "m-1" }))
    ).toEqual({ type: "seen", messageId: "m-1" });
    expect(
      parseServerMessage(
        JSON.stringify({ type: "seen", messageId: "../invalid" })
      )
    ).toBeNull();
  });

  it("carries a reply reference through when present", () => {
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "message",
          text: "agreed",
          id: "m-2",
          replyTo: "m-1",
        })
      )
    ).toEqual({
      ok: true,
      message: { type: "message", text: "agreed", id: "m-2", replyTo: "m-1" },
    });
  });

  it("requires a well-formed message id", () => {
    for (const id of [undefined, "", 42, null, "has space", "a".repeat(65)]) {
      expect(
        parseClientMessage(JSON.stringify({ type: "message", text: "hi", id }))
      ).toEqual({ ok: false, code: "INVALID_MESSAGE" });
    }
  });

  it("rejects a malformed replyTo", () => {
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "message",
          text: "hi",
          id: "m-2",
          replyTo: "not a valid id",
        })
      )
    ).toEqual({ ok: false, code: "INVALID_MESSAGE" });
  });

  it("accepts reactions from the allowlist and rejects everything else", () => {
    for (const emoji of REACTION_EMOJIS) {
      expect(
        parseClientMessage(
          JSON.stringify({
            type: "reaction",
            messageId: "m-1",
            emoji,
            op: "add",
          })
        )
      ).toEqual({
        ok: true,
        message: {
          type: "reaction",
          messageId: "m-1",
          emoji,
          op: "add",
        },
      });
    }

    // A reaction is relayed and rendered back, so it must not be an open channel
    // for arbitrary text or oversized payloads.
    for (const emoji of ["🦠", "<script>", "a".repeat(1000), 1, null]) {
      expect(
        parseClientMessage(
          JSON.stringify({
            type: "reaction",
            messageId: "m-1",
            emoji,
            op: "add",
          })
        )
      ).toEqual({ ok: false, code: "INVALID_MESSAGE" });
    }
  });

  it("requires an explicit add/remove op on reactions", () => {
    for (const op of [undefined, "toggle", true, null]) {
      expect(
        parseClientMessage(
          JSON.stringify({
            type: "reaction",
            messageId: "m-1",
            emoji: "👍",
            op,
          })
        )
      ).toEqual({ ok: false, code: "INVALID_MESSAGE" });
    }

    expect(
      parseClientMessage(
        JSON.stringify({
          type: "reaction",
          messageId: "m-1",
          emoji: "👍",
          op: "remove",
        })
      )
    ).toEqual({
      ok: true,
      message: {
        type: "reaction",
        messageId: "m-1",
        emoji: "👍",
        op: "remove",
      },
    });
  });

  it("rejects reactions referencing a malformed message id", () => {
    expect(
      parseClientMessage(
        JSON.stringify({
          type: "reaction",
          messageId: "../etc/passwd",
          emoji: "👍",
          op: "add",
        })
      )
    ).toEqual({ ok: false, code: "INVALID_MESSAGE" });
  });
});

describe("parseServerMessage", () => {
  it("parses all server-to-client frame variants", () => {
    expect(
      parseServerMessage(JSON.stringify({ type: "online", count: 14 }))
    ).toEqual({
      type: "online",
      count: 14,
    });
    expect(parseServerMessage(JSON.stringify({ type: "queued" }))).toEqual({
      type: "queued",
    });
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "matched",
          partnerId: "p-1",
          sessionToken: "s-1",
        })
      )
    ).toEqual({
      type: "matched",
      partnerId: "p-1",
      sessionToken: "s-1",
    });
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "message",
          text: "hi",
          from: "stranger",
          id: "m-1",
        })
      )
    ).toEqual({
      type: "message",
      text: "hi",
      from: "stranger",
      id: "m-1",
    });
    expect(
      parseServerMessage(
        JSON.stringify({ type: "error", code: "RATE_LIMITED" })
      )
    ).toEqual({
      type: "error",
      code: "RATE_LIMITED",
    });
    expect(
      parseServerMessage(
        JSON.stringify({ type: "partner_reconnecting", graceSeconds: 10 })
      )
    ).toEqual({
      type: "partner_reconnecting",
      graceSeconds: 10,
    });
    expect(
      parseServerMessage(JSON.stringify({ type: "partner_reconnected" }))
    ).toEqual({
      type: "partner_reconnected",
    });
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "resumed",
          partnerId: "p-1",
          sessionToken: "s-1",
        })
      )
    ).toEqual({
      type: "resumed",
      partnerId: "p-1",
      sessionToken: "s-1",
    });
    expect(
      parseServerMessage(JSON.stringify({ type: "typing", isTyping: false }))
    ).toEqual({
      type: "typing",
      isTyping: false,
    });
    expect(parseServerMessage("garbage")).toBeNull();
  });

  it("drops inbound message and reaction frames that are not well formed", () => {
    // The client renders whatever parses, so an unchecked frame is a rendering
    // and correlation hazard.
    expect(
      parseServerMessage(
        JSON.stringify({ type: "message", text: "hi", from: "stranger" })
      )
    ).toBeNull();
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "message",
          text: "hi",
          from: "stranger",
          id: "m-1",
          replyTo: "bad id",
        })
      )
    ).toBeNull();
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "reaction",
          messageId: "m-1",
          emoji: "<img src=x>",
          op: "add",
        })
      )
    ).toBeNull();
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "reaction",
          messageId: "m-1",
          emoji: "👍",
          op: "maybe",
        })
      )
    ).toBeNull();
  });

  it("parses a relayed reply and reaction", () => {
    expect(
      parseServerMessage(
        JSON.stringify({
          type: "message",
          text: "agreed",
          from: "stranger",
          id: "m-2",
          replyTo: "m-1",
        })
      )
    ).toEqual({
      type: "message",
      text: "agreed",
      from: "stranger",
      id: "m-2",
      replyTo: "m-1",
    });

    expect(
      parseServerMessage(
        JSON.stringify({
          type: "reaction",
          messageId: "m-1",
          emoji: "❤️",
          op: "remove",
        })
      )
    ).toEqual({
      type: "reaction",
      messageId: "m-1",
      emoji: "❤️",
      op: "remove",
    });
  });
});
