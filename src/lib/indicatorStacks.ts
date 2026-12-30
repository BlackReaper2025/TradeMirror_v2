// ─── V3 backend candle type (Rust snake_case serialization) ──────────────────
export interface RawCandleV3 {
  date: string; timestamp: string; symbol: string;
  open: number; high: number; low: number; close: number;
  volume: number; volume_sma20: number;
  sma20: number; sma50: number; sma200: number;
  ema9: number; ema20: number; ema50: number; ema100: number; ema200: number;
  macd: number; macd_signal: number; macd_histogram: number;
  adx: number; di_plus: number; di_minus: number;
  rsi9: number; rsi14: number; rsi_trend: string;
  stoch_rsi_k: number; stoch_rsi_d: number;
  cci: number; pivot_point: number;
  r1: number; r2: number; r3: number;
  s1: number; s2: number; s3: number;
  kijun: number; tenkan: number; senkou_a: number; senkou_b: number;
  atr14: number;
  bb_upper: number; bb_middle: number; bb_lower: number;
  keltner_upper: number; keltner_middle: number; keltner_lower: number;
  hist_vol: number;
  price_above_cloud: boolean; price_above_kijun: boolean;
  inside_bar: boolean; rsi_divergence: boolean;
}

// A stack describes the current reading on each timeframe. Use the engine's
// fields directly. An unavailable study has no reading and does not count.
export type StackTfState = {
  dir: "bullish" | "bearish" | "neutral";
  cond?: "trending" | "consolidating";
  label?: string;
  detail?: string;
};

export interface StackRules {
  bullRule: string;
  bearRule: string;
  bullLabel?: string;
  bearLabel?: string;
  trendRule?: string;
  consolRule?: string;
  neutralRule?: string;
}

export interface StackDefinition extends StackRules {
  id: string;
  label: string;
  headerLabel: string;
  sub?: string;
  compute: (last: RawCandleV3, candles: RawCandleV3[], pair: string, tf: string) => StackTfState | undefined;
}

function reading(value: number, up: string, down: string, flat: string): StackTfState {
  if (value > 0) return { dir: "bullish", label: up };
  if (value < 0) return { dir: "bearish", label: down };
  return { dir: "neutral", label: flat };
}

export function priceComparison(close: number, reference: number | null) {
  if (reference === null || !Number.isFinite(reference)) return;
  return reading(close - reference, "Above", "Below", "At average");
}

export function rsiReading(value: number): StackTfState {
  return {
    dir: value > 50 ? "bullish" : value < 50 ? "bearish" : "neutral",
    cond: value >= 60 || value <= 40 ? "trending" : "consolidating",
  };
}

export function averagePrice5(rows: Pick<RawCandleV3, "high" | "low" | "close">[]) {
  return rows.slice(-5).reduce((sum, r) => sum + (r.high + r.low + r.close) / 3, 0) / 5;
}

export function changePercent(close: number, base: number) {
  return (close - base) / base * 100;
}

export function atrReading(rows: { atr14: number }[]): StackTfState {
  const recent = rows.slice(-20);
  const avg = recent.reduce((sum, row) => sum + row.atr14, 0) / recent.length;
  const atr = rows[rows.length - 1].atr14;
  const ratio = avg > 0 ? atr / avg : 1;
  const rising = atr > rows[rows.length - 2].atr14;
  const change = ratio > 1.1 && rising ? 1 : ratio < 0.9 && !rising ? -1 : 0;
  return reading(change, "Expanding", "Contracting", "Normal");
}

function changeStack(id: string, name: string, bars: number): StackDefinition {
  const reference = bars === 1 ? "the previous close" : "the close five bars ago";
  return {
    id, label: name, headerLabel: bars === 1 ? "1 bar" : "5 bars",
    bullRule: "Close more than 0.05% above " + reference,
    bearRule: "Close more than 0.05% below " + reference,
    neutralRule: "Change within ±0.05%",
    compute: (last, rows) => {
      const base = rows[rows.length - bars - 1]?.close;
      if (!base) return;
      const change = changePercent(last.close, base);
      return reading(Math.abs(change) > 0.05 ? change : 0, "Rising", "Falling", "Flat");
    },
  };
}

function bandStack(name: string, upper: "bb_upper" | "keltner_upper", lower: "bb_lower" | "keltner_lower"): StackDefinition {
  return {
    id: name.toLowerCase() + "-stack", label: name, headerLabel: "Band break",
    bullRule: "Close above the upper band", bearRule: "Close below the lower band",
    neutralRule: "Close inside or touching the bands",
    compute: last => reading(last.close > last[upper] ? 1 : last.close < last[lower] ? -1 : 0,
      "Above band", "Below band", "Inside bands"),
  };
}

