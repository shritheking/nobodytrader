import type { AIAnalysisReport, ChallengeConfig, SimulatedTrade } from '../../types';

/**
 * AI Trader Performance Analyst Service
 *
 * Currently uses a deterministic, rule-based simulated analysis engine computed
 * directly from the trader's Practice Arena journal.
 * Connect a real LLM backend via `/api/ai-analyst` when deploying with API keys.
 */
export function generateSimulatedAIReport(
  trades: SimulatedTrade[],
  config: ChallengeConfig
): AIAnalysisReport {
  const totalTrades = trades.length;
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl < 0);

  const winRatePct = totalTrades > 0 ? (wins.length / totalTrades) * 100 : 0;
  const grossProfit = wins.reduce((sum, t) => sum + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((sum, t) => sum + t.pnl, 0));
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 3.0 : 0;

  const avgRR =
    totalTrades > 0
      ? trades.reduce((sum, t) => sum + t.rrRatio, 0) / totalTrades
      : 0;

  const violations = trades.filter(
    (t) => Boolean(t.ruleViolation) || t.riskPercent > config.maxRiskPerTradePct
  );

  // Calculate running drawdown
  let peak = config.accountSize;
  let equity = config.accountSize;
  let maxDdPct = 0;
  for (const t of trades) {
    equity += t.pnl;
    if (equity > peak) peak = equity;
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDdPct) maxDdPct = dd;
  }

  const disciplineScore = Math.max(35, Math.min(98, Math.round(92 - violations.length * 14)));
  const riskScore = Math.max(
    40,
    Math.min(96, Math.round(90 - violations.length * 12 - maxDdPct * 2.5))
  );
  const winRateScore = Math.max(30, Math.min(95, Math.round(winRatePct * 1.25)));
  const rrScore = Math.max(35, Math.min(96, Math.round(avgRR * 34)));
  const drawdownScore = Math.max(30, Math.min(98, Math.round(100 - maxDdPct * 8)));
  const consistencyScore = totalTrades >= 5 ? Math.min(92, Math.round((profitFactor / 2.5) * 80)) : 58;
  const frequencyScore = totalTrades >= 3 && totalTrades <= 25 ? 84 : totalTrades > 25 ? 65 : 52;
  const adherenceScore = Math.max(30, Math.min(100, 100 - violations.length * 18));

  const overallScore =
    totalTrades === 0
      ? 0
      : Math.round(
          (disciplineScore +
            riskScore +
            winRateScore +
            rrScore +
            drawdownScore +
            consistencyScore +
            frequencyScore +
            adherenceScore) /
            8
        );

  const strengths: string[] = [];
  const weaknesses: string[] = [];
  const suggestions: string[] = [];

  if (avgRR >= 1.8) {
    strengths.push(`Strong Risk-to-Reward execution averaging 1:${avgRR.toFixed(2)} across logged trades.`);
  } else {
    weaknesses.push(`Average Risk-to-Reward (${avgRR.toFixed(2)}R) is below the 1:2.0 SMC/ICT benchmark.`);
    suggestions.push('Target opposing liquidity pools or higher-timeframe FVG boundaries for at least 1:2.0 R:R.');
  }

  if (violations.length === 0 && totalTrades > 0) {
    strengths.push(`Zero risk-per-trade rule breaches (stayed within ${config.maxRiskPerTradePct}% cap).`);
  } else if (violations.length > 0) {
    weaknesses.push(`${violations.length} rule violation(s) detected exceeding the ${config.maxRiskPerTradePct}% per-trade risk cap.`);
    suggestions.push('Use the Lot Size Calculator before every entry to lock risk strictly at 0.5%–1.0%.');
  }

  if (winRatePct >= 50) {
    strengths.push(`Healthy ${winRatePct.toFixed(1)}% win rate with ${profitFactor.toFixed(2)} profit factor.`);
  } else if (totalTrades > 0) {
    weaknesses.push(`Win rate (${winRatePct.toFixed(1)}%) indicates premature entries before displacement confirmation.`);
    suggestions.push('Wait for a clear M15/M5 Market Structure Shift (MSS) inside London or NY Killzones.');
  }

  if (maxDdPct <= 2.5 && totalTrades > 0) {
    strengths.push(`Tight drawdown control (max ${maxDdPct.toFixed(2)}% vs ${config.maxOverallDrawdownPct}% limit).`);
  } else if (totalTrades > 0) {
    weaknesses.push(`Peak-to-trough drawdown reached ${maxDdPct.toFixed(2)}%, compressing funded buffer.`);
    suggestions.push('Implement a personal 2-loss daily circuit breaker to protect funded challenge equity.');
  }

  if (totalTrades === 0) {
    suggestions.push('Log your first simulated trades in the Funded Practice Arena to generate a personalized score.');
  } else {
    suggestions.push('Review your London vs New York session expectancy weekly and eliminate low-probability Asia chop.');
  }

  return {
    generatedAt: new Date().toISOString(),
    isSimulated: true,
    overallScore,
    metrics: {
      discipline: disciplineScore,
      riskManagement: riskScore,
      winRate: winRateScore,
      consistency: consistencyScore,
      drawdownControl: drawdownScore,
      riskReward: rrScore,
      tradingFrequency: frequencyScore,
      ruleAdherence: adherenceScore,
    },
    strengths: strengths.length > 0 ? strengths : ['Waiting for sufficient simulated trade data.'],
    weaknesses: weaknesses.length > 0 ? weaknesses : ['No major structural weaknesses flagged yet.'],
    suggestions,
    weeklySummary:
      totalTrades > 0
        ? `Evaluated ${totalTrades} simulated trades on ${config.name}. Net P&L: ${
            equity - config.accountSize >= 0 ? '+' : ''
          }$${(equity - config.accountSize).toFixed(2)} with a ${winRatePct.toFixed(1)}% win rate and ${profitFactor.toFixed(2)} profit factor.`
        : 'No trades logged in the current evaluation window.',
    riskAssessment:
      violations.length === 0
        ? `LOW RISK PROFILE — Position sizing aligns with ${config.maxRiskPerTradePct}% per-trade and ${config.maxDailyDrawdownPct}% daily drawdown limits.`
        : `ELEVATED RISK ALERT — ${violations.length} trade(s) breached funded risk rules. Immediate lot-size standardization recommended.`,
    ruleViolationsCount: violations.length,
  };
}

/**
 * Placeholder for future live AI provider integration (e.g., Gemini / OpenAI via secure backend).
 */
export async function requestExternalAIAnalysis(
  trades: SimulatedTrade[],
  config: ChallengeConfig
): Promise<AIAnalysisReport> {
  // Never call external AI keys directly from browser; route through backend API when configured.
  return Promise.resolve(generateSimulatedAIReport(trades, config));
}
