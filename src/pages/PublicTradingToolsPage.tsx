import React from 'react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { TradingCalculatorsSuite } from '../components/tools/TradingCalculatorsSuite';

export const PublicTradingToolsPage: React.FC = () => {
  return (
    <TerminalShell>
      <div className="space-y-3">
        <div className="term-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
            Markets &amp; Institutional Risk Calculators
          </span>
          <span className="text-[11px] font-mono text-[#929BA8]">
            Lot Size • Pip Value • Margin • R:R • Position Size • Compounding • Session Clock • Calendar
          </span>
        </div>
        <TradingCalculatorsSuite />
      </div>
    </TerminalShell>
  );
};
