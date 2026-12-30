export const REVERSAL_PATTERN_GROUPS: { label: string; patterns: string[] }[] = [
  { label: "Engulfing",                        patterns: ["Bullish Engulfing", "Bearish Engulfing"] },
  { label: "Engulfing Variant",                patterns: ["Bullish Engulfing Variant", "Bearish Engulfing Variant"] },
  { label: "Piercing / Dark Cloud",             patterns: ["Piercing Line", "Dark Cloud Cover"] },
  { label: "Star",                              patterns: ["Morning Star", "Evening Star"] },
  { label: "Doji Star",                         patterns: ["Doji Morning Star", "Doji Evening Star"] },
  { label: "Hammer / Hanging Man",              patterns: ["Hammer", "Hanging Man"] },
  { label: "Dragonfly Doji",                    patterns: ["Dragonfly Doji"] },
  { label: "Inverted Hammer / Shooting Star",   patterns: ["Inverted Hammer", "Shooting Star"] },
  { label: "Tweezers",                          patterns: ["Tweezers Bottom", "Tweezers Top"] },
  { label: "Harami",                            patterns: ["Bullish Harami", "Bearish Harami"] },
  { label: "Harami Cross",                      patterns: ["Bullish Harami Cross", "Bearish Harami Cross"] },
];

// Accept only a complete set of chart groups. Partial or unfamiliar names
// must not silently broaden the patterns watched by the companion.
export function decodeReversalMirror(raw: string) {
  const data = JSON.parse(raw);
  if (!Array.isArray(data?.patternNames) || typeof data.showTappedZone !== "boolean") return null;
  const names = new Set(data.patternNames);
  const groups = REVERSAL_PATTERN_GROUPS.filter(g => g.patterns.every(n => names.has(n)));
  if (groups.flatMap(g => g.patterns).length !== names.size) return null;
  return { patternGroups: groups.map(g => g.label), showTappedZone: data.showTappedZone as boolean };
}
