import type { ActivityEventType, AdminStats } from "@strangers/protocol";

export type FetchAdminStatsResult =
  | { ok: true; stats: AdminStats }
  | { ok: false; status: number; error: string };

export async function fetchAdminStats(
  baseUrl: string,
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<FetchAdminStatsResult> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  // Without a deadline a stalled request keeps the poller occupied forever, and the
  // next 5s tick stacks another one on top of it.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetchImpl(`${normalizedBase}/admin/stats`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: controller.signal,
    });

    if (response.status === 401) {
      return { ok: false, status: 401, error: "Invalid admin token." };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `Request failed with status ${response.status}.`,
      };
    }

    const stats = (await response.json()) as AdminStats;
    return { ok: true, stats };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Unable to reach worker endpoint.",
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function formatUptime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe < 60) return `${safe}s`;

  const days = Math.floor(safe / 86_400);
  const hours = Math.floor((safe % 86_400) / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${safe % 60}s`;
}

export function formatEventTime(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function formatEventLabel(type: ActivityEventType): string {
  switch (type) {
    case "user_joined":
      return "Session connected";
    case "user_left":
      return "Session disconnected";
    case "matched":
      return "Pair matched";
    case "partner_left":
      return "Match ended";
    case "message_sent":
      return "Message relayed";
    case "rate_limited":
      return "Rate limit triggered";
  }
}
