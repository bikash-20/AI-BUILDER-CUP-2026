"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChatSessionClient, type ChatSnapshot } from "@/lib/chat-session";
import type { ReactionEmoji } from "@strangers/protocol";
import { LandingView } from "@/components/chat/landing-view";
import { MatchingView } from "@/components/chat/matching-view";
import { ChatRoomView } from "@/components/chat/chat-room-view";
import { FallbackLinkBanner } from "@/components/fallback-link-banner";
import { PwaInstallBanner } from "@/components/pwa-install-banner";

function resolveWsUrl(): string {
  const configured = process.env.NEXT_PUBLIC_WS_URL;
  if (configured && configured.trim().length > 0) {
    return configured.trim();
  }
  if (typeof window !== "undefined") {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.host}/ws`;
  }
  return "ws://localhost:8787/ws";
}

const INITIAL_SNAPSHOT: ChatSnapshot = {
  connection: "connecting",
  phase: "landing",
  onlineCount: 0,
  messages: [],
  partnerTyping: false,
  graceSeconds: null,
  error: null,
  reconnectAttempt: 0,
};

export function ChatApp() {
  const clientRef = useRef<ChatSessionClient | null>(null);
  const [snapshot, setSnapshot] = useState<ChatSnapshot>(INITIAL_SNAPSHOT);

  useEffect(() => {
    const client = new ChatSessionClient({ url: resolveWsUrl() });
    clientRef.current = client;
    const unsubscribe = client.subscribe((next) => {
      setSnapshot(next);
    });
    client.connect();

    // A backgrounded tab has its sockets frozen, and a mobile network handoff can
    // leave one that looks OPEN but delivers nothing. On wake, ask the client to
    // re-establish rather than waiting for a heartbeat that may never fire.
    const reconnectIfNeeded = () => client.checkConnection();

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        reconnectIfNeeded();
      }
    };

    const handleOnline = () => reconnectIfNeeded();

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("online", handleOnline);
    window.addEventListener("pageshow", reconnectIfNeeded);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("pageshow", reconnectIfNeeded);
      unsubscribe();
      client.disconnect();
      clientRef.current = null;
    };
  }, []);

  // The room view memoizes its bubbles, so these have to keep a stable identity
  // across renders or every keystroke re-renders the whole transcript.
  const sendMessage = useCallback(
    (text: string, replyTo?: string) =>
      clientRef.current?.sendMessage(text, replyTo) ?? false,
    []
  );
  const markMessageSeen = useCallback(
    (messageId: string) => clientRef.current?.markMessageSeen(messageId),
    []
  );
  const toggleReaction = useCallback(
    (messageId: string, emoji: ReactionEmoji) =>
      clientRef.current?.toggleReaction(messageId, emoji),
    []
  );
  const editMessage = useCallback(
    (messageId: string, text: string) =>
      clientRef.current?.editMessage(messageId, text) ?? false,
    []
  );

  if (snapshot.phase === "landing") {
    return (
      <>
        <LandingView
          onlineCount={snapshot.onlineCount}
          connection={snapshot.connection}
          errorMessage={snapshot.error?.message ?? null}
          onStartChat={() => clientRef.current?.startChat()}
        />
        <PwaInstallBanner visible />
        <FallbackLinkBanner />
      </>
    );
  }

  if (snapshot.phase === "queued") {
    return (
      <>
        <MatchingView
          onlineCount={snapshot.onlineCount}
          connection={snapshot.connection}
          onCancel={() => clientRef.current?.leaveChat()}
        />
        <PwaInstallBanner visible={false} />
        <FallbackLinkBanner />
      </>
    );
  }

  return (
    <>
      <ChatRoomView
        onlineCount={snapshot.onlineCount}
        connection={snapshot.connection}
        phase={snapshot.phase}
        messages={snapshot.messages}
        partnerTyping={snapshot.partnerTyping}
        graceSeconds={snapshot.graceSeconds}
        error={snapshot.error}
        onSendMessage={sendMessage}
        onMarkSeen={markMessageSeen}
        onEditMessage={editMessage}
        onToggleReaction={toggleReaction}
        onTypingChange={(isTyping) => clientRef.current?.setTyping(isTyping)}
        onLeave={() => clientRef.current?.leaveChat()}
        onFindNew={() => clientRef.current?.startChat()}
      />
      <PwaInstallBanner visible={false} />
      <FallbackLinkBanner />
    </>
  );
}
