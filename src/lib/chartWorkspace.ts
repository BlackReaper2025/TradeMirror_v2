import type { IChartApi, UTCTimestamp } from "lightweight-charts";
import { readWorkspace, saveWorkspace } from "./workspace.ts";

type Range = { from: number; to: number };
interface Viewport {
  pair: string;
  timeframe: string;
  span: number;
  offset: number;
  anchor?: number;
  price?: Range;
}

// A chart at the live edge follows new candles. A chart panned into history
// stays on the same candle even when old rows roll off the loaded batch.
export function chartViewport(key: string, pair: string, timeframe: string, times: readonly UTCTimestamp[]) {
  const view = readWorkspace(key + ".viewport") as Partial<Viewport> | null;
  if (!view || view.pair !== pair || view.timeframe !== timeframe || !times.length) return;
  const { span, offset, anchor, price } = view;
  if (typeof span !== "number" || !Number.isFinite(span) || span <= 0 || span > 50000 ||
      typeof offset !== "number" || !Number.isFinite(offset)) return;
  const index = anchor === undefined ? times.length - 1 : times.indexOf(anchor as UTCTimestamp);
  const to = index + offset;
  if (index < 0 || to < 0 || to - span > times.length - 1) return;
  const validPrice = price && Number.isFinite(price.from) && Number.isFinite(price.to) && price.to > price.from;
  return { time: { from: to - span, to }, price: validPrice ? price : undefined };
}

export function watchChartViewport(
  chart: IChartApi, element: HTMLElement, key: string, pair: string, timeframe: string,
  getTimes: () => readonly UTCTimestamp[],
) {
  const scale = chart.timeScale();
  let frame: number | undefined;
  function save() {
    frame = undefined;
    const times = getTimes();
    const range = scale.getVisibleLogicalRange();
    if (!range || !times.length || !scale.width()) return;
    const { from, to } = range;
    const last = times.length - 1;
    const historical = to < last;
    const index = historical ? Math.max(0, Math.floor(to)) : last;
    const priceScale = chart.priceScale("right");
    const view: Viewport = {
      pair, timeframe, span: to - from, offset: to - index,
      anchor: historical ? times[index] : undefined,
      price: priceScale.options().autoScale ? undefined : priceScale.getVisibleRange() ?? undefined,
    };
    saveWorkspace(key + ".viewport", view);
    const [main, rsi] = chart.panes();
    if (rsi) saveWorkspace(key + ".rsiRatio", rsi.getStretchFactor() / main.getStretchFactor());
  }
  function schedule() {
    if (frame === undefined) frame = requestAnimationFrame(save);
  }
  // Manual price scaling and splitter drags need not change the time range.
  scale.subscribeVisibleLogicalRangeChange(schedule);
  element.addEventListener("dblclick", schedule);
  window.addEventListener("pointerup", schedule);
  window.addEventListener("pagehide", save);
  window.addEventListener("blur", save);
  return () => {
    scale.unsubscribeVisibleLogicalRangeChange(schedule);
    element.removeEventListener("dblclick", schedule);
    window.removeEventListener("pointerup", schedule);
    window.removeEventListener("pagehide", save);
    window.removeEventListener("blur", save);
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}
