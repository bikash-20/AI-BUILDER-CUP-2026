const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isSecureWebSocketRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
}

export async function verifyAdminToken(
  request: Request,
  expectedToken: string | undefined
): Promise<boolean> {
  if (!expectedToken || expectedToken.length === 0) {
    return false;
  }

  const header = request.headers.get("Authorization");
  if (!header || !header.startsWith("Bearer ")) {
    return false;
  }

  const provided = header.slice("Bearer ".length).trim();
  if (provided.length === 0) {
    return false;
  }

  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expectedToken)),
  ]);

  return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
}

export function buildCorsHeaders(
  request: Request,
  allowedOriginsRaw: string | undefined
): Headers {
  const headers = new Headers();
  headers.set("Vary", "Origin");

  const origin = request.headers.get("Origin");
  if (!origin || !allowedOriginsRaw) {
    return headers;
  }

  const allowed = allowedOriginsRaw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (allowed.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization");
    headers.set("Access-Control-Max-Age", "86400");
  }

  return headers;
}
