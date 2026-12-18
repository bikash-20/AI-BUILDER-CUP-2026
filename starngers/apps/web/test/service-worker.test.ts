import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

type FetchHandler = (event: {
  request: { method: string; url: string; mode: string };
  respondWith(promise: Promise<Response>): void;
}) => void;

function loadFetchHandler() {
  let fetchHandler: FetchHandler | null = null;

  const cacheMatch = vi.fn();
  const cacheOpen = vi.fn();
  const fetchMock = vi.fn(async () => Response.json({ ok: true }));

  const context = {
    self: {
      location: { origin: "https://worker.example.com" },
      addEventListener: (type: string, handler: FetchHandler) => {
        if (type === "fetch") fetchHandler = handler;
      },
    },
    caches: {
      match: cacheMatch,
      open: cacheOpen,
      keys: vi.fn(async () => []),
    },
    fetch: fetchMock,
    URL,
    Response,
    Promise,
  };

  const source = readFileSync(
    new URL("../public/sw.js", import.meta.url),
    "utf8"
  );
  vm.runInNewContext(source, context);

  const registered = fetchHandler as FetchHandler | null;
  if (registered === null) {
    throw new Error("Service worker fetch handler not registered");
  }
  return { fetchHandler: registered, cacheMatch, cacheOpen, fetchMock };
}

describe("service worker", () => {
  it("bypasses cache for live admin stats", async () => {
    const { fetchHandler, cacheMatch, cacheOpen, fetchMock } =
      loadFetchHandler();
    const request = {
      method: "GET",
      url: "https://worker.example.com/admin/stats",
      mode: "cors",
    };
    let responsePromise: Promise<Response> | null = null;

    fetchHandler({
      request,
      respondWith: (promise: Promise<Response>) => {
        responsePromise = promise;
      },
    });

    expect(fetchMock).toHaveBeenCalledWith(request);
    expect(cacheMatch).not.toHaveBeenCalled();
    expect(cacheOpen).not.toHaveBeenCalled();
    expect(responsePromise).not.toBeNull();
    await expect(responsePromise).resolves.toMatchObject({
      ok: true,
    });
  });
});
