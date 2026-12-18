export type Theme = "dark" | "light";

export const THEME_STORAGE_KEY = "mu_strangers_theme";
export const DEFAULT_THEME: Theme = "light";

const THEME_COLORS: Record<Theme, string> = {
  dark: "#0b1220",
  light: "#eef3fb",
};

/** Narrows whatever came out of storage; anything unrecognised falls back. */
export function parseTheme(raw: string | null | undefined): Theme | null {
  return raw === "dark" || raw === "light" ? raw : null;
}

export function nextTheme(current: string | null | undefined): Theme {
  return parseTheme(current) === "light" ? "dark" : "light";
}

function metaThemeColor(): Element | null {
  return document.querySelector('meta[name="theme-color"]');
}

/**
 * Writes the theme onto <html> so the CSS can pick the matching token block, and
 * repaints the browser chrome. The attribute is the single source of truth: the
 * toggle reads it back rather than keeping its own copy in React state, which is
 * what lets the button render identically on the server and the client.
 */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  metaThemeColor()?.setAttribute("content", THEME_COLORS[theme]);
}

export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // The choice still applies for this tab; it just will not survive a reload.
  }
}

export function toggleTheme(): Theme {
  const next = nextTheme(document.documentElement.dataset.theme);
  applyTheme(next);
  storeTheme(next);
  return next;
}
