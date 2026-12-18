"use client";

import { Moon, Sun } from "lucide-react";
import { toggleTheme } from "@/lib/theme";

interface ThemeToggleProps {
  className?: string;
}

/**
 * Deliberately stateless. Both icons are always in the DOM and CSS shows the one
 * for the *other* theme, so the markup the server sends matches what the client
 * renders and there is no hydration mismatch to suppress. The click handler is
 * the only thing that reads or writes the theme.
 */
export function ThemeToggle({ className = "" }: ThemeToggleProps) {
  return (
    <button
      type="button"
      onClick={() => toggleTheme()}
      aria-label="Switch between dark and light theme"
      title="Switch theme"
      className={`pill flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-surface-hover sm:h-9 sm:w-9 ${className}`}
    >
      <Sun className="theme-icon-dark h-4 w-4 text-ink-muted" />
      <Moon className="theme-icon-light h-4 w-4 text-ink-muted" />
    </button>
  );
}
