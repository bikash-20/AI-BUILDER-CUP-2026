"use client";

import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUp,
  CheckCheck,
  CornerUpLeft,
  Pencil,
  RotateCw,
  SmilePlus,
  X,
} from "lucide-react";
import {
  MAX_MESSAGE_LENGTH,
  REACTION_EMOJIS,
  RECONNECT_GRACE_MS,
  type ReactionEmoji,
} from "@strangers/protocol";
import { AccentPicker } from "@/components/accent-picker";
import { ThemeToggle } from "@/components/theme-toggle";
import type {
  ChatError,
  ChatMessage,
  ChatPhase,
  ConnectionStatus,
} from "@/lib/chat-session";
import {
  getSwipeReplyOffset,
  isSwipeReply,
  MOUSE_DRAG_REPLY_THRESHOLD,
  SWIPE_REPLY_THRESHOLD,
} from "@/lib/swipe-reply";

interface ChatRoomViewProps {
  onlineCount: number;
  connection: ConnectionStatus;
  phase: ChatPhase;
  messages: ChatMessage[];
  partnerTyping: boolean;
  graceSeconds: number | null;
  error: ChatError | null;
  onSendMessage: (text: string, replyTo?: string) => boolean;
  onMarkSeen: (messageId: string) => void;
  onEditMessage: (messageId: string, text: string) => boolean;
  onToggleReaction: (messageId: string, emoji: ReactionEmoji) => void;
  onTypingChange: (isTyping: boolean) => void;
  onLeave: () => void;
  onFindNew: () => void;
}

/** A quote strip under the bubble, or nothing when the referenced message is gone. */
function QuoteBlock({
  quoted,
  isMe,
}: {
  quoted: ChatMessage | undefined;
  isMe: boolean;
}) {
  if (!quoted) return null;
  return (
    <div
      className={`mb-1.5 border-l-2 pl-2.5 text-[13px] leading-snug ${
        isMe
          ? "border-me-quote-line text-me-quote-ink"
          : "border-quote-line text-quote-ink"
      }`}
    >
      <span className="block font-semibold">
        {quoted.from === "me" ? "You" : "Stranger"}
      </span>
      <span className="line-clamp-2 break-words">{quoted.text}</span>
    </div>
  );
}

