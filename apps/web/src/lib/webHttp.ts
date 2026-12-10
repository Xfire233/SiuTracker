import type { HttpPort, HttpRequest, HttpResponse } from '@siutracker/core';

const browserHttpPort: HttpPort = {
  async request(req: HttpRequest): Promise<HttpResponse> {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const body = await res.text();
    return { status: res.status, headers, body };
  },
};

let overridePort: HttpPort | null = null;

/** Allows Capacitor Android native HTTP plugin (M3b) to replace browser fetch without changing sync logic. */
export function setHttpPortOverride(port: HttpPort | null): void {
  overridePort = port;
}

export const webHttpPort: HttpPort = {
  request(req) {
    return (overridePort ?? browserHttpPort).request(req);
  },
};
