"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityEventType, AdminStats } from "@strangers/protocol";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import {
  fetchAdminStats,
  formatEventLabel,
  formatEventTime,
  formatUptime,
} from "@/lib/admin-client";

const TOKEN_STORAGE_KEY = "mu_strangers_admin_token";
const POLL_INTERVAL_MS = 5_000;

function resolveAdminBaseUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_ADMIN_API_URL;
  if (explicit && explicit.trim().length > 0) {
    return explicit.trim().replace(/\/+$/, "");
  }
  const wsUrl = process.env.NEXT_PUBLIC_WS_URL;
  if (wsUrl && wsUrl.trim().length > 0) {
    try {
      const parsed = new URL(wsUrl.trim());
      parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
      parsed.pathname = "";
      parsed.search = "";
      return parsed.toString().replace(/\/+$/, "");
    } catch {
      // fallback below
    }
  }
  if (typeof window !== "undefined") {
    return window.location.origin;
  }
  return "http://localhost:8787";
}

function eventPillClass(type: ActivityEventType): string {
  switch (type) {
    case "matched":
      return "border-accent-line bg-accent-bg text-accent-text";
    case "user_joined":
      return "border-online-line bg-online-bg text-online-text";
    case "rate_limited":
      return "border-warn-line bg-warn-bg text-warn-ink";
    case "message_sent":
    case "user_left":
    case "partner_left":
      return "border-neutral-line bg-neutral-bg text-neutral-text";
  }
}

