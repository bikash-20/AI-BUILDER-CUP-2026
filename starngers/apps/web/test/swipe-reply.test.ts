import { describe, expect, it } from "vitest";
import {
  SWIPE_REPLY_THRESHOLD,
  getSwipeReplyOffset,
  isSwipeReply,
} from "../src/lib/swipe-reply";

describe("swipe reply", () => {
  it("only treats a deliberate horizontal swipe as a reply", () => {
    expect(isSwipeReply(60, 10)).toBe(true);
    expect(isSwipeReply(20, 10)).toBe(false);
    expect(isSwipeReply(40, 50)).toBe(false);
  });

  it("clamps visual movement and uses the reply threshold", () => {
    expect(getSwipeReplyOffset(200)).toBe(72);
    expect(getSwipeReplyOffset(-20)).toBe(0);
    expect(SWIPE_REPLY_THRESHOLD).toBe(44);
  });
});
