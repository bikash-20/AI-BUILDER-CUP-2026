import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_THEME,
  THEME_STORAGE_KEY,
  applyTheme,
  nextTheme,
  parseTheme,
  storeTheme,
  toggleTheme,
} from "../src/lib/theme";

/**
 * The theme module is the only place that decides which palette the page uses, so
 * the invariants worth pinning are: an unrecognised stored value must never win,
 * toggling must land on the opposite of what is actually on the document, and a
 * blocked localStorage must not take the page down with it.
 */
function installDom(theme: string | null) {
  const attrs = new Map<string, string>();
  if (theme !== null) attrs.set("data-theme", theme);

  // A real DOMStringMap, not a getter that builds a fresh object: `el.dataset.theme
  // = x` reads `dataset` first, so a factory getter would swallow every write.
  const dataset = {
    get theme(): string | undefined {
      return attrs.get("data-theme");
    },
    set theme(value: string | undefined) {
      if (value === undefined) {
        attrs.delete("data-theme");
      } else {
        attrs.set("data-theme", value);
      }
    },
  };
  const meta = { setAttribute: vi.fn() };

  vi.stubGlobal("document", {
    documentElement: { dataset },
    querySelector: vi.fn(() => meta),
  });
  vi.stubGlobal("window", { localStorage: makeStorage() });

  return { meta, attrs };
}

function makeStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    values,
  };
}

describe("parseTheme", () => {
  it("accepts the two real themes", () => {
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme("light")).toBe("light");
  });

  it("rejects anything else, including values that merely look close", () => {
    expect(parseTheme("DARK")).toBeNull();
    expect(parseTheme("Dark")).toBeNull();
    expect(parseTheme(" dark")).toBeNull();
    expect(parseTheme("sepia")).toBeNull();
    expect(parseTheme("")).toBeNull();
    expect(parseTheme(null)).toBeNull();
    expect(parseTheme(undefined)).toBeNull();
  });
});

describe("nextTheme", () => {
  it("flips to the opposite theme", () => {
    expect(nextTheme("dark")).toBe("light");
    expect(nextTheme("light")).toBe("dark");
  });

  it("treats a missing or corrupt theme as dark, so the first click goes light", () => {
    expect(nextTheme(null)).toBe("light");
    expect(nextTheme(undefined)).toBe("light");
    expect(nextTheme("nonsense")).toBe("light");
  });
});

describe("applyTheme", () => {
  it("writes the attribute and repaints the browser chrome", () => {
    const { attrs, meta } = installDom(null);

    applyTheme("light");
    expect(attrs.get("data-theme")).toBe("light");
    expect(meta.setAttribute).toHaveBeenCalledWith("content", "#eef3fb");

    applyTheme("dark");
    expect(attrs.get("data-theme")).toBe("dark");
    expect(meta.setAttribute).toHaveBeenCalledWith("content", "#0b1220");
  });

  it("survives a document with no theme-color meta tag", () => {
    installDom(null);
    vi.stubGlobal("document", {
      documentElement: { dataset: {} },
      querySelector: vi.fn(() => null),
    });

    expect(() => applyTheme("light")).not.toThrow();
  });
});

describe("toggleTheme", () => {
  it("flips from the theme on the document, not from anything cached", () => {
    const { attrs } = installDom("light");

    expect(toggleTheme()).toBe("dark");
    expect(attrs.get("data-theme")).toBe("dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");

    expect(toggleTheme()).toBe("light");
    expect(attrs.get("data-theme")).toBe("light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("lands on light when the document has no theme yet", () => {
    const { attrs } = installDom(null);

    expect(toggleTheme()).toBe("light");
    expect(attrs.get("data-theme")).toBe("light");
  });

  it("still switches the page when the preference cannot be persisted", () => {
    const { attrs } = installDom("dark");
    vi.stubGlobal("window", {
      localStorage: {
        setItem: () => {
          throw new Error("quota");
        },
      },
    });

    expect(toggleTheme()).toBe("light");
    expect(attrs.get("data-theme")).toBe("light");
  });
});

describe("storeTheme", () => {
  it("round-trips through the same key the pre-paint script reads", () => {
    installDom(null);

    storeTheme("light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("does not throw when storage is unavailable", () => {
    installDom(null);
    vi.stubGlobal("window", {
      localStorage: {
        setItem: () => {
          throw new Error("quota");
        },
      },
    });
    expect(() => storeTheme("light")).not.toThrow();
  });
});

describe("DEFAULT_THEME", () => {
  it("is light, matching the data-theme the server ships", () => {
    // The pre-paint script in layout.tsx falls back to this same value, so a
    // first-time visitor and a visitor whose storage is blocked see one theme.
    expect(DEFAULT_THEME).toBe("light");
  });
});
