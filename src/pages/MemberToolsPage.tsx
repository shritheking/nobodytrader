import React from 'react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { TradingCalculatorsSuite } from '../components/tools/TradingCalculatorsSuite';

export const MemberToolsPage: React.FC = () => {
  return (
    <TerminalShell>
      <div className="space-y-3">
        <div className="term-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
            Trading Calculators &amp; Session Terminal
          </span>
          <span className="text-[11px] font-mono text-[#929BA8]">RISK DESK</span>
        </div>
        <TradingCalculatorsSuite />
      </div>
    </TerminalShell>
  );
};
