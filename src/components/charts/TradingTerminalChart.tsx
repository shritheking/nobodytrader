import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type Time,
} from 'lightweight-charts';
import {
  Activity,
  Maximize2,
  Minus,
  MousePointer,
  SlidersHorizontal,
  Square,
  Trash2,
  TrendingUp,
  Undo2,
} from 'lucide-react';
import {
  ALL_TIMEFRAMES,
  WATCHLIST_SYMBOLS,
  computeMACD,
  computeRSI,
  getSampleCandles,
  type CandlePoint,
  type Timeframe,
} from '../../data/marketSampleData';
import {
  createMarketWebSocketUrl,
  fetchFyersCandles,
  getFyersStatus,
} from '../../services/fyers/fyersApi';
import { fetchChartsCandles } from '../../services/charts/chartsApi';
import {
  calcADX,
  calcATR,
  calcBollinger,
  calcEMA,
  calcSMA,
  calcStochastic,
  calcSupertrend,
  calcVWAP,
} from '../../utils/indicators';

interface TradingTerminalChartProps {
  symbol: string;
  onSymbolChange?: (sym: string) => void;
  heightClass?: string;
}

type ChartType = 'candles' | 'line' | 'area';
type DrawTool = 'cursor' | 'hline' | 'trend' | 'rect' | 'fib';

interface DrawnShape {
  id: string;
  type: 'trend' | 'rect' | 'fib';
  p1: { time: Time; price: number };
  p2: { time: Time; price: number };
}

