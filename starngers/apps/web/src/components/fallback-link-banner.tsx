"use client";

import { useEffect, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import {
  FALLBACK_BANNER_STORAGE_KEY,
  getFallbackLink,
  shouldShowFallbackBanner,
  type FallbackLink,
} from "@/lib/fallback-link";

export function FallbackLinkBanner() {
  const [fallback, setFallback] = useState<FallbackLink | null>(null);

  useEffect(() => {
    let dismissed = false;
    try {
      dismissed =
        window.localStorage.getItem(FALLBACK_BANNER_STORAGE_KEY) === "1";
    } catch (error) {
      console.warn("Could not read the fallback banner dismissal state.", error);
    }

    const hostname = window.location.hostname;
    if (!shouldShowFallbackBanner(hostname, dismissed)) {
      return;
    }

    setFallback(getFallbackLink(hostname));
  }, []);

  function dismiss() {
    try {
      window.localStorage.setItem(FALLBACK_BANNER_STORAGE_KEY, "1");
    } catch (error) {
      console.warn("Could not save the fallback banner dismissal state.", error);
    }
    setFallback(null);
  }

  if (!fallback) return null;

  return (
    <aside
      role="status"
      aria-live="polite"
      className="panel fixed top-[calc(env(safe-area-inset-top)+4.5rem)] right-3 z-40 w-[calc(100%-1.5rem)] max-w-[360px] rounded-2xl p-4 sm:right-5 sm:w-[360px]"
    >
      <button
        type="button"
        onClick={dismiss}
        aria-label="Remove alternate live link banner"
        className="absolute top-2 right-2 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
      >
        <X className="h-4 w-4" />
      </button>
      <p className="font-display text-[14px] font-extrabold text-ink">
        Alternate live link
      </p>
      <p className="mt-1 text-[12.5px] font-medium leading-relaxed text-ink-muted">
        If this account is temporarily limited, continue on the alternate live
        link.
      </p>
      <a
        href={fallback.url}
        target="_blank"
        rel="noopener noreferrer"
        className="cta font-display mt-3 inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2 text-[13.5px] font-bold transition-all"
      >
        <span>{fallback.label}</span>
        <ExternalLink className="h-3.5 w-3.5" />
      </a>
    </aside>
  );
}