const averages = ["ema9", "ema20", "ema50", "ema100", "ema200", "sma20", "sma50", "sma200"] as const;
export function averageStack(name: string, compute: StackDefinition["compute"]): StackDefinition {
  return {
    id: name.toLowerCase().replace(/ /g, "") + "-stack", label: name, headerLabel: "vs Close",
    bullRule: "Close above " + name, bearRule: "Close below " + name, neutralRule: "Close at the average",
    compute,
  };
}

// Original strategy rules retain their saved IDs and thresholds.
export const trendStacks: StackDefinition[] = [
  {
    id: "ema-stack-200", label: "EMA 50/200", headerLabel: "50 vs 200",
    sub: "EMA50 vs EMA200 direction · price trend vs consolidation",
    bullRule: "EMA50 above EMA200", bearRule: "EMA50 below EMA200",
    trendRule: "price above or below both EMAs", consolRule: "price between the two EMAs",
    compute: last => {
      const dir: StackTfState["dir"] = last.ema50 > last.ema200 ? "bullish" : last.ema50 < last.ema200 ? "bearish" : "neutral";
      // Trending when price sits clearly on one side of BOTH EMAs; consolidating when price is between them.
      const trending = (last.close > last.ema50 && last.close > last.ema200) || (last.close < last.ema50 && last.close < last.ema200);
      return { dir, cond: trending ? "trending" : "consolidating" };
    },
  },
  {
    id: "ema-stack", label: "EMA 9/20", headerLabel: "9 vs 20",
    sub: "EMA9 vs EMA20 direction · price trend vs consolidation",
    bullRule: "EMA9 above EMA20", bearRule: "EMA9 below EMA20",
    trendRule: "price above or below both EMAs", consolRule: "price between the two EMAs",
    compute: last => {
      const dir: StackTfState["dir"] = last.ema9 > last.ema20 ? "bullish" : last.ema9 < last.ema20 ? "bearish" : "neutral";
      // Trending when price sits clearly on one side of BOTH EMAs; consolidating when price is between them.
      const trending = (last.close > last.ema9 && last.close > last.ema20) || (last.close < last.ema9 && last.close < last.ema20);
      return { dir, cond: trending ? "trending" : "consolidating" };
    },
  },
  {
    id: "adx-stack", label: "ADX", headerLabel: "DI / ADX",
    sub: "+DI vs −DI direction · ADX trend strength",
    bullRule: "+DI above −DI", bearRule: "−DI above +DI",
    trendRule: "ADX at or above 25", consolRule: "ADX below 25",
    compute: last => {
      const dir: StackTfState["dir"] = last.di_plus > last.di_minus ? "bullish" : last.di_plus < last.di_minus ? "bearish" : "neutral";
      // Trending when ADX confirms trend strength (>= 25); consolidating below that.
      const trending = last.adx >= 25;
      return { dir, cond: trending ? "trending" : "consolidating" };
    },
  },
  {
    id: "macd-stack", label: "MACD", headerLabel: "vs Signal",
    sub: "Multi-timeframe MACD vs signal direction",
    bullRule: "MACD line above its signal line", bearRule: "MACD line below its signal line",
    trendRule: "MACD and signal on the same side of zero", consolRule: "MACD and signal straddle the zero line",
    compute: last => {
      const dir: StackTfState["dir"] = last.macd > last.macd_signal ? "bullish" : last.macd < last.macd_signal ? "bearish" : "neutral";
      // Trending when MACD and its signal line sit on the same side of the zero line.
      const trending = (last.macd > 0 && last.macd_signal > 0) || (last.macd < 0 && last.macd_signal < 0);
      return { dir, cond: trending ? "trending" : "consolidating" };
    },
  },
  {
    id: "rsi-stack", label: "RSI 14", headerLabel: "RSI 14",
    sub: "RSI-14 momentum direction · trending vs consolidating",
    bullRule: "RSI above 50", bearRule: "RSI below 50",
    trendRule: "RSI at or beyond 60 / 40", consolRule: "RSI between 40 and 60",
    compute: last => rsiReading(last.rsi14),
  },
  {
    id: "squeeze-stack", label: "SQUEEZE", headerLabel: "Squeeze",
    sub: "Squeeze break direction · in-squeeze vs released",
    bullRule: "price above Bollinger basis", bearRule: "price below Bollinger basis",
    trendRule: "Bollinger bands outside Keltner (released)", consolRule: "Bollinger bands inside Keltner (in squeeze)",
    compute: last => {
      const dir: StackTfState["dir"] = last.close > last.bb_middle ? "bullish" : last.close < last.bb_middle ? "bearish" : "neutral";
      // Squeeze ON (Bollinger inside Keltner) = consolidating; bands released outside KC = trending.
      const squeezeOn = last.bb_upper <= last.keltner_upper && last.bb_lower >= last.keltner_lower;
      return { dir, cond: squeezeOn ? "consolidating" : "trending" };
    },
  },
  {
    id: "cci-stack", label: "CCI", headerLabel: "CCI",
    sub: "CCI direction · trending vs ranging",
    bullRule: "CCI above 0", bearRule: "CCI below 0",
    trendRule: "CCI beyond ±100", consolRule: "CCI within ±100",
    compute: last => {
      const dir: StackTfState["dir"] = last.cci > 0 ? "bullish" : last.cci < 0 ? "bearish" : "neutral";
      // Trending when CCI is beyond ±100 (classic strong-trend reading); ranging within the band.
      const trending = Math.abs(last.cci) > 100;
      return { dir, cond: trending ? "trending" : "consolidating" };
    },
  },
];

