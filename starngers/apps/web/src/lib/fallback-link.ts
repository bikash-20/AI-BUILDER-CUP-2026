export interface FallbackLink {
  url: string;
  label: string;
}

export const FALLBACK_BANNER_STORAGE_KEY =
  "mu_strangers_fallback_banner_dismissed:v1";

const ORIGINAL_WORKER_HOST = "mu-strangers.bikashpubg678.workers.dev";
const SECONDARY_WORKER_HOST = "mu-strangers.bikashtalukder040.workers.dev";

export function getFallbackLink(hostname: string): FallbackLink | null {
  if (hostname === ORIGINAL_WORKER_HOST) {
    return {
      url: `https://${SECONDARY_WORKER_HOST}`,
      label: "Open live backup",
    };
  }

  if (hostname === SECONDARY_WORKER_HOST) {
    return {
      url: `https://${ORIGINAL_WORKER_HOST}`,
      label: "Open original live link",
    };
  }

  return null;
}

export function shouldShowFallbackBanner(
  hostname: string,
  dismissed: boolean
): boolean {
  return !dismissed && getFallbackLink(hostname) !== null;
}
