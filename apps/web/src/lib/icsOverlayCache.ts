const KEY_PREFIX = 'siutracker.icsOverlay.';
const MAX_RAW_CHARS = 1_500_000;

export function saveIcsOverlayRaw(subscriptionId: string, rawText: string): boolean {
  if (typeof localStorage === 'undefined' || !subscriptionId) return false;
  if (rawText.length > MAX_RAW_CHARS) return false;
  try {
    localStorage.setItem(`${KEY_PREFIX}${subscriptionId}`, rawText);
    return true;
  } catch {
    return false;
  }
}

export function loadIcsOverlayRaw(subscriptionId: string): string | null {
  if (typeof localStorage === 'undefined' || !subscriptionId) return null;
  try {
    return localStorage.getItem(`${KEY_PREFIX}${subscriptionId}`);
  } catch {
    return null;
  }
}

export function removeIcsOverlayRaw(subscriptionId: string): void {
  if (typeof localStorage === 'undefined' || !subscriptionId) return;
  try {
    localStorage.removeItem(`${KEY_PREFIX}${subscriptionId}`);
  } catch {
    // Ignore storage removal errors in restricted contexts.
  }
}
