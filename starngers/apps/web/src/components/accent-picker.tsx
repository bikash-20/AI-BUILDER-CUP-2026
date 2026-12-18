"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Palette } from "lucide-react";
import {
  ACCENTS,
  ACCENT_LABELS,
  DEFAULT_ACCENT,
  parseAccent,
  setAccent,
  type Accent,
} from "@/lib/accent";

/**
 * The swatch colours are fixed values, not tokens: a picker whose swatches follow
 * the accent would show three identical dots.
 */
const SWATCH_CLASS: Record<Accent, string> = {
  blue: "bg-[#2f5bea]",
  chocolate: "bg-[#7b4a2d]",
  pink: "bg-[#e64980]",
};

interface AccentPickerProps {
  className?: string;
}

/**
 * A single trigger rather than three inline swatches: the chat header already
 * carries the brand, the status pill, the theme toggle and Leave, and at 320px
 * three more 44px targets do not fit beside them.
 *
 * The dot on the trigger and the ring on the active swatch are both drawn by CSS
 * from the data-accent attribute the pre-paint script wrote, so they are correct
 * before hydration. Only aria-pressed waits for React, because it has to be a real
 * attribute and the server cannot know the stored value.
 */
export function AccentPicker({ className = "" }: AccentPickerProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<Accent | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActive(
      parseAccent(document.documentElement.dataset.accent) ?? DEFAULT_ACCENT
    );
  }, []);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    // Capture phase, so the transcript's own scrolling closes this too — an
    // anchored popover left behind by a scroll looks like a stray panel.
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", close, true);

    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", close, true);
    };
  }, [open, close]);

  function choose(accent: Accent) {
    setAccent(accent);
    setActive(accent);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className={`relative shrink-0 ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Accent colour"
        title="Accent colour"
        className="pill flex h-11 w-11 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-surface-hover sm:h-9 sm:w-9"
      >
        <Palette className="h-4 w-4 text-ink-muted" />
        <span
          className="absolute h-2 w-2 translate-x-1.5 translate-y-1.5 rounded-full ring-2 ring-[var(--canvas-raised)]"
          style={{ backgroundColor: "var(--accent)" }}
          aria-hidden="true"
        />
      </button>

      {open ? (
        <div
          role="menu"
          aria-label="Accent colour"
          className="raised absolute top-full right-0 z-30 mt-2 flex w-44 flex-col gap-0.5 rounded-2xl border border-raised-line p-1.5 shadow-[0_18px_40px_rgba(2,6,18,0.45)]"
        >
          {ACCENTS.map((accent) => (
            <button
              key={accent}
              type="button"
              role="menuitemradio"
              aria-checked={active === accent}
              onClick={() => choose(accent)}
              className={`swatch-${accent} flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl px-2.5 text-left text-[14px] font-semibold text-ink transition-colors hover:bg-surface-hover`}
            >
              <span
                className={`h-4 w-4 shrink-0 rounded-full ${SWATCH_CLASS[accent]}`}
                aria-hidden="true"
              />
              <span>{ACCENT_LABELS[accent]}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
