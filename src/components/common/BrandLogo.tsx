import React from 'react';
import { Link } from 'react-router-dom';

interface BrandLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showText?: boolean;
  showTagline?: boolean;
  to?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'sm',
  showText = true,
  showTagline = false,
  to = '/',
}) => {
  const dim =
    size === 'xs'
      ? 'h-7 w-7'
      : size === 'sm'
      ? 'h-8 w-8'
      : size === 'lg'
      ? 'h-14 w-14'
      : 'h-10 w-10';

  const content = (
    <div className="inline-flex items-center gap-2.5 select-none shrink-0">
      <div
        className={`${dim} shrink-0 bg-black border border-[#303743] rounded-[3px] overflow-hidden`}
      >
        <img
          src="/logo.jpg"
          alt="MR NOBODY TRADER"
          className="h-full w-full object-contain"
        />
      </div>
      {showText && (
        <div className="flex flex-col leading-none whitespace-nowrap">
          <span className="text-xs sm:text-sm font-bold tracking-wider text-[#E6EAF0] whitespace-nowrap">
            MR <span className="text-[#2585D6]">NOBODY</span> TRADER
          </span>
          {showTagline && (
            <span className="text-[9px] font-mono tracking-[0.18em] text-[#929BA8] uppercase mt-0.5">
              OWN YOUR TOMORROW
            </span>
          )}
        </div>
      )}
    </div>
  );

  if (!to) return content;
  return <Link to={to}>{content}</Link>;
};
