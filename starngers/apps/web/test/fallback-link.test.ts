import { describe, expect, it } from "vitest";
import {
  FALLBACK_WORKER_URL,
  shouldShowFallbackLink,
} from "../src/lib/fallback-link";

describe("fallback link", () => {
  it("shows only on the original account host", () => {
    expect(
      shouldShowFallbackLink("mu-strangers.bikashpubg678.workers.dev")
    ).toBe(true);
    expect(
      shouldShowFallbackLink("mu-strangers.bikashtalukder040.workers.dev")
    ).toBe(false);
    expect(shouldShowFallbackLink("localhost")).toBe(false);
  });

  it("points to the second account Worker", () => {
    expect(FALLBACK_WORKER_URL).toBe(
      "https://mu-strangers.bikashtalukder040.workers.dev"
    );
  });
});
