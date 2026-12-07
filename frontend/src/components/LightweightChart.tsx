import { useEffect, useRef, useState } from "react";
import {
  createChart,
  IChartApi,
  ISeriesApi,
  IPriceLine,
  CandlestickData,
  LineData,
  HistogramData,
  Time,
  SeriesMarker,
  LogicalRange,
} from "lightweight-charts";
import { getHistorical, getSmcAnalysis, type SmcAnalysis, type SmcZone } from "../api/market";

/** All supported intervals - backend: minute, 3minute, 5minute, 10minute, 15minute, 30minute, 60minute, day */
export const CHART_INTERVALS = [
  { value: "minute", label: "1m" },
  { value: "3minute", label: "3m" },
  { value: "5minute", label: "5m" },
  { value: "15minute", label: "15m" },
  { value: "30minute", label: "30m" },
  { value: "60minute", label: "1h" },
  { value: "day", label: "1D" },
] as const;

export type ChartInterval = (typeof CHART_INTERVALS)[number]["value"];

export const CHART_TYPES = [
  { value: "candlestick", label: "Candle" },
  { value: "line", label: "Line" },
  { value: "area", label: "Area" },
] as const;

export type ChartType = (typeof CHART_TYPES)[number]["value"];

export interface PriceLineConfig {
  id: string;
  price: number;
  label: string;
  color: string;
  axisLabelVisible?: boolean;
  /** When true, user can drag the level (e.g. saved signals on algo chart). */
  draggable?: boolean;
  /** Persist trigger updates via parent callback. */
  signalId?: string;
}

export type PriceLineDragPayload = { lineId: string; signalId?: string; price: number };

export interface IndicatorConfig {
  id: string;
  type: "sma" | "ema" | "volume" | "vwap" | "bollinger";
  period?: number;
  /** Bollinger standard deviation multiplier (default 2) */
  stdDev?: number;
  color?: string;
}

type LastBarState =
  | { kind: "candle"; time: Time; open: number; high: number; low: number; close: number }
  | { kind: "ohlc"; time: Time; value: number };

/** Convert Kite candle date to Lightweight Charts time format. */
function candleToTime(c: { date: string }, interval: ChartInterval): Time {
  const dateStr = (c.date || "").toString();
  if (interval === "day") {
    return dateStr.slice(0, 10) as string;
  }
  const ms = new Date(dateStr).getTime();
  return (Math.floor(ms / 1000) || 0) as Time;
}

function sma(closes: number[], period: number): (number | null)[] {
  const result: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      result.push(null);
    } else {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += closes[j];
      result.push(sum / period);
    }
  }
  return result;
}

function vwapFromBars(
  data: Array<{ high: number; low: number; close: number; volume?: number }>,
  times: Time[],
): LineData[] {
  let cumPV = 0;
  let cumV = 0;
  const out: LineData[] = [];
  for (let i = 0; i < data.length; i++) {
    const v = Number(data[i].volume ?? 0);
    const close = Number(data[i].close);
    const tp = (Number(data[i].high) + Number(data[i].low) + close) / 3;
    if (v > 0 && Number.isFinite(tp)) {
      cumPV += tp * v;
      cumV += v;
      out.push({ time: times[i], value: cumPV / cumV });
    } else if (cumV > 0) {
      out.push({ time: times[i], value: cumPV / cumV });
    } else {
      out.push({ time: times[i], value: close });
    }
  }
  return out;
}

function bollingerBands(
  closes: number[],
  period: number,
  mult: number,
): { upper: (number | null)[]; lower: (number | null)[] } {
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    const slice = closes.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
    const std = Math.sqrt(variance);
    upper.push(mean + mult * std);
    lower.push(mean - mult * std);
  }
  return { upper, lower };
}

function ema(closes: number[], period: number): (number | null)[] {
  const result: (number | null)[] = [];
  const k = 2 / (period + 1);
  let prev: number | null = null;
  for (let i = 0; i < closes.length; i++) {
    if (i < period - 1) {
      result.push(null);
    } else if (i === period - 1) {
      let sum = 0;
      for (let j = 0; j < period; j++) sum += closes[j];
      prev = sum / period;
      result.push(prev);
    } else {
      const val: number = prev! * (1 - k) + closes[i] * k;
      result.push(val);
      prev = val;
    }
  }
  return result;
}