function ReactionRow({
  message,
  onToggleReaction,
}: {
  message: ChatMessage;
  onToggleReaction: (messageId: string, emoji: ReactionEmoji) => void;
}) {
  if (message.reactions.length === 0) return null;
  const isMe = message.from === "me";
  return (
    <div
      className={`mt-1 flex flex-wrap gap-1 ${isMe ? "justify-end" : "justify-start"}`}
    >
      {message.reactions.map((reaction) => (
        <button
          key={`${reaction.from}-${reaction.emoji}`}
          type="button"
          onClick={(event) => {
            // The bubble opens the action bar on click; a reaction chip has to
            // toggle its own emoji without also opening that bar.
            event.stopPropagation();
            onToggleReaction(message.id, reaction.emoji);
          }}
          aria-pressed={reaction.from === "me"}
          aria-label={`${
            reaction.from === "me" ? "Remove your" : "Stranger's"
          } ${reaction.emoji} reaction`}
          className={`inline-flex h-8 min-w-[36px] cursor-pointer items-center justify-center gap-1 rounded-full border px-2 text-[14px] transition-colors sm:h-6 sm:min-w-0 sm:text-[13px] ${
            reaction.from === "me"
              ? "border-chip-mine-line bg-chip-mine-bg"
              : "border-chip-other-line bg-chip-other-bg"
          }`}
        >
          <span>{reaction.emoji}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Memoized so an incoming message only re-renders the one new bubble instead of the
 * whole transcript. With a long conversation the un-memoized list was re-rendering
 * every node on each typing frame.
 */
const MessageBubble = memo(function MessageBubble({
  message,
  quoted,
  onActivate,
  onReply,
  onToggleReaction,
}: {
  message: ChatMessage;
  quoted: ChatMessage | undefined;
  onActivate: (messageId: string) => void;
  onReply: (messageId: string) => void;
  onToggleReaction: (messageId: string, emoji: ReactionEmoji) => void;
}) {
  if (message.from === "system") {
    return (
      <p className="raised mx-auto my-2 max-w-md rounded-full px-4 py-1.5 text-center text-[12.5px] font-semibold text-ink-muted">
        {message.text}
      </p>
    );
  }

  const isMe = message.from === "me";
  const swipeStartRef = useRef<
    {
      x: number;
      y: number;
      pointerId: number;
      pointerType: string;
    } | null
  >(null);
  const didSwipeRef = useRef(false);
  const swipeOffsetRef = useRef(0);
  const bubbleRef = useRef<HTMLDivElement | null>(null);

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    swipeStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
    };
    didSwipeRef.current = false;
    event.currentTarget.style.transition = "none";

    if (event.pointerType !== "touch") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const start = swipeStartRef.current;
    if (!start || event.pointerId !== start.pointerId) return;
    const deltaX = event.clientX - start.x;
    const deltaY = event.clientY - start.y;
    if (deltaX > 0 && Math.abs(deltaX) > Math.abs(deltaY) * 1.2) {
      swipeOffsetRef.current = getSwipeReplyOffset(deltaX);
      event.currentTarget.style.transform = `translateX(${swipeOffsetRef.current}px)`;
    }
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>) {
    const start = swipeStartRef.current;
    if (!start || event.pointerId !== start.pointerId) return;
    swipeStartRef.current = null;

    const deltaX = event.clientX - start.x;
    const deltaY = event.clientY - start.y;
    const threshold =
      start.pointerType === "mouse"
        ? MOUSE_DRAG_REPLY_THRESHOLD
        : SWIPE_REPLY_THRESHOLD;
    const reply = isSwipeReply(deltaX, deltaY, threshold);
    didSwipeRef.current = reply;
    swipeOffsetRef.current = 0;
    event.currentTarget.style.removeProperty("transition");
    event.currentTarget.style.transform = "translateX(0)";
    if (reply) onReply(message.id);
  }

  function resetSwipe() {
    swipeStartRef.current = null;
    swipeOffsetRef.current = 0;
    if (bubbleRef.current) {
      bubbleRef.current.style.removeProperty("transition");
      bubbleRef.current.style.transform = "translateX(0)";
    }
  }

  return (
    <div
      // The action bar is anchored to this element by the parent, which reads the
      // id back out of the DOM rather than threading a ref through the memo.
      data-message-id={message.id}
      tabIndex={0}
      role="group"
      onClick={() => {
        if (didSwipeRef.current) {
          didSwipeRef.current = false;
          return;
        }
        onActivate(message.id);
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onActivate(message.id);
      }}
      aria-label={`${
        isMe ? "Your" : "Stranger's"
      } message. Swipe or click and drag right to reply; activate for message options.`}
      className={`flex cursor-pointer flex-col rounded-2xl outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-focus ${
        isMe ? "items-end" : "items-start"
      }`}
    >
      <div
        ref={bubbleRef}
        data-seen-message-id={message.from === "stranger" ? message.id : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={resetSwipe}
        style={{ touchAction: "pan-y" }}
        className="max-w-[85%] cursor-grab transition-transform duration-150 active:cursor-grabbing motion-reduce:transition-none sm:max-w-[78%]"
      >
        <div
          className={`rounded-2xl px-4 py-2.5 text-[15px] font-medium leading-[1.5] tracking-[-0.005em] break-words sm:px-4.5 sm:text-[15.5px] ${
            isMe ? "bubble-me rounded-br-sm" : "bubble-stranger rounded-bl-sm"
          }`}
        >
          <QuoteBlock quoted={quoted} isMe={isMe} />
          <span className="whitespace-pre-wrap">{message.text}</span>
          {message.edited ? (
            <span className="ml-1 text-[10.5px] font-semibold opacity-70">
              edited
            </span>
          ) : null}
        </div>

        {message.from === "me" && message.seen ? (
          <span
            aria-label="Seen by stranger"
            className="mt-1 flex items-center justify-end gap-1 text-[10.5px] font-semibold text-accent-text"
          >
            <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Seen</span>
          </span>
        ) : null}

        <ReactionRow message={message} onToggleReaction={onToggleReaction} />
      </div>
    </div>
  );
});

/** Where the action bar sits, measured from the bubble it belongs to. */
interface Anchor {
  top: number;
  bottom: number;
  left: number;
  right: number;
  viewportWidth: number;
}

/** Above the bubble unless it is close enough to the header to be covered by it. */
const FLIP_BELOW_AT = 132;
const TOOLBAR_GAP = 8;

export function ChatRoomView({
  onlineCount,
  connection,
  phase,
  messages,
  partnerTyping,
  graceSeconds,
  error,
  onSendMessage,
  onMarkSeen,
  onEditMessage,
  onToggleReaction,
  onTypingChange,
  onLeave,
  onFindNew,
}: ChatRoomViewProps) {
  const [draft, setDraft] = useState("");
  const [graceLeft, setGraceLeft] = useState<number | null>(null);
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const transcriptRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, partnerTyping, phase]);

  useEffect(() => {
    const root = transcriptRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;

    const observedTargets = new Set<Element>();
    const observer = new IntersectionObserver(
      (entries) => {
        if (document.visibilityState !== "visible") return;
        for (const entry of entries) {
          if (!entry.isIntersecting || entry.intersectionRatio < 0.6) continue;
          const target = entry.target as HTMLElement;
          const messageId = target.dataset.seenMessageId;
          if (!messageId) continue;
          observer.unobserve(target);
          observedTargets.delete(target);
          onMarkSeen(messageId);
        }
      },
      { root, threshold: [0, 0.6] }
    );

    const observeNode = (node: Node) => {
      if (!(node instanceof Element)) return;
      if (node.matches("[data-seen-message-id]") && !observedTargets.has(node)) {
        observedTargets.add(node);
        observer.observe(node);
      }
      node
        .querySelectorAll("[data-seen-message-id]")
        .forEach((target) => {
          if (observedTargets.has(target)) return;
          observedTargets.add(target);
          observer.observe(target);
        });
    };

    const unobserveNode = (node: Node) => {
      if (!(node instanceof Element)) return;
      if (observedTargets.delete(node)) observer.unobserve(node);
      node.querySelectorAll("[data-seen-message-id]").forEach((target) => {
        if (observedTargets.delete(target)) observer.unobserve(target);
      });
    };

    root
      .querySelectorAll("[data-seen-message-id]")
      .forEach((target) => {
        observedTargets.add(target);
        observer.observe(target);
      });

    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        record.addedNodes.forEach(observeNode);
        record.removedNodes.forEach(unobserveNode);
      }
    });
    mutations.observe(root, { childList: true, subtree: true });

    const handleVisibility = () => {
      if (document.visibilityState !== "visible") return;
      for (const target of observedTargets) {
        observer.unobserve(target);
        observer.observe(target);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      mutations.disconnect();
      observer.disconnect();
      observedTargets.clear();
    };
  }, [onMarkSeen]);

  useEffect(() => {
    if (phase === "chatting") {
      inputRef.current?.focus();
    }
  }, [phase]);

  // The server sends the grace length once and never updates it, so the countdown
  // has to run locally. Without it the pill read "Reconnecting (10s)" for the whole
  // window and the user had no idea how long they were actually waiting.
  useEffect(() => {
    if (phase !== "partner_reconnecting" || graceSeconds === null) {
      setGraceLeft(null);
      return;
    }

    const deadline = Date.now() + graceSeconds * 1000;
    setGraceLeft(graceSeconds);

    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setGraceLeft(remaining);
      if (remaining === 0) {
        clearInterval(timer);
      }
    }, 250);

    return () => clearInterval(timer);
  }, [phase, graceSeconds]);

  // Grow the composer with its content. The old fixed rows={1} box hid anything
  // longer than one line behind an inner scrollbar.
  const resizeInput = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, []);

  useEffect(() => {
    resizeInput(inputRef.current);
  }, [draft, resizeInput]);

  // A new pairing clears the transcript, so a reply or an open action bar pointing
  // at a message that no longer exists would send a dangling id.
  useEffect(() => {
    setReplyToId(null);
    setEditingId(null);
    setActiveId(null);
    setPickerOpen(false);
  }, [phase]);

  /**
   * Follow the anchored bubble. The bar is a single fixed element in a portal, so
   * it has to be told where its bubble currently is — including while the
   * transcript scrolls underneath it.
   */
  useEffect(() => {
    if (!activeId) {
      setAnchor(null);
      return;
    }

    const el = document.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(activeId)}"]`
    );
    if (!el) {
      // The message scrolled out of the capped transcript.
      setActiveId(null);
      setPickerOpen(false);
      return;
    }

    let frame = 0;
    const measure = () => {
      frame = 0;
      const rect = el.getBoundingClientRect();
      setAnchor({
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        viewportWidth: window.innerWidth,
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };

    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(schedule)
        : null;
    observer?.observe(el);
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener("resize", schedule);
    // Capture phase, because the transcript is the element that scrolls.
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      visualViewport?.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [activeId, messages.length]);

  /** Anything outside the bar or a bubble dismisses it. */
  useEffect(() => {
    if (!activeId) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (toolbarRef.current?.contains(target)) return;
      // A bubble handles its own click, which switches or closes the bar.
      if (
        target instanceof Element &&
        target.closest("[data-message-id]") !== null
      ) {
        return;
      }
      setActiveId(null);
      setPickerOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setActiveId(null);
      setPickerOpen(false);
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeId]);

  const messageById = new Map(messages.map((msg) => [msg.id, msg]));
  const replyTarget = replyToId ? messageById.get(replyToId) : undefined;
  const editingMessage = editingId ? messageById.get(editingId) : undefined;
  const activeMessage = activeId ? messageById.get(activeId) : undefined;
  const shouldShowChatIntro =
    !messages.some((message) => message.from === "me") &&
    phase !== "partner_left";
  const visibleMessages = shouldShowChatIntro
    ? messages
    : messages.filter((message) => message.systemNotice !== "chat_started");

  const canSend =
    phase === "chatting" &&
    connection === "connected" &&
    draft.trim().length > 0 &&
    draft.length <= MAX_MESSAGE_LENGTH;

  function submitDraft() {
    if (!canSend) return;
    if (editingId) {
      const edited = onEditMessage(editingId, draft);
      if (edited) {
        setDraft("");
        setEditingId(null);
      }
      return;
    }
    const sent = onSendMessage(draft, replyToId ?? undefined);
    if (sent) {
      setDraft("");
      setReplyToId(null);
    }
  }

  // Stable identities, so passing them to the memoized bubble does not defeat the
  // memo on every keystroke in the composer.
  const handleActivate = useCallback((messageId: string) => {
    setPickerOpen(false);
    setActiveId((current) => (current === messageId ? null : messageId));
  }, []);

  const handleReply = useCallback((messageId: string) => {
    setEditingId(null);
    setReplyToId(messageId);
    setActiveId(null);
    setPickerOpen(false);
    inputRef.current?.focus();
  }, []);

  const handleEdit = useCallback(
    (messageId: string) => {
      const target = messageById.get(messageId);
      if (!target || target.from !== "me") return;
      setReplyToId(null);
      setEditingId(messageId);
      setDraft(target.text);
      setActiveId(null);
      setPickerOpen(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    },
    [messageById]
  );

  const handleToggleReaction = useCallback(
    (messageId: string, emoji: ReactionEmoji) => {
      onToggleReaction(messageId, emoji);
      setActiveId(null);
      setPickerOpen(false);
    },
    [onToggleReaction]
  );

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitDraft();
    }
  }

  function handleChange(value: string) {
    setDraft(value);
    if (phase === "chatting") {
      onTypingChange(value.trim().length > 0);
    }
  }

  const statusMeta = (() => {
    if (connection === "reconnecting") {
      return {
        dot: "bg-warn animate-pulse",
        shortLabel: "Reconnecting…",
        fullLabel: "Reconnecting…",
      };
    }
    if (phase === "partner_reconnecting") {
      const seconds =
        graceLeft ?? graceSeconds ?? RECONNECT_GRACE_MS / 1000;
      return {
        dot: "bg-warn animate-pulse",
        shortLabel: `Reconnecting (${seconds}s)`,
        fullLabel: `Stranger reconnecting… (${seconds}s)`,
      };
    }
    if (phase === "partner_left") {
      return {
        dot: "bg-idle",
        shortLabel: "Stranger left",
        fullLabel: "Stranger left the chat",
      };
    }
    return {
      dot: "online-dot bg-online",
      shortLabel: "Connected",
      fullLabel: "Connected with a stranger",
    };
  })();

  const above = anchor ? anchor.top > FLIP_BELOW_AT : true;
  const activeIsMe = activeMessage?.from === "me";

  return (
    <div className="chat-canvas relative flex h-dvh flex-col pt-[env(safe-area-inset-top)]">
      <header className="bar relative z-20 grid h-14 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-3 sm:h-16 sm:grid-cols-[1fr_auto_1fr] sm:px-7">
        <div className="flex items-center gap-2">
          <span className="font-display hidden text-[17px] font-extrabold tracking-[-0.025em] text-ink md:inline">
            MU Strangers
          </span>
        </div>

        <div
          className="pill mx-auto flex min-w-0 items-center justify-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-semibold text-ink sm:gap-2 sm:px-3.5 sm:text-[13.5px]"
          aria-live="polite"
          data-testid="chat-status"
        >
          <span className={`h-2 w-2 shrink-0 rounded-full ${statusMeta.dot}`} />
          {/* Below 360px the label leaves the header to the controls and stays in
              the accessibility tree, so the live region still announces. */}
          <span className="font-display max-[359px]:sr-only truncate sm:hidden">
            {statusMeta.shortLabel}
          </span>
          <span className="font-display hidden sm:inline">
            {statusMeta.fullLabel}
          </span>
          <span className="h-3 w-px bg-divider" aria-hidden="true" />
          <span
            className="font-mono text-[11.5px] font-semibold tabular-nums text-ink sm:text-[12px]"
            aria-label={`${onlineCount} users online`}
          >
            {onlineCount}
          </span>
          <span className="text-[11px] font-semibold text-ink-muted sm:text-[12px]">
            online
          </span>
        </div>

        <div className="flex items-center justify-end gap-1.5 text-[13px] sm:gap-3">
          <AccentPicker />
          <ThemeToggle />
          <button
            type="button"
            onClick={onLeave}
            className="min-h-[44px] cursor-pointer rounded-xl border border-danger-line bg-danger-bg px-3 text-[13px] font-semibold text-danger-ink transition-colors hover:border-danger-line-hover hover:bg-danger-bg-hover sm:min-h-[38px] sm:px-3.5"
          >
            Leave
          </button>
        </div>
      </header>

      <main
        ref={transcriptRef}
        className="relative z-10 flex-1 overflow-y-auto overscroll-y-contain px-3 py-4 sm:px-5 sm:py-6"
      >
        <div className="mx-auto flex w-full max-w-[680px] flex-col gap-3">
          {visibleMessages.map((msg) => (
            <MessageBubble
              key={msg.id}
              message={msg}
              quoted={msg.replyTo ? messageById.get(msg.replyTo) : undefined}
              onActivate={handleActivate}
              onReply={handleReply}
              onToggleReaction={handleToggleReaction}
            />
          ))}

          {partnerTyping && phase === "chatting" ? (
            <div
              className="pill mt-1 inline-flex w-fit items-center gap-2 rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold text-ink-muted"
              data-testid="typing-indicator"
            >
              <span>Stranger is typing…</span>
              <span className="inline-flex items-center gap-1" aria-hidden="true">
                <span className="typing-dot-1 h-1.5 w-1.5 rounded-full bg-typing-a" />
                <span className="typing-dot-2 h-1.5 w-1.5 rounded-full bg-typing-b" />
                <span className="typing-dot-3 h-1.5 w-1.5 rounded-full bg-typing-a" />
              </span>
            </div>
          ) : null}

          {phase === "partner_left" ? (
            <div className="mt-4 flex flex-col items-center justify-center gap-2.5 sm:flex-row sm:gap-3">
              <button
                type="button"
                onClick={onFindNew}
                className="cta font-display inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-5 py-2.5 text-[15px] font-bold transition-all sm:w-auto"
              >
                <RotateCw className="h-4 w-4" />
                <span>Find new stranger</span>
              </button>
              <button
                type="button"
                onClick={onLeave}
                className="pill min-h-[48px] w-full cursor-pointer rounded-2xl px-5 py-2.5 text-[14.5px] font-semibold text-ink transition-colors hover:bg-surface-hover sm:w-auto"
              >
                Back to home
              </button>
            </div>
          ) : null}

          <div ref={endRef} />
        </div>
      </main>

      <footer className="relative z-10 shrink-0 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:pb-5">
        <div className="mx-auto w-full max-w-[680px]">
          {error ? (
            <p
              role="alert"
              className="mx-auto mb-2.5 w-fit rounded-full border border-warn-line bg-warn-bg px-3.5 py-1 text-center text-[12.5px] font-semibold text-warn-ink"
            >
              {error.message}
            </p>
          ) : null}

          {shouldShowChatIntro ? (
            <p className="mb-2 text-center text-[11px] font-medium text-ink-faint">
              A friendly reminder: be kind and respectful to each other.
            </p>
          ) : null}

          {editingMessage ? (
            <div className="panel mb-2 flex items-center gap-2 rounded-xl px-3 py-2">
              <Pencil className="h-4 w-4 shrink-0 text-typing-a" />
              <div className="min-w-0 flex-1">
                <span className="block text-[12px] font-bold text-ink">
                  Editing message
                </span>
                <span className="line-clamp-1 break-words text-[12.5px] font-medium text-ink-muted">
                  {editingMessage.text}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setDraft("");
                }}
                aria-label="Cancel edit"
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : replyTarget ? (
            <div className="panel mb-2 flex items-start gap-2 rounded-xl px-3 py-2">
              <CornerUpLeft className="mt-0.5 h-4 w-4 shrink-0 text-typing-a" />
              <div className="min-w-0 flex-1 border-l-2 border-quote-line pl-2.5 text-[13px] leading-snug">
                <span className="block font-semibold text-ink">
                  Replying to {replyTarget.from === "me" ? "yourself" : "stranger"}
                </span>
                <span className="line-clamp-1 break-words text-ink-muted">
                  {replyTarget.text}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setReplyToId(null)}
                aria-label="Cancel reply"
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink sm:h-6 sm:w-6"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          <div className="panel flex items-end gap-2 rounded-2xl px-3.5 py-2 transition-colors focus-within:border-accent-focus sm:gap-3 sm:px-4 sm:py-2.5">
            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => handleChange(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={phase !== "chatting" || connection !== "connected"}
              placeholder={
                phase === "partner_left"
                  ? "Stranger left — start a new chat above"
                  : phase === "partner_reconnecting"
                    ? "Waiting for stranger to reconnect…"
                    : "Write a message…"
              }
              maxLength={MAX_MESSAGE_LENGTH + 50}
              aria-label="Write a message"
              className="max-h-[132px] min-h-[36px] flex-1 resize-none overflow-y-auto bg-transparent py-1.5 text-[16px] font-medium leading-[1.38] text-ink placeholder-ink-faint focus:outline-none disabled:cursor-not-allowed disabled:opacity-55 sm:text-[15.5px]"
            />

            <span
              className={`shrink-0 pb-2 font-mono text-[11.5px] font-semibold tabular-nums ${
                draft.length > MAX_MESSAGE_LENGTH
                  ? "text-counter-over"
                  : "text-ink-faint"
              }`}
            >
              {draft.length}/{MAX_MESSAGE_LENGTH}
            </span>

            <button
              type="button"
              onClick={submitDraft}
              disabled={!canSend}
              aria-label="Send message"
              className="cta flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl transition-all disabled:cursor-not-allowed sm:h-10 sm:w-10"
            >
              <ArrowUp className="h-4.5 w-4.5" strokeWidth={2.4} />
            </button>
          </div>
        </div>
      </footer>

      {/*
        One bar for the whole transcript, rendered outside the scroll container.
        The old version put a hover-revealed row above every bubble, so moving the
        cursor across a conversation made several of them fade in and out at once
        and left a gap the pointer had to cross before the row stayed open.
      */}
      {anchor && activeId && activeMessage && typeof document !== "undefined"
        ? createPortal(
            <div
              className="pointer-events-none fixed z-30 flex"
              style={{
                left: activeIsMe ? undefined : anchor.left,
                right: activeIsMe
                  ? anchor.viewportWidth - anchor.right
                  : undefined,
                top: above
                  ? anchor.top - TOOLBAR_GAP
                  : anchor.bottom + TOOLBAR_GAP,
                transform: above ? "translateY(-100%)" : undefined,
              }}
            >
              <div
                ref={toolbarRef}
                role="group"
                aria-label="Message actions"
                className="pointer-events-auto flex max-w-[calc(100vw-1.5rem)] flex-col gap-1.5"
              >
                {pickerOpen ? (
                  <div
                    role="group"
                    aria-label="Choose a reaction"
                    className="raised flex w-fit gap-1 rounded-full border border-picker-line p-1 shadow-[0_10px_24px_rgba(2,6,18,0.35)]"
                  >
                    {REACTION_EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => handleToggleReaction(activeId, emoji)}
                        aria-label={`React with ${emoji}`}
                        className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-[19px] transition-colors hover:bg-surface-hover sm:h-9 sm:w-9 sm:text-[17px]"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div
                  className={`flex items-center gap-1 ${
                    activeIsMe ? "justify-end" : "justify-start"
                  }`}
                >
                  {activeIsMe ? (
                    <button
                      type="button"
                      onClick={() => handleEdit(activeId)}
                      aria-label="Edit this message"
                      className="raised inline-flex h-11 cursor-pointer items-center gap-1 rounded-full border border-raised-line px-3 text-[13px] font-semibold text-ink-muted shadow-[0_10px_24px_rgba(2,6,18,0.35)] transition-colors hover:bg-surface-hover hover:text-ink sm:h-8 sm:px-2.5 sm:text-[12px]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Edit</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => handleReply(activeId)}
                    aria-label="Reply to this message"
                    className="raised inline-flex h-11 cursor-pointer items-center gap-1 rounded-full border border-raised-line px-3 text-[13px] font-semibold text-ink-muted shadow-[0_10px_24px_rgba(2,6,18,0.35)] transition-colors hover:bg-surface-hover hover:text-ink sm:h-8 sm:px-2.5 sm:text-[12px]"
                  >
                    <CornerUpLeft className="h-3.5 w-3.5" />
                    <span>Reply</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPickerOpen((open) => !open)}
                    aria-expanded={pickerOpen}
                    aria-label="React to this message"
                    className="raised inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-raised-line text-ink-muted shadow-[0_10px_24px_rgba(2,6,18,0.35)] transition-colors hover:bg-surface-hover hover:text-ink sm:h-8 sm:w-8"
                  >
                    <SmilePlus className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
