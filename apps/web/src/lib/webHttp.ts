import type { HttpPort, HttpRequest, HttpResponse } from '@siutracker/core';

export const webHttpPort = {
  async request(req: HttpRequest & { signal?: AbortSignal }): Promise<HttpResponse> {
    if (req.signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    if (overridePort) return overridePort.request(req);
    // A stalled connection must not keep later sync or AI requests waiting indefinitely.
    const writing = req.method === 'PUT' || req.method === 'DELETE' || req.method === 'MKCOL' || req.method === 'POST';
    const controller = new AbortController();
    const abort = () => controller.abort();
    req.signal?.addEventListener('abort', abort, { once: true });
    const timeout = window.setTimeout(abort, req.method === 'POST' ? 120_000 : 60_000);
    try {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        redirect: writing ? 'error' : 'follow',
        signal: controller.signal,
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const body = await res.text();
      return { status: res.status, headers, body };
    } finally {
      window.clearTimeout(timeout);
      req.signal?.removeEventListener('abort', abort);
    }
  },
} satisfies HttpPort;

let overridePort: HttpPort | null = null;

/** Allows Capacitor Android native HTTP plugin (M3b) to replace browser fetch without changing sync logic. */
export function setHttpPortOverride(port: HttpPort | null): void {
  overridePort = port;
}
