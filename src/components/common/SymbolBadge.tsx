import React from 'react';

// Inline monogram badges for currencies / symbols. No hotlinked or
// copyrighted logos: each badge is a simple two-tone disc pair (for pairs)
// or a monogram disc, drawn with CSS/SVG only.

const CURRENCY: Record<string, { code: string; color: string; glyph: string }> = {
  EUR: { code: 'EUR', color: '#2B5EA7', glyph: '€' },
  USD: { code: 'USD', color: '#1F7A4D', glyph: '$' },
  GBP: { code: 'GBP', color: '#5B2D8E', glyph: '£' },
  JPY: { code: 'JPY', color: '#B03A3A', glyph: '¥' },
  INR: { code: 'INR', color: '#D97A16', glyph: '₹' },
  XAU: { code: 'XAU', color: '#B8860B', glyph: 'Au' },
  BTC: { code: 'BTC', color: '#E08A00', glyph: '₿' },
};

const MONOGRAMS: Record<string, { label: string; color: string }> = {
  'NIFTY 50': { label: 'N50', color: '#1D4ED8' },
  BANKNIFTY: { label: 'BN', color: '#0E7490' },
  FINNIFTY: { label: 'FN', color: '#0369A1' },
  SENSEX: { label: 'SX', color: '#9D2C2C' },
  RELIANCE: { label: 'RIL', color: '#14532D' },
  TCS: { label: 'TCS', color: '#6D28D9' },
  HDFCBANK: { label: 'HDB', color: '#1E40AF' },
  GOLD: { label: 'Au', color: '#B8860B' },
  CRUDEOIL: { label: 'OIL', color: '#374151' },
};

function Disc({
  color,
  glyph,
  size,
  offset,
  zIndex,
}: {
  color: string;
  glyph: string;
  size: number;
  offset: number;
  zIndex: number;
}) {
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        marginLeft: offset,
        background: color,
        zIndex,
        fontSize: glyph.length > 1 ? size * 0.38 : size * 0.55,
      }}
      className="relative inline-flex shrink-0 items-center justify-center rounded-full border border-black/40 font-bold text-white"
    >
      {glyph}
    </span>
  );
}

export const SymbolBadge: React.FC<{ symbol: string; size?: number }> = ({
  symbol,
  size = 22,
}) => {
  const pair = symbol.split('/');
  if (pair.length === 2 && CURRENCY[pair[0]] && CURRENCY[pair[1]]) {
    const [base, quote] = [CURRENCY[pair[0]], CURRENCY[pair[1]]];
    return (
      <span className="inline-flex items-center" title={symbol} aria-label={symbol}>
        <Disc color={base.color} glyph={base.glyph} size={size} offset={0} zIndex={2} />
        <Disc color={quote.color} glyph={quote.glyph} size={size} offset={-size * 0.38} zIndex={1} />
      </span>
    );
  }
  const mono = MONOGRAMS[symbol] ?? { label: symbol.slice(0, 3), color: '#3987E8' };
  return (
    <span
      title={symbol}
      aria-label={symbol}
      style={{
        width: size,
        height: size,
        background: mono.color,
        fontSize: size * (mono.label.length > 2 ? 0.34 : 0.42),
      }}
      className="inline-flex shrink-0 items-center justify-center rounded-full border border-black/40 font-bold text-white"
    >
      {mono.label}
    </span>
  );
};
