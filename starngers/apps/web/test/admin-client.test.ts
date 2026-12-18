import { describe, expect, it } from "vitest";
import {
  fetchAdminStats,
  formatEventLabel,
  formatUptime,
} from "../src/lib/admin-client";

describe("admin-client", () => {
  it("fetches stats with Authorization Bearer token and returns structured errors on 401", async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      expect(String(input)).toBe("https://worker.example.com/admin/stats");
      if (headers.get("Authorization") === "Bearer valid-secret") {
        return Response.json({
          online: 12,
          totalMessages: 4821,
          totalMatches: 903,
          matchesToday: 47,
          peakOnline: 38,
          uptimeSeconds: 86400,
          recentEvents: [{ ts: 1700000000000, type: "matched" }],
        });
      }
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    };

    const ok = await fetchAdminStats(
      "https://worker.example.com",
      "valid-secret",
      mockFetch
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.stats.online).toBe(12);
      expect(ok.stats.totalMessages).toBe(4821);
    }

    const bad = await fetchAdminStats(
      "https://worker.example.com",
      "wrong",
      mockFetch
    );
    expect(bad).toEqual({
      ok: false,
      status: 401,
      error: "Invalid admin token.",
    });
  });

  it("formats uptime and activity event labels clearly", () => {
    expect(formatUptime(45)).toBe("45s");
    expect(formatUptime(3665)).toBe("1h 1m");
    expect(formatUptime(90000)).toBe("1d 1h");
    expect(formatEventLabel("rate_limited")).toBe("Rate limit triggered");
    expect(formatEventLabel("message_sent")).toBe("Message relayed");
  });

  it("rejects malformed worker responses instead of exposing invalid stats", async () => {
    const mockFetch: typeof fetch = async () =>
      Response.json({
        online: 12,
        totalMessages: 4821,
        totalMatches: 903,
        matchesToday: 47,
        peakOnline: 38,
        uptimeSeconds: 86400,
        recentEvents: "not-an-array",
      });

    await expect(
      fetchAdminStats(
        "https://worker.example.com",
        "valid-secret",
        mockFetch
      )
    ).resolves.toEqual({
      ok: false,
      status: 0,
      error: "Invalid worker response.",
    });
  });
});
