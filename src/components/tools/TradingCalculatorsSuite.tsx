import React, { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { SAMPLE_ECONOMIC_EVENTS } from '../../data/mockData';

type ToolTab =
  | 'lot'
  | 'pip'
  | 'margin'
  | 'rr'
  | 'position'
  | 'compounding'
  | 'clock'
  | 'calendar';

const PAIR_PRESETS: Record<string, { pipValuePerStdLot: number; defaultPrice: number; pipMultiplier: number }> = {
  'EUR/USD': { pipValuePerStdLot: 10, defaultPrice: 1.085, pipMultiplier: 10000 },
  'GBP/USD': { pipValuePerStdLot: 10, defaultPrice: 1.268, pipMultiplier: 10000 },
  'AUD/USD': { pipValuePerStdLot: 10, defaultPrice: 0.654, pipMultiplier: 10000 },
  'USD/JPY': { pipValuePerStdLot: 6.65, defaultPrice: 151.2, pipMultiplier: 100 },
  'XAU/USD': { pipValuePerStdLot: 10, defaultPrice: 2650.0, pipMultiplier: 10 },
};

export const TradingCalculatorsSuite: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ToolTab>('lot');

  const [lotBalance, setLotBalance] = useState(10000);
  const [lotRiskPct, setLotRiskPct] = useState(1.0);
  const [lotSlPips, setLotSlPips] = useState(20);
  const [lotPair, setLotPair] = useState('EUR/USD');

  const lotResult = useMemo(() => {
    const riskUSD = (lotBalance * lotRiskPct) / 100;
    const pipVal = PAIR_PRESETS[lotPair]?.pipValuePerStdLot ?? 10;
    const lots = lotSlPips > 0 ? riskUSD / (lotSlPips * pipVal) : 0;
    return {
      riskUSD,
      standardLots: lots,
      miniLots: lots * 10,
      microLots: lots * 100,
    };
  }, [lotBalance, lotRiskPct, lotSlPips, lotPair]);

  const [pipPair, setPipPair] = useState('EUR/USD');
  const [pipLots, setPipLots] = useState(1.0);
  const [pipCount, setPipCount] = useState(25);
  const pipValueResult = useMemo(() => {
    const base = PAIR_PRESETS[pipPair]?.pipValuePerStdLot ?? 10;
    const perPip = base * pipLots;
    return { perPip, totalMove: perPip * pipCount };
  }, [pipPair, pipLots, pipCount]);

  const [marginPair, setMarginPair] = useState('EUR/USD');
  const [marginLots, setMarginLots] = useState(1.0);
  const [leverage, setLeverage] = useState(100);
  const marginResult = useMemo(() => {
    const price = PAIR_PRESETS[marginPair]?.defaultPrice ?? 1.085;
    const contractSize = marginPair === 'XAU/USD' ? 100 : 100000;
    const notional = marginLots * contractSize * (marginPair === 'USD/JPY' ? 1 : price);
    return { notional, requiredMargin: leverage > 0 ? notional / leverage : 0 };
  }, [marginPair, marginLots, leverage]);

  const [rrEntry, setRrEntry] = useState(1.085);
  const [rrSl, setRrSl] = useState(1.083);
  const [rrTp, setRrTp] = useState(1.091);
  const [rrPair, setRrPair] = useState('EUR/USD');
  const rrResult = useMemo(() => {
    const mult = PAIR_PRESETS[rrPair]?.pipMultiplier ?? 10000;
    const riskPips = Math.abs(rrEntry - rrSl) * mult;
    const rewardPips = Math.abs(rrTp - rrEntry) * mult;
    const ratio = riskPips > 0 ? rewardPips / riskPips : 0;
    const breakevenWinRate = ratio > 0 ? (1 / (1 + ratio)) * 100 : 100;
    return { riskPips, rewardPips, ratio, breakevenWinRate };
  }, [rrEntry, rrSl, rrTp, rrPair]);

  const [posCapital, setPosCapital] = useState(50000);
  const [posRiskPct, setPosRiskPct] = useState(0.5);
  const [posEntry, setPosEntry] = useState(1.268);
  const [posSl, setPosSl] = useState(1.2655);
  const posResult = useMemo(() => {
    const riskDollars = (posCapital * posRiskPct) / 100;
    const slPips = Math.abs(posEntry - posSl) * 10000;
    const lots = slPips > 0 ? riskDollars / (slPips * 10) : 0;
    const units = Math.round(lots * 100000);
    return { riskDollars, slPips, lots, units };
  }, [posCapital, posRiskPct, posEntry, posSl]);

  const [compStart, setCompStart] = useState(5000);
  const [compMonthlyPct, setCompMonthlyPct] = useState(6);
  const [compMonths, setCompMonths] = useState(12);
  const [compDeposit, setCompDeposit] = useState(200);
  const compSeries = useMemo(() => {
    const data = [{ month: 'M0', balance: compStart }];
    let bal = compStart;
    for (let m = 1; m <= compMonths; m++) {
      bal = bal * (1 + compMonthlyPct / 100) + compDeposit;
      data.push({ month: `M${m}`, balance: Math.round(bal) });
    }
    return data;
  }, [compStart, compMonthlyPct, compMonths, compDeposit]);

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const utcHour = now.getUTCHours() + now.getUTCMinutes() / 60;
  const sessionsClock = [
    {
      name: 'Asia / Tokyo',
      windowUTC: '00:00 – 09:00 UTC',
      istWindow: '05:30 – 14:30 IST',
      isOpen: utcHour >= 0 && utcHour < 9,
      tz: 'Asia/Tokyo',
    },
    {
      name: 'London Session',
      windowUTC: '07:00 – 16:00 UTC',
      istWindow: '12:30 – 21:30 IST',
      isOpen: utcHour >= 7 && utcHour < 16,
      tz: 'Europe/London',
    },
    {
      name: 'New York Session',
      windowUTC: '12:00 – 21:00 UTC',
      istWindow: '17:30 – 02:30 IST',
      isOpen: utcHour >= 12 && utcHour < 21,
      tz: 'America/New_York',
    },
  ];
  const isOverlap = utcHour >= 12 && utcHour < 16;

  const [calCurrency, setCalCurrency] = useState<string>('ALL');
  const [calImpact, setCalImpact] = useState<string>('ALL');
  const filteredEvents = SAMPLE_ECONOMIC_EVENTS.filter((ev) => {
    if (calCurrency !== 'ALL' && ev.currency !== calCurrency) return false;
    if (calImpact !== 'ALL' && ev.impact !== calImpact) return false;
    return true;
  });

  const tabs: { id: ToolTab; label: string }[] = [
    { id: 'lot', label: 'Lot Size' },
    { id: 'pip', label: 'Pip Value' },
    { id: 'margin', label: 'Margin' },
    { id: 'rr', label: 'Risk / Reward' },
    { id: 'position', label: 'Position Size' },
    { id: 'compounding', label: 'Compounding' },
    { id: 'clock', label: 'Session Clock' },
    { id: 'calendar', label: 'Economic Calendar' },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1 border-b border-[#303743] pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-3 py-1.5 rounded-[3px] text-xs font-medium border ${
              activeTab === t.id
                ? 'bg-[#2585D6] border-[#2585D6] text-white'
                : 'bg-[#171B22] border-[#303743] text-[#929BA8] hover:text-[#E6EAF0]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'lot' && (
        <div className="grid lg:grid-cols-12 gap-3">
          <div className="lg:col-span-8 term-surface p-4 grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Pair</label>
              <select value={lotPair} onChange={(e) => setLotPair(e.target.value)} className="term-input">
                {Object.keys(PAIR_PRESETS).map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Account Balance ($)</label>
              <input
                type="number"
                value={lotBalance}
                onChange={(e) => setLotBalance(Number(e.target.value) || 0)}
                className="term-input font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Risk (%)</label>
              <input
                type="number"
                step="0.1"
                value={lotRiskPct}
                onChange={(e) => setLotRiskPct(Number(e.target.value) || 0)}
                className="term-input font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Stop Loss (Pips)</label>
              <input
                type="number"
                value={lotSlPips}
                onChange={(e) => setLotSlPips(Number(e.target.value) || 0)}
                className="term-input font-mono"
              />
            </div>
          </div>
          <div className="lg:col-span-4 term-panel p-4 flex flex-col justify-between">
            <div>
              <span className="text-[10px] font-mono uppercase text-[#929BA8]">Standard Lots</span>
              <p className="text-3xl font-mono font-bold text-[#2585D6] mt-1">
                {lotResult.standardLots.toFixed(2)} Lots
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2 pt-3 border-t border-[#303743] text-xs font-mono">
              <div>
                <span className="text-[10px] text-[#929BA8] block">Risk</span>
                <span className="text-[#EF5350] font-bold">${lotResult.riskUSD.toFixed(2)}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#929BA8] block">Mini</span>
                <span>{lotResult.miniLots.toFixed(2)}</span>
              </div>
              <div>
                <span className="text-[10px] text-[#929BA8] block">Micro</span>
                <span>{lotResult.microLots.toFixed(1)}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'pip' && (
        <div className="grid lg:grid-cols-12 gap-3">
          <div className="lg:col-span-8 term-surface p-4 grid sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Instrument</label>
              <select value={pipPair} onChange={(e) => setPipPair(e.target.value)} className="term-input">
                {Object.keys(PAIR_PRESETS).map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Lot Size</label>
              <input
                type="number"
                step="0.01"
                value={pipLots}
                onChange={(e) => setPipLots(Number(e.target.value) || 0)}
                className="term-input font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Pips</label>
              <input
                type="number"
                value={pipCount}
                onChange={(e) => setPipCount(Number(e.target.value) || 0)}
                className="term-input font-mono"
              />
            </div>
          </div>
          <div className="lg:col-span-4 term-panel p-4 space-y-2 font-mono">
            <div>
              <span className="text-[10px] text-[#929BA8] block">Per 1 Pip</span>
              <span className="text-2xl font-bold text-[#2585D6]">${pipValueResult.perPip.toFixed(2)}</span>
            </div>
            <div className="pt-2 border-t border-[#303743]">
              <span className="text-[10px] text-[#929BA8] block">For {pipCount} Pips</span>
              <span className="text-lg font-bold text-[#26A69A]">${pipValueResult.totalMove.toFixed(2)}</span>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'margin' && (
        <div className="grid lg:grid-cols-12 gap-3">
          <div className="lg:col-span-8 term-surface p-4 grid sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Pair</label>
              <select value={marginPair} onChange={(e) => setMarginPair(e.target.value)} className="term-input">
                {Object.keys(PAIR_PRESETS).map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Lots</label>
              <input
                type="number"
                step="0.01"
                value={marginLots}
                onChange={(e) => setMarginLots(Number(e.target.value) || 0)}
                className="term-input font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Leverage</label>
              <select value={leverage} onChange={(e) => setLeverage(Number(e.target.value))} className="term-input font-mono">
                {[10, 30, 50, 100, 200, 500].map((l) => (
                  <option key={l} value={l}>1 : {l}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="lg:col-span-4 term-panel p-4 space-y-2 font-mono">
            <div>
              <span className="text-[10px] text-[#929BA8] block">Required Margin</span>
              <span className="text-2xl font-bold text-[#E6EAF0]">
                ${marginResult.requiredMargin.toLocaleString(undefined, { maximumFractionDigits: 2 })}
              </span>
            </div>
            <div className="pt-2 border-t border-[#303743]">
              <span className="text-[10px] text-[#929BA8] block">Notional Value</span>
              <span className="text-sm text-[#2585D6]">
                ${marginResult.notional.toLocaleString(undefined, { maximumFractionDigits: 0 })}
              </span>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'rr' && (
        <div className="grid lg:grid-cols-12 gap-3">
          <div className="lg:col-span-8 term-surface p-4 grid sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Pair</label>
              <select value={rrPair} onChange={(e) => setRrPair(e.target.value)} className="term-input">
                {Object.keys(PAIR_PRESETS).map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Entry</label>
              <input type="number" step="0.0001" value={rrEntry} onChange={(e) => setRrEntry(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Stop Loss</label>
              <input type="number" step="0.0001" value={rrSl} onChange={(e) => setRrSl(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Take Profit</label>
              <input type="number" step="0.0001" value={rrTp} onChange={(e) => setRrTp(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
          </div>
          <div className="lg:col-span-4 term-panel p-4 font-mono space-y-2">
            <span className="text-[10px] text-[#929BA8] block">Risk : Reward</span>
            <p className="text-2xl font-bold text-[#2585D6]">1 : {rrResult.ratio.toFixed(2)}</p>
            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#303743] text-[11px]">
              <span className="text-[#EF5350]">{rrResult.riskPips.toFixed(1)}p SL</span>
              <span className="text-[#26A69A]">{rrResult.rewardPips.toFixed(1)}p TP</span>
              <span>BE {rrResult.breakevenWinRate.toFixed(1)}%</span>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'position' && (
        <div className="grid lg:grid-cols-12 gap-3">
          <div className="lg:col-span-8 term-surface p-4 grid sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Equity ($)</label>
              <input type="number" value={posCapital} onChange={(e) => setPosCapital(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Risk %</label>
              <input type="number" step="0.1" value={posRiskPct} onChange={(e) => setPosRiskPct(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Entry</label>
              <input type="number" step="0.0001" value={posEntry} onChange={(e) => setPosEntry(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Stop Loss</label>
              <input type="number" step="0.0001" value={posSl} onChange={(e) => setPosSl(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
          </div>
          <div className="lg:col-span-4 term-panel p-4 font-mono space-y-2">
            <span className="text-[10px] text-[#929BA8] block">Position Size</span>
            <p className="text-2xl font-bold text-[#E6EAF0]">{posResult.lots.toFixed(2)} Lots</p>
            <p className="text-xs text-[#929BA8]">{posResult.units.toLocaleString()} Units • Risk ${posResult.riskDollars.toFixed(2)}</p>
          </div>
        </div>
      )}

      {activeTab === 'compounding' && (
        <div className="grid lg:grid-cols-12 gap-3">
          <div className="lg:col-span-4 term-surface p-4 space-y-2.5">
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Starting Capital ($)</label>
              <input type="number" value={compStart} onChange={(e) => setCompStart(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Monthly Return (%)</label>
              <input type="number" step="0.5" value={compMonthlyPct} onChange={(e) => setCompMonthlyPct(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Months</label>
              <input type="number" min={1} max={60} value={compMonths} onChange={(e) => setCompMonths(Math.min(60, Math.max(1, Number(e.target.value) || 1)))} className="term-input font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[#929BA8] mb-1">Monthly Deposit ($)</label>
              <input type="number" value={compDeposit} onChange={(e) => setCompDeposit(Number(e.target.value) || 0)} className="term-input font-mono" />
            </div>
            <div className="pt-2 border-t border-[#303743] font-mono">
              <span className="text-[10px] text-[#929BA8] block">Projected Equity</span>
              <span className="text-xl font-bold text-[#26A69A]">
                ${compSeries[compSeries.length - 1]?.balance.toLocaleString()}
              </span>
            </div>
          </div>
          <div className="lg:col-span-8 term-surface p-4">
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={compSeries}>
                  <CartesianGrid stroke="#1D222B" />
                  <XAxis dataKey="month" stroke="#929BA8" fontSize={11} />
                  <YAxis stroke="#929BA8" fontSize={11} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#101318',
                      borderColor: '#303743',
                      borderRadius: '3px',
                      fontSize: '11px',
                    }}
                  />
                  <Area type="monotone" dataKey="balance" stroke="#2585D6" strokeWidth={2} fill="#2585D622" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'clock' && (
        <div className="space-y-3">
          <div className="term-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
            <span>IST: {now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true })}</span>
            <span className={isOverlap ? 'text-[#26A69A] font-bold' : 'text-[#929BA8]'}>
              {isOverlap ? 'LONDON–NY OVERLAP ACTIVE' : 'STANDARD SESSION'}
            </span>
          </div>
          <div className="grid md:grid-cols-3 gap-3">
            {sessionsClock.map((s) => (
              <div key={s.name} className="term-panel p-3 space-y-1 font-mono">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold font-sans text-[#E6EAF0]">{s.name}</span>
                  <span className={`text-[10px] font-bold ${s.isOpen ? 'text-[#26A69A]' : 'text-[#929BA8]'}`}>
                    {s.isOpen ? 'OPEN' : 'CLOSED'}
                  </span>
                </div>
                <p className="text-xl font-bold text-[#2585D6]">
                  {now.toLocaleTimeString('en-GB', { timeZone: s.tz, hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </p>
                <p className="text-[10px] text-[#929BA8]">{s.windowUTC} • {s.istWindow}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'calendar' && (
        <div className="term-surface p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-mono text-[#EAB308]">
              SAMPLE ECONOMIC CALENDAR DATA
            </span>
            <div className="flex gap-2">
              <select value={calCurrency} onChange={(e) => setCalCurrency(e.target.value)} className="term-input w-auto">
                <option value="ALL">All CCY</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
                <option value="INR">INR</option>
              </select>
              <select value={calImpact} onChange={(e) => setCalImpact(e.target.value)} className="term-input w-auto">
                <option value="ALL">All Impact</option>
                <option value="High">High</option>
                <option value="Medium">Medium</option>
              </select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr>
                  <th className="term-table-th">Time</th>
                  <th className="term-table-th">CCY</th>
                  <th className="term-table-th">Impact</th>
                  <th className="term-table-th">Event</th>
                  <th className="term-table-th">Forecast</th>
                  <th className="term-table-th">Previous</th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-[#1D222B]">
                    <td className="term-table-td font-mono">{ev.timeIST}</td>
                    <td className="term-table-td font-mono font-bold">{ev.currency}</td>
                    <td className={`term-table-td font-mono ${ev.impact === 'High' ? 'text-[#EF5350]' : 'text-[#EAB308]'}`}>
                      {ev.impact}
                    </td>
                    <td className="term-table-td">{ev.title}</td>
                    <td className="term-table-td font-mono">{ev.forecast}</td>
                    <td className="term-table-td font-mono text-[#929BA8]">{ev.previous}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
