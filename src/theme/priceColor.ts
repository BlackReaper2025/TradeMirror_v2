// Use the value's own direction, independent of the current account or chart.
export function priceColor(value: number, reference = 0): string {
  if (value > reference) return "var(--price-up)";
  if (value < reference) return "var(--price-down)";
  return "var(--text-secondary)";
}
