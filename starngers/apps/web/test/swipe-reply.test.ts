import { describe, expect, it } from "vitest";
import {
  MOUSE_DRAG_REPLY_THRESHOLD,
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

  it("accepts a shorter deliberate mouse drag without lowering the touch threshold", () => {
    expect(isSwipeReply(28, 0, MOUSE_DRAG_REPLY_THRESHOLD)).toBe(true);
    expect(isSwipeReply(20, 0, MOUSE_DRAG_REPLY_THRESHOLD)).toBe(false);
    expect(isSwipeReply(28, 0)).toBe(false);
  });
});
