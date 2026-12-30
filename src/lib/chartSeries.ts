import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { decimalsForPair, formatPrice } from "./priceFormat.ts";

// Requests may share a cached promise with another chart. Retire just this
// subscriber when the pair or timeframe changes, including its pending poll.
export function watchChartData<T>(
  read: () => Promise<T>,
  receive: (value: T) => void,
  intervalMs = 0,
  onError?: (error: unknown) => void,
) {
  let active = true;
  let pending = false;
  async function refresh() {
    if (pending || !active) return;
    pending = true;
    let value: T;
    try {
      value = await read();
    } catch (error) {
      if (active) onError?.(error);
      return;
    } finally {
      pending = false;
    }
    if (active) receive(value);
  }
  void refresh();
  const timer = intervalMs ? setInterval(refresh, intervalMs) : undefined;
  return () => {
    active = false;
    clearInterval(timer);
  };
}

export function mainSeriesOptions(pair: string, close?: number) {
  const precision = decimalsForPair(pair, close);
  return {
    // A chart-wide formatter also formats the oscillator's axis as a quote.
    priceFormat: { type: "custom" as const, minMove: 1 / 10 ** precision,
      formatter: (price: number) => formatPrice(price, precision) },
    // The chart already draws a dashed close line and its own axis label.
    lastValueVisible: false,
    priceLineVisible: false,
  };
}

// Run once after the first nonempty batch and its indicators are installed.
// Subsequent polls must preserve the user's pan, zoom and manual price scale.
export function fitChartSeries(
  chart: IChartApi,
  pair: string,
  rows: readonly { close: number }[],
  container: Pick<HTMLElement, "clientWidth" | "clientHeight">,
  series: Pick<ISeriesApi<"Candlestick" | "Area">, "applyOptions">,
  viewport?: { time: { from: number; to: number }; price?: { from: number; to: number } },
) {
  if (!rows.length) return;
  series.applyOptions(mainSeriesOptions(pair, rows[rows.length - 1].close));
  chart.priceScale("right").setAutoScale(true);
  const n = rows.length;
  if (viewport) chart.timeScale().setVisibleLogicalRange(viewport.time);
  else if (n > 120) chart.timeScale().setVisibleLogicalRange({ from: n - 120, to: n + 2 });
  else chart.timeScale().fitContent();
  if (viewport?.price) chart.priceScale("right").setVisibleRange(viewport.price);
  // Restore the suspended canvas and flush the pending scale/data changes
  // synchronously, even when WebKit has paused animation frames.
  const { clientWidth, clientHeight } = container;
  if (clientWidth && clientHeight) chart.resize(clientWidth, clientHeight, true);
}

// A trendline or candle poll can finish after the initial synchronous paint.
// Coalesce those updates and use the library's normal animation frame when
// possible. If WebKit suspends it, flush the same size in one turn without
// changing the logical range, price scale or outer layout.
export function watchChartPaint(chart: IChartApi, container: HTMLElement) {
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = undefined;
  }
  function request() {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(cancel);
    timer = setTimeout(() => {
      cancel();
      const { clientWidth, clientHeight } = container;
      if (!clientWidth || !clientHeight) return;
      // A same-size resize is a no-op, even with forceRepaint enabled.
      chart.resize(0, 0);
      chart.resize(clientWidth, clientHeight, true);
    }, 200);
  }
  return { request, cancel };
}
