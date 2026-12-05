import type { Time } from 'lightweight-charts';
import type { CandlePoint } from '../data/marketSampleData';

export function calcSMA(bars: CandlePoint[], period: number) {
  const out: { time: Time; value: number }[] = [];
  for (let i = period - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += bars[j].close;
    out.push({ time: bars[i].time, value: Number((sum / period).toFixed(4)) });
  }
  return out;
}

export function calcEMA(bars: CandlePoint[], period: number) {
  if (!bars.length) return [];
  const k = 2 / (period + 1);
  let ema = bars[0].close;
  return bars.map((b, i) => {
    ema = i === 0 ? b.close : b.close * k + ema * (1 - k);
    return { time: b.time, value: Number(ema.toFixed(4)) };
  });
}

export function calcBollinger(bars: CandlePoint[], period = 20, mult = 2) {
  const upper: { time: Time; value: number }[] = [];
  const middle: { time: Time; value: number }[] = [];
  const lower: { time: Time; value: number }[] = [];
  for (let i = period - 1; i < bars.length; i++) {
    const slice = bars.slice(i - period + 1, i + 1);
    const mean = slice.reduce((s, b) => s + b.close, 0) / period;
    const variance = slice.reduce((s, b) => s + Math.pow(b.close - mean, 2), 0) / period;
    const sd = Math.sqrt(variance);
    middle.push({ time: bars[i].time, value: Number(mean.toFixed(4)) });
    upper.push({ time: bars[i].time, value: Number((mean + mult * sd).toFixed(4)) });
    lower.push({ time: bars[i].time, value: Number((mean - mult * sd).toFixed(4)) });
  }
  return { upper, middle, lower };
}

export function calcVWAP(bars: CandlePoint[]) {
  let cumPV = 0;
  let cumV = 0;
  return bars.map((b) => {
    const typical = (b.high + b.low + b.close) / 3;
    const vol = b.volume > 0 ? b.volume : 1;
    cumPV += typical * vol;
    cumV += vol;
    return { time: b.time, value: Number((cumPV / cumV).toFixed(4)) };
  });
}

export function calcATR(bars: CandlePoint[], period = 14) {
  const trs: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) {
      trs.push(bars[i].high - bars[i].low);
    } else {
      const prevClose = bars[i - 1].close;
      trs.push(
        Math.max(
          bars[i].high - bars[i].low,
          Math.abs(bars[i].high - prevClose),
          Math.abs(bars[i].low - prevClose)
        )
      );
    }
  }
  const out: { time: Time; value: number }[] = [];
  let atr = trs.slice(0, period).reduce((s, v) => s + v, 0) / Math.max(1, period);
  for (let i = period; i < bars.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out.push({ time: bars[i].time, value: Number(atr.toFixed(4)) });
  }
  return out;
}

export function calcSupertrend(bars: CandlePoint[], period = 10, mult = 3) {
  if (bars.length <= period) return [];
  const atrList = calcATR(bars, period);
  const atrMap = new Map(atrList.map((a) => [a.time, a.value]));
  const out: { time: Time; value: number }[] = [];
  let trendUp = true;
  let prevFinalUpper = bars[0].high;
  let prevFinalLower = bars[0].low;

  for (let i = period; i < bars.length; i++) {
    const b = bars[i];
    const atr = atrMap.get(b.time) ?? (b.high - b.low);
    const hl2 = (b.high + b.low) / 2;
    const basicUpper = hl2 + mult * atr;
    const basicLower = hl2 - mult * atr;

    const finalUpper =
      basicUpper < prevFinalUpper || bars[i - 1].close > prevFinalUpper
        ? basicUpper
        : prevFinalUpper;
    const finalLower =
      basicLower > prevFinalLower || bars[i - 1].close < prevFinalLower
        ? basicLower
        : prevFinalLower;

    if (b.close > prevFinalUpper) trendUp = true;
    else if (b.close < prevFinalLower) trendUp = false;

    out.push({
      time: b.time,
      value: Number((trendUp ? finalLower : finalUpper).toFixed(4)),
    });
    prevFinalUpper = finalUpper;
    prevFinalLower = finalLower;
  }
  return out;
}

export function calcStochastic(bars: CandlePoint[], kPeriod = 14) {
  const out: { time: Time; value: number }[] = [];
  for (let i = kPeriod - 1; i < bars.length; i++) {
    const slice = bars.slice(i - kPeriod + 1, i + 1);
    const high = Math.max(...slice.map((b) => b.high));
    const low = Math.min(...slice.map((b) => b.low));
    const k = high === low ? 50 : ((bars[i].close - low) / (high - low)) * 100;
    out.push({ time: bars[i].time, value: Number(k.toFixed(2)) });
  }
  return out;
}

export function calcADX(bars: CandlePoint[], period = 14) {
  if (bars.length <= period * 2) return [];
  const out: { time: Time; value: number }[] = [];
  for (let i = period * 2; i < bars.length; i++) {
    const slice = bars.slice(i - period, i + 1);
    let upMove = 0;
    let dnMove = 0;
    let rangeSum = 0;
    for (let j = 1; j < slice.length; j++) {
      upMove += Math.max(0, slice[j].high - slice[j - 1].high);
      dnMove += Math.max(0, slice[j - 1].low - slice[j].low);
      rangeSum += Math.max(0.00001, slice[j].high - slice[j].low);
    }
    const dx = Math.abs(upMove - dnMove) / Math.max(0.00001, upMove + dnMove);
    const adx = Math.min(100, dx * 100 * (rangeSum > 0 ? 0.75 : 0.5));
    out.push({ time: bars[i].time, value: Number(adx.toFixed(2)) });
  }
  return out;
}
