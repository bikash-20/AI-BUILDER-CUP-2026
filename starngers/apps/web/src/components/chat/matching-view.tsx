import { CampusBackdrop } from "@/components/campus-backdrop";
import { ThemeToggle } from "@/components/theme-toggle";
import type { ConnectionStatus } from "@/lib/chat-session";

interface MatchingViewProps {
  onlineCount: number;
  connection: ConnectionStatus;
  onCancel: () => void;
}

export function MatchingView({
  onlineCount,
  connection,
  onCancel,
}: MatchingViewProps) {
  return (
    <div className="relative isolate flex min-h-dvh flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <CampusBackdrop />

      <header className="bar relative z-10 flex h-14 shrink-0 items-center justify-between px-3.5 sm:h-16 sm:px-8">
        <div className="flex items-center gap-2.5">
          <span className="font-display text-[17px] font-extrabold tracking-[-0.025em] text-ink sm:text-[19px]">
            MU Strangers
          </span>
        </div>

        <div className="flex items-center gap-2 text-[13px] sm:gap-3">
          <div className="pill flex items-center gap-1.5 rounded-full px-3 py-1">
            <span
              className={`h-2 w-2 rounded-full ${
                connection === "connected" ? "bg-online" : "bg-warn"
              }`}
            />
            <span className="font-mono text-[12.5px] font-semibold tabular-nums text-ink">
              {onlineCount}
            </span>
            <span className="hidden text-[12px] font-semibold text-ink-muted sm:inline">
              online
            </span>
          </div>

          <ThemeToggle />

          <button
            type="button"
            onClick={onCancel}
            className="pill min-h-[38px] cursor-pointer rounded-xl px-3.5 text-[13px] font-semibold text-ink transition-colors hover:bg-surface-hover"
          >
            Cancel
          </button>
        </div>
      </header>

      <main className="relative z-10 flex flex-1 flex-col items-center justify-end px-4 pb-8 pt-10 sm:justify-center sm:px-6 sm:pb-16">
        <section className="panel flex w-full max-w-[420px] flex-col items-center rounded-[28px] p-7 text-center sm:p-9">
          <div className="mb-5 flex items-center gap-2" aria-hidden="true">
            <span className="typing-dot-1 h-2.5 w-2.5 rounded-full bg-typing-a" />
            <span className="typing-dot-2 h-2.5 w-2.5 rounded-full bg-typing-b" />
            <span className="typing-dot-3 h-2.5 w-2.5 rounded-full bg-typing-a" />
          </div>

          <h1 className="font-display text-[24px] font-extrabold tracking-[-0.02em] text-ink">
            Looking for a stranger…
          </h1>

          <p className="mt-2.5 max-w-xs text-[14.5px] font-medium leading-relaxed text-ink-muted">
            {connection === "reconnecting"
              ? "Reconnecting to campus pool…"
              : "You'll be paired instantly as soon as another MU student joins."}
          </p>

          <button
            type="button"
            onClick={onCancel}
            className="pill mt-7 min-h-[48px] w-full cursor-pointer rounded-2xl px-5 py-2.5 text-[14.5px] font-semibold text-ink transition-colors hover:bg-surface-hover sm:w-auto sm:min-w-[180px]"
          >
            Cancel search
          </button>
        </section>
      </main>
    </div>
  );
}
