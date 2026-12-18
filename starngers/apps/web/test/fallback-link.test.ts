import { describe, expect, it } from "vitest";
import {
  getFallbackLink,
} from "../src/lib/fallback-link";

describe("fallback link", () => {
  it("points from each account host to the other account", () => {
    expect(
      getFallbackLink("mu-strangers.bikashpubg678.workers.dev")
    ).toEqual({
      url: "https://mu-strangers.bikashtalukder040.workers.dev",
      label: "Open live backup",
    });
    expect(
      getFallbackLink("mu-strangers.bikashtalukder040.workers.dev")
    ).toEqual({
      url: "https://mu-strangers.bikashpubg678.workers.dev",
      label: "Open original live link",
    });
  });

  it("does not show a fallback on local or unrelated hosts", () => {
    expect(getFallbackLink("localhost")).toBeNull();
    expect(getFallbackLink("example.com")).toBeNull();
  });
});