export const indicatorStacks: StackDefinition[] = [
  {
    id: "rsi9-stack", label: "RSI 9", headerLabel: "RSI 9",
    bullRule: "RSI (9) above 50", bearRule: "RSI (9) below 50",
    trendRule: "RSI at or beyond 60 / 40", consolRule: "RSI between 40 and 60",
    compute: last => rsiReading(last.rsi9),
  },
  {
    id: "stoch-rsi-stack", label: "STOCH RSI", headerLabel: "%K vs %D",
    bullRule: "%K above %D", bearRule: "%K below %D", neutralRule: "%K equals %D",
    compute: last => reading(last.stoch_rsi_k - last.stoch_rsi_d, "%K above %D", "%K below %D", "Equal"),
  },
  {
    id: "ichimoku-stack", label: "ICHIMOKU", headerLabel: "Cloud",
    bullRule: "Close above both Senkou spans", bearRule: "Close below both Senkou spans",
    neutralRule: "Close inside or touching the cloud",
    compute: ({ close, senkou_a, senkou_b }) => reading(
      close > Math.max(senkou_a, senkou_b) ? 1 : close < Math.min(senkou_a, senkou_b) ? -1 : 0,
      "Above cloud", "Below cloud", "In cloud"),
  },
  {
    id: "price-stack", label: "PRICE", headerLabel: "Close / open",
    bullRule: "Close above open", bearRule: "Close below open", neutralRule: "Open equals close",
    compute: last => reading(last.close - last.open, "Up candle", "Down candle", "Flat"),
  },
  {
    id: "avg-price-stack", label: "AVG PRICE", headerLabel: "HLC/3 × 5",
    bullRule: "Close above the five-bar average typical price",
    bearRule: "Close below the five-bar average typical price",
    neutralRule: "Close at the average of (high + low + close) / 3 over five bars",
    compute: (last, rows) => rows.length >= 5 ? priceComparison(last.close, averagePrice5(rows)) : undefined,
  },
  {
    id: "pivots-stack", label: "PIVOTS", headerLabel: "R1 / S1",
    bullRule: "Close above first resistance", bearRule: "Close below first support",
    neutralRule: "Close at or between S1 and R1",
    compute: last => reading(last.close > last.r1 ? 1 : last.close < last.s1 ? -1 : 0, "Above R1", "Below S1", "In range"),
  },
  {
    id: "volume-stack", label: "VOLUME", headerLabel: "vs SMA 20",
    bullRule: "Volume at least 110% of its average on an up or flat candle",
    bearRule: "Volume at least 110% of its average on a down candle",
    neutralRule: "Volume below 110% of its 20-bar average",
    compute: last => {
      if (!(last.volume_sma20 > 0)) return;
      const high = last.volume / last.volume_sma20 >= 1.1;
      return reading(high ? (last.close >= last.open ? 1 : -1) : 0, "High · up", "High · down", "Normal");
    },
  },
  changeStack("session-stack", "SESSION", 1),
  changeStack("roc-stack", "ROC (5)", 5),
  bandStack("BOLLINGER", "bb_upper", "bb_lower"),
  bandStack("KELTNER", "keltner_upper", "keltner_lower"),
  {
    id: "atr-stack", label: "ATR", headerLabel: "ATR 14",
    bullLabel: "Expanding", bearLabel: "Contracting",
    bullRule: "ATR rising and above 110% of its 20-bar average",
    bearRule: "ATR flat or falling and below 90% of its 20-bar average",
    neutralRule: "Neither condition holds. Colors measure volatility, independent of price direction.",
    compute: (_, rows) => rows.length >= 20 ? atrReading(rows) : undefined,
  },
  {
    id: "hist-vol-stack", label: "HIST VOL", headerLabel: "Volatility",
    bullLabel: "Rising", bearLabel: "Falling",
    bullRule: "Historical volatility increased since the previous bar",
    bearRule: "Historical volatility decreased since the previous bar",
    neutralRule: "Unchanged volatility. Colors measure volatility, independent of price direction.",
    compute: (last, rows) => rows.length < 2 ? undefined :
      reading(last.hist_vol - rows[rows.length - 2].hist_vol, "Rising", "Falling", "Unchanged"),
  },
  ...averages.map(key => {
    const period = Number(key.slice(3));
    return averageStack(key.slice(0, 3).toUpperCase() + " " + period,
      (last, rows) => rows.length >= period ? priceComparison(last.close, last[key]) : undefined);
  }),
];