export type CandleRow = { date: string; open: number; high: number; low: number; close: number; volume?: number };

export interface LightweightChartProps {
  symbol: string;
  height?: number;
  interval?: ChartInterval;
  chartType?: ChartType;
  days?: number;
  priceLines?: PriceLineConfig[];
  indicators?: IndicatorConfig[];
  onDataLoaded?: (candles: CandleRow[]) => void;
  /** Last traded price — updates the most recent bar for a live chart. */
  liveLtp?: number | null;
  theme?: "light" | "dark";
  onPriceLineDragEnd?: (payload: PriceLineDragPayload) => void;
  /** When provided, skip the API fetch and render this data directly. */
  externalData?: CandleRow[];
  /** Buy/sell arrow markers painted on top of candles. */
  markers?: SeriesMarker<Time>[];
  /** Overlay fair value gaps, order blocks, and BOS/CHoCH markers. */
  showSmc?: boolean;
  smcAnalysis?: SmcAnalysis | null;
  /** Emits SMC analysis when zones are loaded (for toolbar summary). */
  onSmcLoaded?: (analysis: SmcAnalysis | null) => void;
  /** Emits the selected price when the user clicks inside the chart. */
  onChartPriceSelect?: (price: number) => void;
}

export default function LightweightChart({
  symbol,
  height = 450,
  interval = "day",
  chartType = "candlestick",
  days,
  priceLines = [],
  indicators = [],
  onDataLoaded,
  liveLtp = null,
  theme = "dark",
  onPriceLineDragEnd,
  externalData,
  markers = [],
  showSmc = false,
  smcAnalysis,
  onSmcLoaded,
  onChartPriceSelect,
}: LightweightChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainSeriesRef = useRef<ISeriesApi<"Candlestick"> | ISeriesApi<"Line"> | ISeriesApi<"Area"> | null>(null);
  const indicatorSeriesRef = useRef<Array<ISeriesApi<"Line"> | ISeriesApi<"Histogram">>>([]);
  const priceLineMapRef = useRef<Map<string, IPriceLine>>(new Map());
  const lastBarRef = useRef<LastBarState | null>(null);
  const chartTypeRef = useRef(chartType);
  chartTypeRef.current = chartType;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chartEpoch, setChartEpoch] = useState(0);
  const [smcZoneLines, setSmcZoneLines] = useState<PriceLineConfig[]>([]);
  const [smcMarkers, setSmcMarkers] = useState<SeriesMarker<Time>[]>([]);
  const viewportRef = useRef<LogicalRange | null>(null);
  const viewIdentity = useRef(`${symbol}:${interval}`);

  const daysToFetch = days ?? (interval === "minute" ? 5 : interval === "day" ? 90 : 30);
  const isLight = theme === "light";
  const indKey = JSON.stringify(indicators);

  function analysisTimeToChart(timeStr: string | undefined): Time | null {
    if (!timeStr) return null;
    try {
      return candleToTime({ date: timeStr }, interval);
    } catch {
      return null;
    }
  }

  function zonesToLines(zones: SmcZone[], prefix: string, max = 1): PriceLineConfig[] {
    const lines: PriceLineConfig[] = [];
    const price = smcAnalysis?.last_price || 0;
    zones.filter((z) => !z.mitigated).sort((a, b) => Math.abs(price - (a.top + a.bottom) / 2) - Math.abs(price - (b.top + b.bottom) / 2)).slice(0, max).forEach((zone, index) => {
      const color = zone.type === "bullish" ? "rgba(5, 150, 105, 0.7)" : "rgba(225, 82, 108, 0.7)";
      const label = `${prefix} ${zone.type === "bullish" ? "↑" : "↓"}`;
      lines.push({ id: `${prefix}-${index}-top`, price: zone.top, label, color, axisLabelVisible: false });
      lines.push({ id: `${prefix}-${index}-bot`, price: zone.bottom, label: "", color, axisLabelVisible: false });
    });
    return lines;
  }

  useEffect(() => {
    if (!showSmc || (!symbol?.trim() && !externalData)) {
      setSmcZoneLines([]);
      setSmcMarkers([]);
      onSmcLoaded?.(null);
      return;
    }
    let cancelled = false;
    const request = smcAnalysis !== undefined ? Promise.resolve(smcAnalysis) : getSmcAnalysis(symbol, interval, daysToFetch);
    request
      .then((analysis) => {
        if (cancelled) return;
        if (!analysis) {
          setSmcZoneLines([]);
          setSmcMarkers([]);
          onSmcLoaded?.(null);
          return;
        }
        onSmcLoaded?.(analysis);
        const lines = [
          ...zonesToLines(analysis.fair_value_gaps || [], "FVG"),
          ...zonesToLines(analysis.order_blocks || [], "OB"),
        ];
        const structureMarkers: SeriesMarker<Time>[] = [];
        for (const event of (analysis.structure_events || []).slice(-6)) {
          const time = analysisTimeToChart(event.time);
          if (!time) continue;
          const bullish = event.direction === "bullish";
          structureMarkers.push({
            time,
            position: bullish ? "belowBar" : "aboveBar",
            color: bullish ? "#22c55e" : "#ef4444",
            shape: bullish ? "arrowUp" : "arrowDown",
            text: event.type,
          });
        }
        setSmcZoneLines(lines);
        setSmcMarkers(structureMarkers);
      })
      .catch(() => {
        if (!cancelled) {
          setSmcZoneLines([]);
          setSmcMarkers([]);
          onSmcLoaded?.(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [showSmc, symbol, interval, daysToFetch, externalData, onSmcLoaded, smcAnalysis]);

  /* Load history & build chart (no price lines here — synced separately). */
  useEffect(() => {
    if (!symbol?.trim() && !externalData) return;

    let cancelled = false;
    setLoading(true);
    setError(null);
    priceLineMapRef.current.clear();
    lastBarRef.current = null;

    const dataPromise: Promise<CandleRow[]> = externalData
      ? Promise.resolve(externalData)
      : getHistorical(symbol, interval, daysToFetch);

    dataPromise
      .then((candles) => {
        if (cancelled) return;
        const data = Array.isArray(candles) ? candles : [];
        if (data.length === 0) {
          setError("No data available for this symbol. Try a different symbol or interval.");
          setLoading(false);
          if (chartRef.current) {
            chartRef.current.remove();
            chartRef.current = null;
            mainSeriesRef.current = null;
          }
          return;
        }

        onDataLoaded?.(data);

        const container = containerRef.current;
        if (!container) {
          setLoading(false);
          return;
        }

        if (chartRef.current) {
          chartRef.current.remove();
          chartRef.current = null;
          mainSeriesRef.current = null;
          indicatorSeriesRef.current = [];
        }

        const layoutBg = isLight ? "#ffffff" : "#10172A";
        const text = isLight ? "#334155" : "#8B97B0";
        const grid = isLight ? "#f0f3f4" : "#172038";
        const border = isLight ? "#cbd5e1" : "#1F2A44";

        const chart = createChart(container, {
          layout: {
            background: { color: layoutBg },
            textColor: text,
          },
          grid: {
            vertLines: { color: grid, visible: false },
            horzLines: { color: grid },
          },
          width: container.clientWidth || 800,
          height,
          rightPriceScale: {
            borderColor: border,
            scaleMargins: { top: 0.1, bottom: 0.2 },
          },
          timeScale: {
            borderColor: border,
            timeVisible: true,
            secondsVisible: false,
          },
          crosshair: {
            vertLine: { color: isLight ? "#64748b" : "#64748b" },
            horzLine: { color: isLight ? "#64748b" : "#64748b" },
          },
        });

        const times = data.map((c) => candleToTime(c, interval));
        const closes = data.map((c) => Number(c.close));
        const last = data[data.length - 1];
        const lastTime = times[times.length - 1];

        let mainSeries: ISeriesApi<"Candlestick"> | ISeriesApi<"Line"> | ISeriesApi<"Area">;
        if (chartType === "candlestick") {
          mainSeries = chart.addCandlestickSeries({
            upColor: isLight ? "#2F7BF5" : "#1FC28B",
            downColor: isLight ? "#e0526c" : "#F2495C",
            borderUpColor: isLight ? "#2F7BF5" : "#1FC28B",
            borderDownColor: isLight ? "#e0526c" : "#F2495C",
            wickUpColor: isLight ? "#2F7BF5" : "#1FC28B",
            wickDownColor: isLight ? "#e0526c" : "#F2495C",
          });
          const chartData: CandlestickData[] = data.map((c, i) => ({
            time: times[i],
            open: Number(c.open),
            high: Number(c.high),
            low: Number(c.low),
            close: Number(c.close),
          }));
          mainSeries.setData(chartData);
          lastBarRef.current = {
            kind: "candle",
            time: lastTime,
            open: Number(last.open),
            high: Number(last.high),
            low: Number(last.low),
            close: Number(last.close),
          };
        } else {
          const lineData: LineData[] = data.map((c, i) => ({ time: times[i], value: Number(c.close) }));
          if (chartType === "area") {
            mainSeries = chart.addAreaSeries({
              lineColor: "#22c55e",
              topColor: "rgba(34, 197, 94, 0.4)",
              bottomColor: "rgba(34, 197, 94, 0)",
              lineWidth: 2,
            });
          } else {
            mainSeries = chart.addLineSeries({
              color: "#22c55e",
              lineWidth: 2,
            });
          }
          mainSeries.setData(lineData);
          lastBarRef.current = {
            kind: "ohlc",
            time: lastTime,
            value: Number(last.close),
          };
        }

        mainSeriesRef.current = mainSeries;

        const indicatorRefs: Array<ISeriesApi<"Line"> | ISeriesApi<"Histogram">> = [];
        for (const ind of indicators) {
          if (ind.type === "volume" && data.some((c) => (c as { volume?: number }).volume != null)) {
            const volSeries = chart.addHistogramSeries({
              color: "#64748b",
              priceFormat: { type: "volume" },
              priceScaleId: "volume",
            });
            chart.priceScale("volume").applyOptions({
              scaleMargins: { top: 0.85, bottom: 0 },
              borderVisible: false,
            });
            const volData: HistogramData[] = data.map((c, i) => ({
              time: times[i],
              value: Number((c as { volume?: number }).volume ?? 0),
              color: Number(c.close) >= Number(c.open) ? "rgba(34, 197, 94, 0.5)" : "rgba(239, 68, 68, 0.5)",
            }));
            volSeries.setData(volData);
            volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, borderVisible: true });
            indicatorRefs.push(volSeries);
          } else if (ind.type === "sma" && ind.period) {
            const vals = sma(closes, ind.period);
            const smaSeries = chart.addLineSeries({
              color: ind.color ?? "#f59e0b",
              lineWidth: 1,
            });
            smaSeries.setData(
              times.map((t, i) => ({ time: t, value: vals[i]! })).filter((_, i) => vals[i] != null)
            );
            indicatorRefs.push(smaSeries);
          } else if (ind.type === "ema" && ind.period) {
            const vals = ema(closes, ind.period);
            const emaSeries = chart.addLineSeries({
              color: ind.color ?? "#8b5cf6",
              lineWidth: 2,
              title: "",
              priceLineVisible: false,
              lastValueVisible: false,
            });
            emaSeries.setData(
              times.map((t, i) => ({ time: t, value: vals[i]! })).filter((_, i) => vals[i] != null)
            );
            indicatorRefs.push(emaSeries);
          } else if (ind.type === "vwap") {
            const vwapData = vwapFromBars(
              data.map((c) => ({
                high: Number(c.high),
                low: Number(c.low),
                close: Number(c.close),
                volume: (c as { volume?: number }).volume,
              })),
              times,
            );
            const vwapSeries = chart.addLineSeries({
              color: ind.color ?? "#06b6d4",
              lineWidth: 2,
              title: "VWAP",
            });
            vwapSeries.setData(vwapData.filter((d) => d.value != null && Number.isFinite(d.value)));
            indicatorRefs.push(vwapSeries);
          } else if (ind.type === "bollinger") {
            const p = ind.period ?? 20;
            const m = ind.stdDev ?? 2;
            const { upper, lower } = bollingerBands(closes, p, m);
            const upSeries = chart.addLineSeries({
              color: ind.color ?? "#94a3b8",
              lineWidth: 1,
              lineStyle: 2,
              title: `BB+ ${p}`,
            });
            upSeries.setData(
              times.map((t, i) => ({ time: t, value: upper[i]! })).filter((_, i) => upper[i] != null)
            );
            const loSeries = chart.addLineSeries({
              color: ind.color ?? "#94a3b8",
              lineWidth: 1,
              lineStyle: 2,
              title: `BB− ${p}`,
            });
            loSeries.setData(
              times.map((t, i) => ({ time: t, value: lower[i]! })).filter((_, i) => lower[i] != null)
            );
            indicatorRefs.push(upSeries);
            indicatorRefs.push(loSeries);
          }
        }
        indicatorSeriesRef.current = indicatorRefs;

        const identity = `${symbol}:${interval}`;
        if (viewIdentity.current === identity && viewportRef.current) {
          chart.timeScale().setVisibleLogicalRange(viewportRef.current);
        } else {
          chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, data.length - 100), to: data.length + 4 });
        }
        viewIdentity.current = identity;
        chartRef.current = chart;
        setError(null);
        setChartEpoch((e) => e + 1);
      })
      .catch((err) => {
        const msg = err?.response?.data?.detail ?? err?.message ?? "Failed to load chart data";
        setError(typeof msg === "string" ? msg : "Failed to load chart data");
      })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => {
      cancelled = true;
      if (chartRef.current) {
        viewportRef.current = chartRef.current.timeScale().getVisibleLogicalRange();
        chartRef.current.remove();
        chartRef.current = null;
        mainSeriesRef.current = null;
        indicatorSeriesRef.current = [];
        priceLineMapRef.current.clear();
        lastBarRef.current = null;
      }
    };
  }, [symbol, interval, chartType, daysToFetch, isLight, indKey, height, externalData]);

  /* Sync horizontal levels without destroying the chart */
  useEffect(() => {
    const series = mainSeriesRef.current;
    if (!series || !chartRef.current) return;

    const map = priceLineMapRef.current;
    const seen = new Set<string>();

    const mergedLines = [...priceLines, ...smcZoneLines];
    for (const pl of mergedLines) {
      seen.add(pl.id);
      const existing = map.get(pl.id);
      if (existing) {
        existing.applyOptions({
          price: pl.price,
          color: pl.color,
          title: pl.label,
          lineWidth: 2,
          lineStyle: 2,
          axisLabelVisible: pl.axisLabelVisible ?? true,
        });
      } else {
        const line = series.createPriceLine({
          price: pl.price,
          color: pl.color,
          lineWidth: 2,
          lineStyle: 2,
          axisLabelVisible: pl.axisLabelVisible ?? true,
          title: pl.label,
        });
        map.set(pl.id, line);
      }
    }

    for (const id of [...map.keys()]) {
      if (!seen.has(id)) {
        const line = map.get(id)!;
        series.removePriceLine(line);
        map.delete(id);
      }
    }
  }, [chartEpoch, priceLines, smcZoneLines]);

  /* Sync markers (buy/sell arrows) without destroying the chart */
  useEffect(() => {
    const series = mainSeriesRef.current;
    if (!series) return;
    const sorted = [...markers, ...smcMarkers].sort((a, b) => {
      const ta = typeof a.time === "number" ? a.time : 0;
      const tb = typeof b.time === "number" ? b.time : 0;
      return ta - tb;
    });
    (series as ISeriesApi<"Candlestick">).setMarkers(sorted);
  }, [chartEpoch, markers, smcMarkers]);

  /* Click chart to select a price for nearby order controls */
  useEffect(() => {
    const chart = chartRef.current;
    const series = mainSeriesRef.current;
    if (!chart || !series || !onChartPriceSelect) return;

    const handler = (param: { point?: { y: number } }) => {
      const y = param.point?.y;
      if (y == null) return;
      const price = series.coordinateToPrice(y);
      if (price != null && Number.isFinite(price) && price > 0) {
        onChartPriceSelect(Number(price));
      }
    };

    chart.subscribeClick(handler);
    return () => chart.unsubscribeClick(handler);
  }, [chartEpoch, onChartPriceSelect]);

  /* Live LTP — update last bar */
  useEffect(() => {
    if (liveLtp == null || !Number.isFinite(liveLtp) || liveLtp <= 0) return;
    const series = mainSeriesRef.current;
    const lb = lastBarRef.current;
    if (!series || !lb) return;
    // Do not overwrite an already closed candle with a tick from a later bar.
    // The owning snapshot poll supplies actual OHLCV for the next candle.
    const seconds = interval === "day" ? 86400 : interval === "minute" ? 60 : parseInt(interval, 10) * 60;
    const start = typeof lb.time === "number" ? lb.time : Date.parse(typeof lb.time === "string" ? lb.time : `${lb.time.year}-${lb.time.month}-${lb.time.day}`) / 1000;
    if (Date.now() / 1000 >= start + seconds) return;

    const ct = chartTypeRef.current;
    if (ct === "candlestick" && lb.kind === "candle") {
      const high = Math.max(lb.high, liveLtp);
      const low = Math.min(lb.low, liveLtp);
      const upd: CandlestickData = {
        time: lb.time,
        open: lb.open,
        high,
        low,
        close: liveLtp,
      };
      series.update(upd);
      lastBarRef.current = { kind: "candle", time: lb.time, open: lb.open, high, low, close: liveLtp };
    } else if ((ct === "line" || ct === "area") && lb.kind === "ohlc") {
      series.update({ time: lb.time, value: liveLtp });
      lastBarRef.current = { kind: "ohlc", time: lb.time, value: liveLtp };
    }
  }, [liveLtp, interval]);

  /* Drag-to-adjust price lines */
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !onPriceLineDragEnd) return;

    const draggable = priceLines.filter((p) => p.draggable);
    if (draggable.length === 0) return;

    let active: { lineId: string; signalId?: string } | null = null;
    let lastDragPrice: number | null = null;

    const hitTest = (clientY: number): { lineId: string; signalId?: string } | null => {
      const series = mainSeriesRef.current;
      if (!series) return null;
      const rect = container.getBoundingClientRect();
      const y = clientY - rect.top;
      let best: { lineId: string; signalId?: string; dist: number } | null = null;
      for (const pl of draggable) {
        const cy = series.priceToCoordinate(pl.price);
        if (cy == null) continue;
        const d = Math.abs(cy - y);
        if (d <= 16 && (!best || d < best.dist)) {
          best = { lineId: pl.id, signalId: pl.signalId, dist: d };
        }
      }
      return best ? { lineId: best.lineId, signalId: best.signalId } : null;
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const hit = hitTest(e.clientY);
      if (!hit) return;
      active = hit;
      lastDragPrice = null;
      try {
        container.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      e.preventDefault();
      e.stopPropagation();
    };

    const onMove = (e: PointerEvent) => {
      if (!active) return;
      const series = mainSeriesRef.current;
      if (!series) return;
      const rect = container.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const price = series.coordinateToPrice(y);
      if (price == null || !Number.isFinite(price)) return;
      lastDragPrice = price;
      const line = priceLineMapRef.current.get(active.lineId);
      if (line) {
        line.applyOptions({ price });
      }
    };

    const finish = (e: PointerEvent) => {
      if (!active) return;
      const a = active;
      active = null;
      try {
        container.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      const p = lastDragPrice;
      lastDragPrice = null;
      if (p != null && Number.isFinite(p)) {
        onPriceLineDragEnd({ lineId: a.lineId, signalId: a.signalId, price: p });
      }
    };

    container.addEventListener("pointerdown", onDown);
    container.addEventListener("pointermove", onMove);
    container.addEventListener("pointerup", finish);
    container.addEventListener("pointercancel", finish);

    return () => {
      container.removeEventListener("pointerdown", onDown);
      container.removeEventListener("pointermove", onMove);
      container.removeEventListener("pointerup", finish);
      container.removeEventListener("pointercancel", finish);
    };
  }, [chartEpoch, priceLines, onPriceLineDragEnd]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (chartRef.current && el.clientWidth > 0) {
        chartRef.current.applyOptions({ width: el.clientWidth });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const overlayBg = isLight ? "bg-white/95" : "bg-slate-900/95";

  return (
    <div className="relative w-full">
      <div ref={containerRef} className="rounded-lg overflow-hidden" style={{ minHeight: height }} />
      {loading && (
        <div
          className={`absolute inset-0 flex items-center justify-center ${overlayBg} rounded-lg`}
          style={{ minHeight: height }}
        >
          <div className="flex flex-col items-center gap-2">
            <div className="w-8 h-8 border-2 border-cyan-500 border-t-transparent rounded-full animate-spin" />
            <span className={`text-sm ${isLight ? "text-slate-600" : "text-slate-400"}`}>Loading chart...</span>
          </div>
        </div>
      )}
      {error && !loading && (
        <div
          className={`absolute inset-0 flex items-center justify-center ${overlayBg} rounded-lg`}
          style={{ minHeight: height }}
        >
          <div className="text-center p-4">
            <p className="text-red-500 text-sm">{error}</p>
          </div>
        </div>
      )}
    </div>
  );
}