export function AdminDashboard() {
  const [token, setToken] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const inFlight = useRef(false);

  const loadStats = useCallback(async (activeToken: string) => {
    // The interval fires every 5s regardless of whether the last request finished.
    // On a slow link that stacked concurrent polls, each one re-rendering on arrival.
    if (inFlight.current) return false;
    inFlight.current = true;
    try {
      const result = await fetchAdminStats(resolveAdminBaseUrl(), activeToken);
      if (result.ok) {
        setStats(result.stats);
        setFetchError(null);
        setAuthError(null);
        return true;
      }
      if (result.status === 401) {
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken(null);
        setStats(null);
        setAuthError(result.error);
        return false;
      }
      setFetchError(result.error);
      return false;
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    const saved = sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (saved) {
      setToken(saved);
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!token) return;

    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      await loadStats(token);
    };

    void poll();
    const timer = setInterval(() => {
      void poll();
    }, POLL_INTERVAL_MS);

    // A hidden tab doesn't need live telemetry, and browsers throttle background
    // timers anyway, which made the poll interval drift unpredictably.
    const handleVisibility = () => {
      if (document.visibilityState === "visible" && !cancelled) {
        void poll();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [token, loadStats]);

  async function handleUnlock(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setAuthError("Enter an admin token.");
      return;
    }
    setLoading(true);
    setAuthError(null);
    const result = await fetchAdminStats(resolveAdminBaseUrl(), trimmed);
    setLoading(false);

    if (result.ok) {
      sessionStorage.setItem(TOKEN_STORAGE_KEY, trimmed);
      setToken(trimmed);
      setTokenInput("");
      setStats(result.stats);
      setFetchError(null);
    } else {
      setAuthError(result.error);
    }
  }

  function handleSignOut() {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setStats(null);
    setFetchError(null);
    setAuthError(null);
  }

  if (!hydrated) {
    return <div className="chat-canvas min-h-dvh" />;
  }

  if (!token) {
    return (
      <div className="chat-canvas relative flex min-h-dvh flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <header className="bar relative z-10 flex h-14 items-center justify-between px-4 sm:h-16 sm:px-8">
          <div className="flex items-center gap-2.5">
            <Link
              href="/"
              className="font-display text-[17px] font-extrabold tracking-[-0.025em] text-ink"
            >
              MU Strangers
            </Link>
            <span className="text-divider">/</span>
            <span className="font-display text-[14.5px] font-bold text-ink">
              Admin
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <ThemeToggle />
            <Link
              href="/"
              className="pill inline-flex min-h-[38px] items-center rounded-xl px-3.5 text-[13px] font-semibold text-ink transition-colors hover:bg-surface-hover"
            >
              Back to Chat
            </Link>
          </div>
        </header>

        <main className="relative z-10 flex flex-1 items-center justify-center px-4 pb-12 pt-6">
          <form
            onSubmit={handleUnlock}
            className="panel w-full max-w-sm rounded-[28px] p-6 sm:p-7"
          >
            <div className="mb-5">
              <BrandMark size="sm" />
            </div>

            <h1 className="font-display text-[22px] font-extrabold tracking-[-0.02em] text-ink">
              Admin Access
            </h1>
            <p className="mt-1.5 text-[13.5px] font-medium text-ink-muted">
              Enter your Bearer token to inspect live aggregate telemetry.
            </p>

            <label
              htmlFor="admin-token-input"
              className="mt-5 block text-[11.5px] font-bold uppercase tracking-[0.07em] text-ink-faint"
            >
              Admin Token
            </label>
            <input
              id="admin-token-input"
              type="password"
              autoComplete="off"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Paste ADMIN_TOKEN…"
              className="mt-2 min-h-[46px] w-full rounded-xl border border-line bg-input px-3.5 py-2.5 font-mono text-[16px] text-ink placeholder-ink-faint focus:border-accent-focus focus:outline-none sm:text-[14px]"
            />

            {authError ? (
              <p
                role="alert"
                className="mt-3 rounded-lg border border-danger-line bg-danger-bg px-3 py-1.5 text-[13px] font-semibold text-danger-ink"
              >
                {authError}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={loading}
              className="cta font-display mt-5 min-h-[48px] w-full cursor-pointer rounded-xl px-4 py-2.5 text-[15.5px] font-bold transition-all disabled:cursor-not-allowed"
            >
              {loading ? "Verifying…" : "Unlock Dashboard"}
            </button>

            <p className="mt-4 text-[12px] font-medium text-ink-faint">
              Aggregate metrics only — message content is never stored or exposed.
            </p>
          </form>
        </main>
      </div>
    );
  }

  return (
    <div className="chat-canvas relative flex min-h-dvh flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <header className="bar relative z-10 flex h-14 items-center justify-between px-3.5 sm:h-16 sm:px-8">
        <div className="flex items-center gap-2 sm:gap-2.5">
          <Link
            href="/"
            className="font-display text-[17px] font-extrabold tracking-[-0.025em] text-ink"
          >
            MU Strangers
          </Link>
          <span className="text-divider">/</span>
          <span className="font-display text-[14.5px] font-bold text-ink">
            Admin
          </span>
        </div>

        <div className="flex items-center gap-2 text-[13px] sm:gap-3">
          <div className="pill hidden items-center gap-2 rounded-full px-3 py-1 text-ink sm:flex">
            <span className="online-dot h-2 w-2 rounded-full bg-online" />
            <span className="text-[12.5px] font-semibold">
              Live &middot; 5s polling
            </span>
          </div>

          <ThemeToggle />

          <button
            type="button"
            onClick={() => void loadStats(token)}
            className="pill min-h-[38px] cursor-pointer rounded-xl px-3 text-[12.5px] font-semibold text-ink transition-colors hover:bg-surface-hover sm:text-[13px]"
          >
            Refresh
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex min-h-[38px] cursor-pointer items-center px-1 text-[12.5px] font-semibold text-ink-muted transition-colors hover:text-ink sm:text-[13px]"
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-5xl flex-1 px-3.5 py-5 sm:px-8 sm:py-8">
        {fetchError ? (
          <div
            role="alert"
            className="mb-4 rounded-2xl border border-warn-line bg-warn-bg px-4 py-3 text-[13px] font-semibold text-warn-ink"
          >
            {fetchError}
          </div>
        ) : null}

        <section
          aria-label="Key metrics"
          className="panel grid grid-cols-2 divide-x divide-y divide-divider overflow-hidden rounded-2xl sm:grid-cols-5 sm:divide-y-0"
        >
          <div className="px-4 py-4 sm:px-5 sm:py-5">
            <p className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-ink-faint sm:text-[11px]">
              Online Now
            </p>
            <div className="mt-2 flex items-center gap-2">
              <span
                className="font-mono text-[26px] font-semibold leading-none tabular-nums text-ink sm:text-[28px]"
                data-testid="stat-online"
              >
                {stats ? stats.online.toLocaleString() : "—"}
              </span>
              <span className="online-dot h-2.5 w-2.5 rounded-full bg-online" />
            </div>
          </div>

          <div className="px-4 py-4 sm:px-5 sm:py-5">
            <p className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-ink-faint sm:text-[11px]">
              Total Messages
            </p>
            <p
              className="mt-2 font-mono text-[26px] font-semibold leading-none tabular-nums text-ink sm:text-[28px]"
              data-testid="stat-messages"
            >
              {stats ? stats.totalMessages.toLocaleString() : "—"}
            </p>
          </div>

          <div className="px-4 py-4 sm:px-5 sm:py-5">
            <p className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-ink-faint sm:text-[11px]">
              Matches Today
            </p>
            <p
              className="mt-2 font-mono text-[26px] font-semibold leading-none tabular-nums text-ink sm:text-[28px]"
              data-testid="stat-matches-today"
            >
              {stats ? stats.matchesToday.toLocaleString() : "—"}
            </p>
            <p className="mt-1.5 text-[11.5px] font-medium text-ink-faint">
              {stats ? `${stats.totalMatches.toLocaleString()} all-time` : ""}
            </p>
          </div>

          <div className="px-4 py-4 sm:px-5 sm:py-5">
            <p className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-ink-faint sm:text-[11px]">
              Peak Online
            </p>
            <p
              className="mt-2 font-mono text-[26px] font-semibold leading-none tabular-nums text-ink sm:text-[28px]"
              data-testid="stat-peak"
            >
              {stats ? stats.peakOnline.toLocaleString() : "—"}
            </p>
          </div>

          <div className="col-span-2 px-4 py-4 sm:col-span-1 sm:px-5 sm:py-5">
            <p className="text-[10.5px] font-bold uppercase tracking-[0.07em] text-ink-faint sm:text-[11px]">
              Uptime
            </p>
            <p
              className="mt-2 font-mono text-[26px] font-semibold leading-none tabular-nums text-ink sm:text-[28px]"
              data-testid="stat-uptime"
            >
              {stats ? formatUptime(stats.uptimeSeconds) : "—"}
            </p>
          </div>
        </section>

        <section
          aria-label="Recent activity"
          className="panel mt-5 overflow-hidden rounded-2xl sm:mt-6"
        >
          <div className="flex items-center justify-between border-b border-divider px-4 py-3.5 sm:px-5 sm:py-4">
            <h2 className="font-display text-[15.5px] font-bold tracking-[-0.015em] text-ink sm:text-[16px]">
              Recent Activity
            </h2>
            <span className="text-[11.5px] font-semibold text-ink-faint sm:text-[12.5px]">
              Last 100 events &middot; Content-free
            </span>
          </div>

          {!stats || stats.recentEvents.length === 0 ? (
            <div className="px-5 py-10 text-center text-[13.5px] font-medium text-ink-faint">
              No system events recorded yet.
            </div>
          ) : (
            <ul className="max-h-[448px] divide-y divide-divider overflow-y-auto">
              {stats.recentEvents.map((ev, index) => (
                <li
                  key={`${ev.ts}-${ev.type}-${index}`}
                  className="grid grid-cols-[112px_1fr_auto] items-center gap-2 px-3.5 py-3 text-[12.5px] sm:grid-cols-[148px_1fr_auto] sm:gap-4 sm:px-5 sm:py-3.5 sm:text-[13.5px]"
                >
                  <div>
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold sm:px-2.5 sm:text-[11.5px] ${eventPillClass(ev.type)}`}
                    >
                      {ev.type}
                    </span>
                  </div>
                  <span className="truncate font-medium text-ink">
                    {formatEventLabel(ev.type)}
                  </span>
                  <span className="font-mono text-[11.5px] font-medium tabular-nums text-ink-faint sm:text-[12.5px]">
                    {formatEventTime(ev.ts)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="mt-4 text-[12px] font-medium text-ink-faint">
          Privacy invariant active — aggregate counters only, zero message content or user identifiers stored.
        </p>
      </main>
    </div>
  );
}
