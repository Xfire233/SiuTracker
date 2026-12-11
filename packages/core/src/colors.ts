export const HEX_COLOR_PATTERN = '^#[0-9A-Fa-f]{6}$';
const HEX_COLOR_RE = new RegExp(HEX_COLOR_PATTERN);

export function normalizeHexColor(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.length === 7 && HEX_COLOR_RE.test(raw)
    ? raw.toUpperCase()
    : undefined;
}

export function normalizeIconColor(raw: unknown): string | null | undefined {
  return raw === null ? null : normalizeHexColor(raw);
}
