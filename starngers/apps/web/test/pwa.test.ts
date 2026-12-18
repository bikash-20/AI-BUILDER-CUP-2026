import { describe, expect, it } from "vitest";
import {
  isIosPwaDevice,
  isPwaStandalone,
} from "../src/lib/pwa";

describe("PWA environment helpers", () => {
  it("recognises iPhone and iPad touch devices", () => {
    expect(
      isIosPwaDevice({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
        platform: "iPhone",
        maxTouchPoints: 5,
      })
    ).toBe(true);

    expect(
      isIosPwaDevice({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
        platform: "MacIntel",
        maxTouchPoints: 5,
      })
    ).toBe(true);

    expect(
      isIosPwaDevice({
        userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
        platform: "Linux x86_64",
        maxTouchPoints: 0,
      })
    ).toBe(false);
  });

  it("detects both standalone display modes", () => {
    expect(isPwaStandalone(true, false)).toBe(true);
    expect(isPwaStandalone(false, true)).toBe(true);
    expect(isPwaStandalone(false, false)).toBe(false);
  });
});
