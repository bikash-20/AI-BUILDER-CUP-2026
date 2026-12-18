"use client";

import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { isIosPwaDevice, isPwaStandalone } from "@/lib/pwa";

const DISMISSED_KEY = "mu_strangers_pwa_banner_dismissed";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

interface PwaInstallBannerProps {
  visible: boolean;
}

export function PwaInstallBanner({ visible }: PwaInstallBannerProps) {
  const [promptEvent, setPromptEvent] =
    useState<InstallPromptEvent | null>(null);
  const [show, setShow] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    try {
      setDismissed(sessionStorage.getItem(DISMISSED_KEY) === "1");
    } catch (error) {
      console.warn("PWA banner dismissal storage is unavailable", error);
    }

    const standalone = isPwaStandalone(
      window.matchMedia("(display-mode: standalone)").matches,
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    );
    if (standalone) return;

    const ios = isIosPwaDevice({
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      maxTouchPoints: navigator.maxTouchPoints,
    });
    if (ios) setShow(true);

    const handlePrompt = (event: Event) => {
      event.preventDefault();
      setPromptEvent(event as InstallPromptEvent);
      setShow(true);
    };

    window.addEventListener("beforeinstallprompt", handlePrompt);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        .catch((error) =>
          console.warn("PWA service worker registration failed", error)
        );
    }

    return () =>
      window.removeEventListener("beforeinstallprompt", handlePrompt);
  }, []);

  function dismiss() {
    setShow(false);
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISSED_KEY, "1");
    } catch (error) {
      console.warn("PWA banner dismissal storage is unavailable", error);
    }
  }

  async function install() {
    if (!promptEvent) {
      dismiss();
      return;
    }

    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === "accepted") {
        dismiss();
      } else {
        setPromptEvent(null);
        setShow(false);
      }
    } catch (error) {
      console.warn("PWA install prompt failed", error);
      setPromptEvent(null);
      setShow(false);
    }
  }

  if (!visible || dismissed || !show) return null;

  const isIos = isIosPwaDevice({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });

  return (
    <div
      role="status"
      aria-live="polite"
      className="panel fixed right-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-3 z-50 mx-auto flex max-w-md items-center gap-3 rounded-2xl p-3 shadow-[0_20px_60px_rgba(2,6,18,0.55)] sm:right-5 sm:left-auto sm:w-[390px]"
    >
      <BrandMark size="sm" />
      <div className="min-w-0 flex-1">
        <p className="font-display text-[14px] font-bold text-ink">
          Install MU Strangers
        </p>
        <p className="mt-0.5 text-[12px] font-medium leading-snug text-ink-muted">
          {isIos
            ? "Tap Share, then Add to Home Screen."
            : "Add the chat to your home screen for quick access."}
        </p>
      </div>

      {promptEvent ? (
        <button
          type="button"
          onClick={() => void install()}
          className="cta flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[12.5px] font-bold"
        >
          <Download className="h-3.5 w-3.5" />
          Install
        </button>
      ) : null}

      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss install banner"
        className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
