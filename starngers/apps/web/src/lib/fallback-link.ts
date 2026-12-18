export const FALLBACK_WORKER_URL =
  "https://mu-strangers.bikashtalukder040.workers.dev";

const ORIGINAL_WORKER_HOST = "mu-strangers.bikashpubg678.workers.dev";

export function shouldShowFallbackLink(hostname: string): boolean {
  return hostname === ORIGINAL_WORKER_HOST;
}
