import { ArrowRight } from "lucide-react";
import { AccentPicker } from "@/components/accent-picker";
import { BrandMark } from "@/components/brand-mark";
import { CampusBackdrop } from "@/components/campus-backdrop";
import { ThemeToggle } from "@/components/theme-toggle";
import type { ConnectionStatus } from "@/lib/chat-session";

interface LandingViewProps {
  onlineCount: number;
  connection: ConnectionStatus;
  errorMessage: string | null;
  onStartChat: () => void;
}

export function LandingView({
  onlineCount,
  connection,
  errorMessage,
  onStartChat,
}: LandingViewProps) {
  const isConnecting =
    connection === "connecting" || connection === "disconnected";

  return (
    <div className="relative isolate flex min-h-dvh flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <CampusBackdrop />

      <header className="bar relative z-20 flex h-14 shrink-0 items-center justify-between gap-2 px-3.5 sm:h-16 sm:px-8">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="font-display truncate text-[17px] font-extrabold tracking-[-0.025em] text-ink sm:text-[19px]">
            MU Strangers
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          <div
            className="pill flex items-center gap-1.5 rounded-full px-3 py-1.5"
            aria-live="polite"
            data-testid="online-count"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                connection === "connected"
                  ? "online-dot bg-online"
                  : "bg-warn animate-pulse"
              }`}
            />
            <span className="font-mono text-[13px] font-semibold tabular-nums text-ink">
              {onlineCount}
            </span>
            <span className="text-[12.5px] font-semibold text-ink-muted">
              online
            </span>
          </div>

          <AccentPicker />
          <ThemeToggle />
        </div>
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-end px-4 pb-6 pt-10 sm:justify-center sm:px-6 sm:pb-10 sm:pt-20">
        <section className="panel flex w-full max-w-[440px] flex-col items-center rounded-[28px] p-6 text-center sm:max-w-[560px] sm:rounded-[32px] sm:p-10">
          <BrandMark size="md" className="mb-4" />

          <p className="font-display text-[12px] font-bold uppercase tracking-[0.14em] text-accent-text">
            MU Strangers
          </p>

          <h1 className="font-display mt-2 text-[30px] font-extrabold leading-[1.08] tracking-[-0.03em] text-ink sm:text-[44px]">
            Talk to someone at MU.
          </h1>

          <p className="mt-3 max-w-md text-[14.5px] font-medium leading-relaxed text-ink-muted sm:text-[16px]">
            Random 1-on-1 anonymous text chat for Metropolitan University students. Nothing is saved.
          </p>

          <button
            type="button"
            onClick={onStartChat}
            disabled={isConnecting}
            className="cta font-display mt-7 inline-flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-7 py-3.5 text-[16.5px] font-bold tracking-[-0.01em] transition-all active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-focus disabled:cursor-not-allowed sm:w-auto sm:min-w-[232px]"
          >
            <span>Start Chat</span>
            <ArrowRight className="h-4.5 w-4.5" strokeWidth={2.3} />
          </button>

          {errorMessage ? (
            <p
              role="alert"
              className="mt-4 rounded-xl border border-danger-line bg-danger-bg px-3.5 py-1.5 text-[13px] font-semibold text-danger-ink"
            >
              {errorMessage}
            </p>
          ) : null}

          <p className="mt-6 text-[12px] font-semibold tracking-[0.01em] text-ink-faint">
            Ephemeral session &middot; Zero accounts &middot; Messages vanish on leave
          </p>
        </section>
      </main>
    </div>
  );
}
