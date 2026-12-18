"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import {
  getFallbackLink,
  type FallbackLink,
} from "@/lib/fallback-link";

export function FallbackLinkBanner() {
  const [fallback, setFallback] = useState<FallbackLink | null>(null);

  useEffect(() => {
    setFallback(getFallbackLink(window.location.hostname));
  }, []);

  if (!fallback) return null;

  return (
    <aside
      role="status"
      aria-live="polite"
      className="panel fixed top-[calc(env(safe-area-inset-top)+4.5rem)] right-3 z-40 w-[calc(100%-1.5rem)] max-w-[360px] rounded-2xl p-4 sm:right-5 sm:w-[360px]"
    >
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
