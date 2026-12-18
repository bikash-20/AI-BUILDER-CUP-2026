export type Accent = "blue" | "chocolate" | "pink";

export const ACCENT_STORAGE_KEY = "mu_strangers_accent";
export const DEFAULT_ACCENT: Accent = "chocolate";

export const ACCENTS: readonly Accent[] = ["blue", "chocolate", "pink"];

export const ACCENT_LABELS: Record<Accent, string> = {
  blue: "Blue",
  chocolate: "Chocolate",
  pink: "Pink",
};

/** Narrows whatever came out of storage; anything unrecognised falls back. */
export function parseAccent(raw: string | null | undefined): Accent | null {
  return raw === "blue" || raw === "chocolate" || raw === "pink" ? raw : null;
}

/**
 * Writes the accent onto <html> so the CSS can pick the matching token block. The
 * attribute is the single source of truth: the picker reads it back rather than
 * keeping its own copy in React state, which is what lets the swatches render
 * identically on the server and the client.
 */
export function applyAccent(accent: Accent): void {
  document.documentElement.dataset.accent = accent;
}

export function storeAccent(accent: Accent): void {
  try {
    window.localStorage.setItem(ACCENT_STORAGE_KEY, accent);
  } catch {
    // The choice still applies for this tab; it just will not survive a reload.
  }
}

export function setAccent(accent: Accent): Accent {
  applyAccent(accent);
  storeAccent(accent);
  return accent;
}
