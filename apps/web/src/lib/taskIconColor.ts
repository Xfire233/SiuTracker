export function checkmarkColor(hex: string): string {
  const rgb = Number.parseInt(hex.slice(1), 16);
  const linear = (channel: number) => {
    const value = (channel & 255) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(rgb >> 16) + 0.7152 * linear(rgb >> 8) + 0.0722 * linear(rgb);
  return luminance > 0.179 ? '#000' : '#fff';
}