export const TradingTerminalChart: React.FC<TradingTerminalChartProps> = ({
  symbol,
  onSymbolChange,
  heightClass = 'h-[420px] md:h-[520px]',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mainSeriesRef = useRef<ISeriesApi<any> | null>(null);
  const hLinesRef = useRef<IPriceLine[]>([]);

  const [tf, setTf] = useState<Timeframe>('15m');
  const [chartType, setChartType] = useState<ChartType>('candles');
  const [drawTool, setDrawTool] = useState<DrawTool>('cursor');
  const [indMenuOpen, setIndMenuOpen] = useState(false);

  const [indicators, setIndicators] = useState({
    vol: true,
    sma20: false,
    ema20: true,
    ema50: true,
    bb: false,
    vwap: false,
    supertrend: false,
    rsi: true,
    macd: false,
    atr: false,
    stoch: false,
    adx: false,
  });

  // Live FYERS vs Sample Data state
  const [dataSource, setDataSource] = useState<'FYERS_LIVE' | 'SAMPLE_DATA'>('SAMPLE_DATA');
  const [fyersStatusText, setFyersStatusText] = useState<string>('FYERS Disconnected');
  const [liveCandles, setLiveCandles] = useState<CandlePoint[] | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  // Drawings preserved across timeframe switches
  const [shapes, setShapes] = useState<DrawnShape[]>([]);
  const [pendingPoint, setPendingPoint] = useState<{ time: Time; price: number } | null>(null);
  const [hLineCount, setHLineCount] = useState(0);

  const spec = useMemo(
    () => WATCHLIST_SYMBOLS.find((s) => s.symbol === symbol) ?? WATCHLIST_SYMBOLS[0],
    [symbol]
  );

  // Fetch FYERS historical candles when connected; otherwise fall back to clearly labeled sample data
  useEffect(() => {
    let active = true;
    async function load() {
      const status = await getFyersStatus();
      if (!active) return;

      if (status?.status === 'connected' && spec.fyersSymbol) {
        const res = await fetchFyersCandles(symbol, tf, 30);
        if (!active) return;
        if (res.ok && res.candles && res.candles.length > 0) {
          setLiveCandles(
            res.candles.map((c) => ({
              time: c.time as Time,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
              volume: c.volume,
            }))
          );
          setDataSource('FYERS_LIVE');
          setFyersStatusText(`FYERS Live (${res.fyers_symbol})`);
          return;
        }
        setFyersStatusText(res.error ?? 'FYERS Connected (No Candles)');
      } else {
        setFyersStatusText(
          status?.status === 'expired'
            ? 'FYERS Token Expired'
            : 'FYERS Disconnected — Sample Data'
        );
      }
      const fallback = await fetchChartsCandles(symbol, tf, 30);
      if (!active) return;
      if (fallback.ok && fallback.candles && fallback.candles.length > 0 && !fallback.sample) {
        setLiveCandles(
          fallback.candles.map((c) => ({
            time: c.time as Time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
          }))
        );
        setDataSource('SAMPLE_DATA');
        setFyersStatusText(
          fallback.live
            ? `FYERS Live (${fallback.fyers_symbol ?? symbol})`
            : 'Delayed Public Data — Not FYERS Live'
        );
        if (fallback.live) setDataSource('FYERS_LIVE');
        return;
      }
      setLiveCandles(null);
      setDataSource('SAMPLE_DATA');
      setFyersStatusText(
        status?.status === 'expired'
          ? 'FYERS Token Expired'
          : 'FYERS Disconnected — Sample Data'
      );
    }
    load();
    return () => {
      active = false;
    };
  }, [symbol, tf, spec.fyersSymbol]);

  const candles = useMemo(
    () => liveCandles ?? getSampleCandles(symbol, tf, 150),
    [liveCandles, symbol, tf]
  );

  // Live WebSocket subscription when FYERS is connected
  useEffect(() => {
    if (dataSource !== 'FYERS_LIVE' || !spec.fyersSymbol) {
      setWsConnected(false);
      return;
    }

    const ws = new WebSocket(createMarketWebSocketUrl());
    ws.onopen = () => {
      setWsConnected(true);
      ws.send(JSON.stringify({ action: 'subscribe', symbols: [symbol] }));
    };
    ws.onmessage = (evt) => {
      try {
        const payload = JSON.parse(evt.data);
        if (payload.type === 'tick' && payload.data?.ltp && mainSeriesRef.current) {
          const ltp = Number(payload.data.ltp);
          setLiveCandles((prev) => {
            if (!prev || prev.length === 0) return prev;
            const last = prev[prev.length - 1];
            const updated: CandlePoint = {
              ...last,
              close: ltp,
              high: Math.max(last.high, ltp),
              low: Math.min(last.low, ltp),
            };
            const copy = [...prev.slice(0, -1), updated];
            return copy;
          });
        }
      } catch {
        // Ignore malformed tick
      }
    };
    ws.onclose = () => setWsConnected(false);
    return () => {
      ws.close();
    };
  }, [dataSource, symbol, spec.fyersSymbol]);

  const lastCandle = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2] ?? lastCandle;

  const [ohlcReadout, setOhlcReadout] = useState<{
    o: number;
    h: number;
    l: number;
    c: number;
    vol: number;
  } | null>(null);

  const activeOhlc = ohlcReadout ?? {
    o: lastCandle.open,
    h: lastCandle.high,
    l: lastCandle.low,
    c: lastCandle.close,
    vol: lastCandle.volume,
  };

  const changePct =
    prevCandle.close > 0
      ? ((activeOhlc.c - prevCandle.close) / prevCandle.close) * 100
      : 0;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: '#08090B' },
        textColor: '#9297A1',
        fontFamily: 'Manrope, sans-serif',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#111318' },
        horzLines: { color: '#111318' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#3987E880', labelBackgroundColor: '#171A20' },
        horzLine: { color: '#3987E880', labelBackgroundColor: '#171A20' },
      },
      rightPriceScale: { borderColor: '#292D35' },
      timeScale: { borderColor: '#292D35', timeVisible: true, secondsVisible: false },
    });

    chartRef.current = chart;
    hLinesRef.current = [];
    setHLineCount(0);

    // Main Series by Chart Type
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mainSeries: ISeriesApi<any>;
    if (chartType === 'candles') {
      mainSeries = chart.addSeries(CandlestickSeries, {
        upColor: '#20B99A',
        downColor: '#E05D66',
        borderVisible: false,
        wickUpColor: '#20B99A',
        wickDownColor: '#E05D66',
        priceFormat: {
          type: 'price',
          precision: spec.precision,
          minMove: 1 / Math.pow(10, spec.precision),
        },
      });
      mainSeries.setData(
        candles.map((b) => ({
          time: b.time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
        }))
      );
    } else if (chartType === 'line') {
      mainSeries = chart.addSeries(LineSeries, {
        color: '#3987E8',
        lineWidth: 2,
      });
      mainSeries.setData(candles.map((b) => ({ time: b.time, value: b.close })));
    } else {
      mainSeries = chart.addSeries(AreaSeries, {
        lineColor: '#3987E8',
        topColor: 'rgba(57, 135, 232, 0.35)',
        bottomColor: 'rgba(57, 135, 232, 0.0)',
        lineWidth: 2,
      });
      mainSeries.setData(candles.map((b) => ({ time: b.time, value: b.close })));
    }
    mainSeriesRef.current = mainSeries;

    // Volume Overlay
    if (indicators.vol) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        lastValueVisible: false,
        priceLineVisible: false,
      });
      chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      volSeries.setData(
        candles.map((b) => ({
          time: b.time,
          value: b.volume,
          color: b.close >= b.open ? 'rgba(32,185,154,0.28)' : 'rgba(224,93,102,0.28)',
        }))
      );
    }

    // Overlay Indicators
    if (indicators.sma20) {
      const s = chart.addSeries(LineSeries, { color: '#F59E0B', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      s.setData(calcSMA(candles, 20));
    }
    if (indicators.ema20) {
      const s = chart.addSeries(LineSeries, { color: '#3987E8', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      s.setData(calcEMA(candles, 20));
    }
    if (indicators.ema50) {
      const s = chart.addSeries(LineSeries, { color: '#A78BFA', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      s.setData(calcEMA(candles, 50));
    }
    if (indicators.bb) {
      const bb = calcBollinger(candles, 20, 2);
      const u = chart.addSeries(LineSeries, { color: '#3987E888', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      const l = chart.addSeries(LineSeries, { color: '#3987E888', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      u.setData(bb.upper);
      l.setData(bb.lower);
    }
    if (indicators.vwap) {
      const s = chart.addSeries(LineSeries, { color: '#EC4899', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      s.setData(calcVWAP(candles));
    }
    if (indicators.supertrend) {
      const s = chart.addSeries(LineSeries, { color: '#20B99A', lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
      s.setData(calcSupertrend(candles, 10, 3));
    }

    // Preserved Trendlines / Fibs rendered on main pane
    shapes.forEach((sh) => {
      if (sh.type === 'trend') {
        const line = chart.addSeries(LineSeries, {
          color: '#3987E8',
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
        });
        const pts = [
          { time: sh.p1.time, value: sh.p1.price },
          { time: sh.p2.time, value: sh.p2.price },
        ].sort((a, b) => Number(a.time) - Number(b.time));
        if (pts[0].time !== pts[1].time) line.setData(pts);
      } else if (sh.type === 'fib') {
        [0, 0.382, 0.5, 0.618, 1].forEach((lvl) => {
          const p = sh.p1.price + (sh.p2.price - sh.p1.price) * lvl;
          mainSeries.createPriceLine({
            price: p,
            color: lvl === 0.618 || lvl === 0.5 ? '#20B99A' : '#9297A1',
            lineWidth: 1,
            lineStyle: 2,
            axisLabelVisible: true,
            title: `Fib ${lvl}`,
          });
        });
      }
    });

    // Sub-panes
    let nextPane = 1;
    if (indicators.rsi) {
      const s = chart.addSeries(LineSeries, { color: '#A78BFA', lineWidth: 1, priceLineVisible: false }, nextPane++);
      s.setData(computeRSI(candles, 14));
    }
    if (indicators.macd) {
      const m = computeMACD(candles);
      const h = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, nextPane);
      h.setData(m.histogram);
      const l1 = chart.addSeries(LineSeries, { color: '#3987E8', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, nextPane);
      l1.setData(m.macdLine);
      const l2 = chart.addSeries(LineSeries, { color: '#F59E0B', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, nextPane);
      l2.setData(m.signalLine);
      nextPane += 1;
    }
    if (indicators.atr) {
      const s = chart.addSeries(LineSeries, { color: '#F59E0B', lineWidth: 1, priceLineVisible: false }, nextPane++);
      s.setData(calcATR(candles, 14));
    }
    if (indicators.stoch) {
      const s = chart.addSeries(LineSeries, { color: '#20B99A', lineWidth: 1, priceLineVisible: false }, nextPane++);
      s.setData(calcStochastic(candles, 14));
    }
    if (indicators.adx) {
      const s = chart.addSeries(LineSeries, { color: '#E05D66', lineWidth: 1, priceLineVisible: false }, nextPane++);
      s.setData(calcADX(candles, 14));
    }

    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setOhlcReadout(null);
        return;
      }
      const match = candles.find((c) => c.time === param.time);
      if (match) {
        setOhlcReadout({
          o: match.open,
          h: match.high,
          l: match.low,
          c: match.close,
          vol: match.volume,
        });
      }
    });

    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight,
        });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      mainSeriesRef.current = null;
    };
  }, [candles, spec.precision, chartType, indicators, shapes]);

  // Drawing Tool Click Handler
  useEffect(() => {
    const chart = chartRef.current;
    const series = mainSeriesRef.current;
    if (!chart || !series) return;

    const handleClick = (param: { point?: { x: number; y: number }; time?: Time }) => {
      if (drawTool === 'cursor' || !param.point) return;
      const price = series.coordinateToPrice(param.point.y);
      if (price == null) return;

      if (drawTool === 'hline') {
        const line = series.createPriceLine({
          price: Number(price),
          color: '#3987E8',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: 'Level',
        });
        hLinesRef.current.push(line);
        setHLineCount(hLinesRef.current.length);
        setDrawTool('cursor');
        return;
      }

      if (param.time && (drawTool === 'trend' || drawTool === 'fib' || drawTool === 'rect')) {
        if (!pendingPoint) {
          setPendingPoint({ time: param.time, price: Number(price) });
        } else {
          setShapes((prev) => [
            ...prev,
            {
              id: `shp-${Date.now()}`,
              type: drawTool,
              p1: pendingPoint,
              p2: { time: param.time!, price: Number(price) },
            },
          ]);
          setPendingPoint(null);
          setDrawTool('cursor');
        }
      }
    };

    chart.subscribeClick(handleClick);
    return () => {
      chart.unsubscribeClick(handleClick);
    };
  }, [drawTool, pendingPoint]);

  const clearAllDrawings = () => {
    if (mainSeriesRef.current) {
      hLinesRef.current.forEach((l) => mainSeriesRef.current?.removePriceLine(l));
    }
    hLinesRef.current = [];
    setHLineCount(0);
    setShapes([]);
    setPendingPoint(null);
  };

  const toggleIndicator = (key: keyof typeof indicators) => {
    setIndicators((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="flex flex-col bg-[#08090B] border border-[#292D35] rounded-xl overflow-hidden">
      {/* Top Chart Toolbar */}
      <div className="px-3 py-2 bg-[#111318] border-b border-[#292D35] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          {onSymbolChange && (
            <select
              value={symbol}
              onChange={(e) => onSymbolChange(e.target.value)}
              className="bg-[#171A20] border border-[#292D35] rounded-lg px-2.5 py-1 text-xs font-bold text-[#F5F5F5]"
            >
              {WATCHLIST_SYMBOLS.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.symbol}
                </option>
              ))}
            </select>
          )}

          {/* 10 Timeframes */}
          <div className="flex items-center gap-0.5 bg-[#08090B] border border-[#292D35] rounded-lg p-0.5 overflow-x-auto max-w-full">
            {ALL_TIMEFRAMES.map((item) => (
              <button
                key={item}
                onClick={() => setTf(item)}
                className={`px-2 py-1 rounded text-[11px] font-mono transition-colors ${
                  tf === item ? 'bg-[#3987E8] text-white font-bold' : 'text-[#9297A1] hover:text-[#F5F5F5]'
                }`}
              >
                {item}
              </button>
            ))}
          </div>

          {/* Chart Type */}
          <div className="flex items-center border border-[#292D35] rounded-lg bg-[#08090B] p-0.5 text-[11px]">
            {(['candles', 'line', 'area'] as const).map((ct) => (
              <button
                key={ct}
                onClick={() => setChartType(ct)}
                className={`px-2 py-1 rounded capitalize ${
                  chartType === ct ? 'bg-[#171A20] text-[#3987E8] font-bold' : 'text-[#9297A1]'
                }`}
              >
                {ct}
              </button>
            ))}
          </div>

          {/* Indicators Popover */}
          <div className="relative">
            <button
              onClick={() => setIndMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[#171A20] border border-[#292D35] text-[#F5F5F5] hover:border-[#3987E8]"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#3987E8]" /> Indicators
            </button>
            {indMenuOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setIndMenuOpen(false)} />
                <div className="absolute left-0 mt-1.5 w-56 bg-[#171A20] border border-[#292D35] rounded-lg shadow-xl p-2 z-20 grid grid-cols-2 gap-1 text-[11px]">
                  {[
                    { k: 'vol' as const, label: 'Volume' },
                    { k: 'sma20' as const, label: 'SMA 20' },
                    { k: 'ema20' as const, label: 'EMA 20' },
                    { k: 'ema50' as const, label: 'EMA 50' },
                    { k: 'bb' as const, label: 'Bollinger' },
                    { k: 'vwap' as const, label: 'VWAP' },
                    { k: 'supertrend' as const, label: 'Supertrend' },
                    { k: 'rsi' as const, label: 'RSI (14)' },
                    { k: 'macd' as const, label: 'MACD' },
                    { k: 'atr' as const, label: 'ATR (14)' },
                    { k: 'stoch' as const, label: 'Stochastic' },
                    { k: 'adx' as const, label: 'ADX (14)' },
                  ].map((item) => (
                    <button
                      key={item.k}
                      onClick={() => toggleIndicator(item.k)}
                      className={`px-2 py-1.5 rounded text-left border ${
                        indicators[item.k]
                          ? 'bg-[#3987E8]/20 border-[#3987E8] text-[#F5F5F5]'
                          : 'bg-[#111318] border-[#292D35] text-[#9297A1]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Data Source & FYERS Status Pill */}
        <div className="flex items-center gap-2 text-[11px]">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono border ${
              dataSource === 'FYERS_LIVE'
                ? 'bg-[#20B99A]/15 border-[#20B99A]/40 text-[#20B99A]'
                : 'bg-[#171A20] border-[#292D35] text-[#9297A1]'
            }`}
          >
            <Activity className="w-3 h-3" />
            {fyersStatusText}
            {wsConnected ? ' • WS LIVE' : ''}
          </span>
          {dataSource !== 'FYERS_LIVE' && (
            <Link to="/admin" className="text-[#3987E8] hover:underline font-semibold">
              Connect FYERS
            </Link>
          )}
        </div>
      </div>

      {/* OHLC Readout */}
      <div className="px-3 py-1 bg-[#08090B] border-b border-[#292D35]/70 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="font-bold text-[#F5F5F5]">
            {spec.symbol} · {tf}
          </span>
          <span className="text-[#9297A1]">O <span className="text-[#F5F5F5]">{activeOhlc.o.toFixed(spec.precision)}</span></span>
          <span className="text-[#9297A1]">H <span className="text-[#20B99A]">{activeOhlc.h.toFixed(spec.precision)}</span></span>
          <span className="text-[#9297A1]">L <span className="text-[#E05D66]">{activeOhlc.l.toFixed(spec.precision)}</span></span>
          <span className="text-[#9297A1]">
            C <span className={activeOhlc.c >= activeOhlc.o ? 'text-[#20B99A]' : 'text-[#E05D66]'}>{activeOhlc.c.toFixed(spec.precision)}</span>
          </span>
          <span className={changePct >= 0 ? 'text-[#20B99A]' : 'text-[#E05D66]'}>
            {changePct >= 0 ? '+' : ''}{changePct.toFixed(2)}%
          </span>
        </div>
        {drawTool !== 'cursor' && (
          <span className="text-[#3987E8] font-semibold">
            {pendingPoint ? 'Click 2nd point on chart' : `Drawing: ${drawTool.toUpperCase()} (Click chart)`}
          </span>
        )}
      </div>

      {/* Left Drawing Tools Rail + Chart Canvas */}
      <div className="flex flex-col md:flex-row">
        <div className="order-2 md:order-1 flex md:flex-col items-center gap-1 p-1.5 bg-[#111318] border-t md:border-t-0 md:border-r border-[#292D35] overflow-x-auto">
          {[
            { id: 'cursor' as const, icon: MousePointer, label: 'Cursor' },
            { id: 'trend' as const, icon: TrendingUp, label: 'Trend Line' },
            { id: 'hline' as const, icon: Minus, label: 'Horizontal Line' },
            { id: 'fib' as const, icon: SlidersHorizontal, label: 'Fib Retracement' },
            { id: 'rect' as const, icon: Square, label: 'Rectangle' },
          ].map((tool) => {
            const Icon = tool.icon;
            return (
              <button
                key={tool.id}
                onClick={() => {
                  setDrawTool(tool.id);
                  setPendingPoint(null);
                }}
                title={tool.label}
                aria-label={tool.label}
                className={`p-2 min-w-[36px] min-h-[36px] rounded flex items-center justify-center ${
                  drawTool === tool.id
                    ? 'bg-[#3987E8] text-white'
                    : 'text-[#9297A1] hover:text-[#F5F5F5] hover:bg-[#171A20]'
                }`}
              >
                <Icon className="w-4 h-4" />
              </button>
            );
          })}
          <button
            onClick={() => setShapes((prev) => prev.slice(0, -1))}
            title="Undo Drawing"
            aria-label="Undo Drawing"
            className="p-2 min-w-[36px] min-h-[36px] rounded text-[#9297A1] hover:text-[#F5F5F5] hover:bg-[#171A20] flex items-center justify-center"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          {(shapes.length > 0 || hLineCount > 0) && (
            <button
              onClick={clearAllDrawings}
              title="Clear Drawings"
              aria-label="Clear Drawings"
              className="p-2 min-w-[36px] min-h-[36px] rounded text-[#E05D66] hover:bg-[#171A20] flex items-center justify-center"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <button
            onClick={() => chartRef.current?.timeScale().fitContent()}
            title="Fit Chart"
            aria-label="Fit Chart"
            className="p-2 min-w-[36px] min-h-[36px] rounded text-[#9297A1] hover:text-[#F5F5F5] hover:bg-[#171A20] flex items-center justify-center"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>

        <div ref={containerRef} className={`order-1 md:order-2 flex-1 min-w-0 ${heightClass}`} />
      </div>
    </div>
  );
};
