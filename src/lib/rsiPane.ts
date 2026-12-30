import { readWorkspace } from "./workspace";
import {
  LineSeries, LineStyle, LineType, type IPrimitivePaneView,
  type AutoscaleInfo, type IChartApi, type MouseEventParams, type UTCTimestamp,
} from "lightweight-charts";

// Shared by the chart pane and the RSI (9) and RSI (14) cards.
export const RSI_COLOR = "#60a5fa";
const outerBand = "rgba(210,222,240,0.02)";
const centerBand = "rgba(210,222,240,0.082)";
export const RSI_STYLE = {
  trend: "#f59e0b",
  bands: [[30, 40, outerBand], [40, 60, centerBand], [60, 70, outerBand]],
  guide: "rgba(255,255,255,0.20)", midline: "rgba(255,255,255,0.13)",
  levels: [30, 40, 50, 60, 70], domain: [20, 80],
} as const;

type Reading = { rsi14: number | null; rsi14_sma5: number | null };

// Both lines share the price chart's timestamps, zoom and crosshair in pane 1.
export function addRsiPane(chart: IChartApi, workspace: string) {
  const options = {
    priceLineVisible: false, lastValueVisible: false, lineType: LineType.Curved,
    // The card's five fixed guides replace automatic decimal ticks.
    priceFormat: { type: "custom" as const, minMove: 0.01, formatter: (v: number) => v.toFixed(2),
      tickmarksFormatter: (values: number[]) => values.map(() => "") },
  };
  const series = chart.addSeries(LineSeries, {
    ...options, color: RSI_COLOR, lineWidth: 1, crosshairMarkerRadius: 3,
    autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
      // Use the card's scale, expanding for readings outside 20–80.
      const range = original()?.priceRange;
      const [low, high] = RSI_STYLE.domain;
      return { priceRange: {
        minValue: Math.min(low, range?.minValue ?? low),
        maxValue: Math.max(high, range?.maxValue ?? high),
      } };
    },
  }, 1);
  const trend = chart.addSeries(LineSeries, {
    ...options, color: RSI_STYLE.trend, lineWidth: 1, lineStyle: LineStyle.Dashed, crosshairMarkerRadius: 2,
  }, 1);
  const pane = series.getPane();
  const saved = readWorkspace(workspace + ".rsiRatio");
  const ratio = typeof saved === "number" && saved > 0 && saved < 100 ? saved : workspace === "chart" ? 1 / 4 : 1 / 3;
  pane.setStretchFactor(chart.panes()[0].getStretchFactor() * ratio);
  series.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.04 } });

  const guides: IPrimitivePaneView = {
    zOrder: () => "bottom",
    renderer: () => ({
      draw(target) {
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width } }) => {
          ctx.save();
          for (const [low, high, fill] of RSI_STYLE.bands) {
            const top = series.priceToCoordinate(high), bottom = series.priceToCoordinate(low);
            ctx.fillStyle = fill;
            if (top != null && bottom != null) ctx.fillRect(0, top, width, bottom - top);
          }
          for (const level of RSI_STYLE.levels) {
            const y = series.priceToCoordinate(level);
            if (y == null) continue;
            ctx.strokeStyle = level === 50 ? RSI_STYLE.midline : RSI_STYLE.guide;
            ctx.setLineDash(level === 50 ? [3, 3] : []);
            ctx.beginPath();
            ctx.moveTo(0, Math.round(y) + 0.5);
            ctx.lineTo(width, Math.round(y) + 0.5);
            ctx.stroke();
          }
          ctx.restore();
        });
      },
    }),
  };
  const labels: IPrimitivePaneView = {
    zOrder: () => "normal",
    renderer: () => ({
      draw(target) {
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { height } }) => {
          ctx.save();
          ctx.fillStyle = "#7c90a9";
          ctx.font = "10px system-ui, sans-serif";
          ctx.textBaseline = "middle";
          for (const level of RSI_STYLE.levels) {
            if (height < 76 && level % 20 !== 0) continue;
            const y = series.priceToCoordinate(level);
            if (y != null) ctx.fillText(String(level), 10, y);
          }
          ctx.restore();
        });
      },
    }),
  };

  let latest: Reading | undefined;
  let hover: Reading | undefined;
  const legend: IPrimitivePaneView = {
    zOrder: () => "top",
    renderer: () => ({
      draw(target) {
        target.useMediaCoordinateSpace(({ context: ctx }) => {
          const value = hover ?? latest;
          ctx.save();
          ctx.font = "600 10px system-ui, sans-serif";
          ctx.textBaseline = "top";
          ctx.fillStyle = RSI_COLOR;
          ctx.fillText("RSI (14)   " + (value?.rsi14?.toFixed(2) ?? "—"), 10, 5);
          ctx.fillStyle = RSI_STYLE.trend;
          ctx.fillText("Trend   " + (value?.rsi14_sma5?.toFixed(2) ?? "—"), 100, 5);
          ctx.restore();
        });
      },
    }),
  };
  const views = [guides, legend], axis = [labels];
  series.attachPrimitive({ paneViews: () => views, priceAxisPaneViews: () => axis });
  const onCrosshair = (event: MouseEventParams) => {
    const point = event.seriesData.get(series), average = event.seriesData.get(trend);
    hover = event.time === undefined ? undefined : {
      rsi14: point && "value" in point ? point.value : null,
      rsi14_sma5: average && "value" in average ? average.value : null,
    };
  };
  chart.subscribeCrosshairMove(onCrosshair);

  return {
    update(rows: readonly Reading[], times: readonly UTCTimestamp[]) {
      const data = (field: keyof Reading) => rows.map((row, i) => {
        const value = row[field];
        return value != null && Number.isFinite(value) ? { time: times[i], value } : { time: times[i] };
      });
      if (!rows.length) hover = undefined;
      latest = rows[rows.length - 1];
      series.setData(data("rsi14"));
      trend.setData(data("rsi14_sma5"));
    },
    remove() {
      chart.unsubscribeCrosshairMove(onCrosshair);
      chart.removeSeries(trend);
      chart.removeSeries(series);
    },
  };
}
