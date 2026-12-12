import type { HlcString } from './types';

const MAX_WALL_MS = 9_999_999_999_999;
const MAX_COUNTER = 0xffff;
const HLC_RE = /^(\d{13})-([0-9a-f]{4})-([A-Za-z0-9_-]+)$/;

export const CYCLE_BREAK_AUTHOR = '0cycle';

export interface ParsedHlc {
  ms: number;
  counter: number;
  author: string;
}

function clampMs(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(MAX_WALL_MS, Math.floor(ms));
}

export function formatHlc(ms: number, counter: number, author: string): HlcString {
  const safeMs = String(clampMs(ms)).padStart(13, '0');
  const safeCounter = Math.max(0, Math.min(MAX_COUNTER, counter)).toString(16).padStart(4, '0');
  return `${safeMs}-${safeCounter}-${author}`;
}

export function sanitizeDeviceId(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]/g, '');
  return cleaned || 'device';
}

export function parseHlc(raw: string): ParsedHlc | null {
  const match = HLC_RE.exec(raw);
  if (!match) return null;
  return {
    ms: Number(match[1]),
    counter: Number.parseInt(match[2]!, 16),
    author: match[3]!,
  };
}

export function isValidHlc(raw: unknown): raw is HlcString {
  return typeof raw === 'string' && HLC_RE.test(raw) && !raw.startsWith('9999999999999-');
}

export function hlcAuthor(hlc: HlcString): string {
  return parseHlc(hlc)?.author ?? '';
}

export function hlcWallMs(hlc: HlcString): number {
  return parseHlc(hlc)?.ms ?? 0;
}

export function maxHlc(a: HlcString, b: HlcString): HlcString {
  return b > a ? b : a;
}

export function createBaselineHlc(ms: number, deviceId: string): HlcString {
  return formatHlc(ms, 0, sanitizeDeviceId(deviceId));
}

function incrementPair(ms: number, counter: number): { ms: number; counter: number } {
  if (counter >= MAX_COUNTER) {
    return { ms: clampMs(ms + 1), counter: 0 };
  }
  return { ms: clampMs(ms), counter: counter + 1 };
}

/** Advances the local Hybrid Logical Clock monotonically for a local mutation. */
export function tickHlc(current: HlcString, nowMs: number, deviceId: string): HlcString {
  const author = sanitizeDeviceId(deviceId);
  const physical = clampMs(nowMs);
  const prev = parseHlc(current);
  if (!prev || physical > prev.ms) {
    return formatHlc(physical, 0, author);
  }
  const next = incrementPair(prev.ms, prev.counter);
  return formatHlc(next.ms, next.counter, author);
}

/** Advances the local Hybrid Logical Clock upon observing a remote peer clock. */
export function receiveHlc(
  current: HlcString,
  remote: HlcString,
  nowMs: number,
  deviceId: string,
): HlcString {
  const author = sanitizeDeviceId(deviceId);
  const physical = clampMs(nowMs);
  const loc = parseHlc(current) ?? { ms: 0, counter: 0, author };
  const rem = parseHlc(remote);
  if (!rem) return tickHlc(current, physical, author);

  const topMs = Math.max(physical, loc.ms, rem.ms);
  if (topMs > loc.ms && topMs > rem.ms) {
    return formatHlc(topMs, 0, author);
  }
  if (loc.ms === rem.ms) {
    const next = incrementPair(topMs, Math.max(loc.counter, rem.counter));
    return formatHlc(next.ms, next.counter, author);
  }
  const baseCounter = loc.ms > rem.ms ? loc.counter : rem.counter;
  const next = incrementPair(topMs, baseCounter);
  return formatHlc(next.ms, next.counter, author);
}

/**
 * Produces a strictly greater deterministic clock with a fixed sentinel author so
 * every peer breaks the same reparenting cycle (or purged parent edge) identically.
 */
export function deriveCycleBreakHlc(maxEdgeHlc: HlcString): HlcString {
  const parsed = parseHlc(maxEdgeHlc) ?? { ms: 0, counter: 0, author: CYCLE_BREAK_AUTHOR };
  const next = incrementPair(parsed.ms, parsed.counter);
  return formatHlc(next.ms, next.counter, CYCLE_BREAK_AUTHOR);
}
