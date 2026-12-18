export interface FallbackLink {
  url: string;
  label: string;
}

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
