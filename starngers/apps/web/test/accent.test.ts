import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCENT_STORAGE_KEY,
  DEFAULT_ACCENT,
  applyAccent,
  parseAccent,
  setAccent,
} from "../src/lib/accent";

describe("accent preferences", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accepts only supported accents", () => {
    expect(parseAccent("blue")).toBe("blue");
    expect(parseAccent("chocolate")).toBe("chocolate");
    expect(parseAccent("pink")).toBe("pink");
    expect(parseAccent("green")).toBeNull();
    expect(parseAccent(null)).toBeNull();
  });

  it("uses chocolate as the default accent", () => {
    expect(DEFAULT_ACCENT).toBe("chocolate");
  });

  it("applies and persists the selected accent", () => {
    const values = new Map<string, string>();
    const dataset: Record<string, string> = {};

    vi.stubGlobal("document", {
      documentElement: { dataset },
    });
    vi.stubGlobal("window", {
      localStorage: {
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });

    applyAccent("chocolate");
    expect(dataset.accent).toBe("chocolate");

    expect(setAccent("pink")).toBe("pink");
    expect(dataset.accent).toBe("pink");
    expect(values.get(ACCENT_STORAGE_KEY)).toBe("pink");
  });
});
