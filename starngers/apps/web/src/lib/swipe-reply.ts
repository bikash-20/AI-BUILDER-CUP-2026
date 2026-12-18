export const SWIPE_REPLY_THRESHOLD = 44;
export const SWIPE_REPLY_MAX_OFFSET = 72;

export function getSwipeReplyOffset(deltaX: number): number {
  return Math.min(
    SWIPE_REPLY_MAX_OFFSET,
    Math.max(0, deltaX)
  );
}

export function isSwipeReply(deltaX: number, deltaY: number): boolean {
  return (
    deltaX >= SWIPE_REPLY_THRESHOLD &&
    deltaX > Math.abs(deltaY) * 1.2
  );
}
