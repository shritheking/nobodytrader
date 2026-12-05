import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Clock, Lock, Play } from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';
import type { Course } from '../types';

function CourseDiagram({ category }: { category: Course['category'] }) {
  if (category === 'Smart Money Concepts') {
    return (
      <svg viewBox="0 0 180 44" className="w-28 h-8 opacity-80" fill="none">
        <path d="M4 34 L34 14 L58 26 L92 8 L122 22 L152 6 L176 14" stroke="#2585D6" strokeWidth="1.75" />
        <rect x="86" y="18" width="38" height="10" fill="#26A69A" fillOpacity="0.18" stroke="#26A69A" strokeWidth="1" />
        <line x1="92" y1="8" x2="176" y2="8" stroke="#929BA8" strokeDasharray="3 3" strokeWidth="1" />
      </svg>
    );
  }
  if (category === 'ICT Concepts') {
    return (
      <svg viewBox="0 0 180 44" className="w-28 h-8 opacity-80" fill="none">
        <rect x="26" y="6" width="32" height="32" fill="#2585D6" fillOpacity="0.12" stroke="#2585D6" strokeWidth="1" strokeDasharray="2 2" />
        <path d="M6 30 L28 30 L44 12 L68 24 L104 10 L138 18 L174 8" stroke="#26A69A" strokeWidth="1.75" />
        <rect x="74" y="14" width="44" height="7" fill="#2585D6" fillOpacity="0.22" />
      </svg>
    );
  }
  if (category === 'Risk Management') {
    return (
      <svg viewBox="0 0 180 44" className="w-28 h-8 opacity-80" fill="none">
        <rect x="14" y="22" width="120" height="14" fill="#EF5350" fillOpacity="0.15" stroke="#EF5350" strokeWidth="1" />
        <rect x="14" y="8" width="120" height="14" fill="#26A69A" fillOpacity="0.18" stroke="#26A69A" strokeWidth="1" />
        <line x1="8" y1="22" x2="168" y2="22" stroke="#E6EAF0" strokeWidth="1.2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 180 44" className="w-28 h-8 opacity-80" fill="none">
      <path d="M8 34 L38 24 L66 28 L100 14 L132 18 L170 6" stroke="#26A69A" strokeWidth="1.75" />
      <path d="M8 38 L56 30 L110 22 L170 12" stroke="#2585D6" strokeWidth="1" strokeDasharray="3 2" />
    </svg>
  );
}

export const AcademyPage: React.FC = () => {
  const { courses, currentUser } = usePlatform();
  const [category, setCategory] = useState<'ALL' | Course['category']>('ALL');
  const [langFilter, setLangFilter] = useState<'ALL' | 'English' | 'Tamil'>('ALL');

  const categories: ('ALL' | Course['category'])[] = [
    'ALL',
    'Forex Fundamentals',
    'Smart Money Concepts',
    'ICT Concepts',
    'Technical Analysis',
    'Risk Management',
  ];

  const filtered = courses.filter((c) => {
    if (category !== 'ALL' && c.category !== category) return false;
    const courseLang = c.language ?? 'English / Tamil';
    if (langFilter !== 'ALL' && !courseLang.includes(langFilter)) return false;
    return true;
  });

  const hasAccess = (req: Course['requiredTier']) => {
    if (currentUser?.role === 'admin') return true;
    const rank = { Free: 1, Premium: 2, VIP: 3 };
    return rank[currentUser?.tier ?? 'Free'] >= rank[req];
  };

  return (
    <TerminalShell>
      <div className="space-y-3" data-enter>
        {/* Catalogue Header & Filters */}
        <div className="term-surface p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="font-display text-base font-semibold text-[#E6EAF0]">
                Learning Academy
              </h1>
              <p className="text-xs text-[#929BA8]">
                Structured institutional curriculum in English and Tamil
              </p>
            </div>
            <div className="flex items-center gap-1">
              {(['ALL', 'English', 'Tamil'] as const).map((lf) => (
                <button
                  key={lf}
                  onClick={() => setLangFilter(lf)}
                  className={`px-2.5 py-1 rounded-[3px] text-[11px] font-medium border ${
                    langFilter === lf
                      ? 'bg-[#2585D6] border-[#2585D6] text-white'
                      : 'bg-[#101318] border-[#2B323F] text-[#929BA8] hover:text-[#E6EAF0]'
                  }`}
                >
                  {lf === 'ALL' ? 'All Languages' : lf}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-1 pt-2 border-t border-[#2B323F]">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setCategory(cat)}
                className={`px-2.5 py-1 rounded-[3px] text-[11px] font-medium border ${
                  category === cat
                    ? 'bg-[#2585D6] border-[#2585D6] text-white'
                    : 'bg-[#101318] border-[#2B323F] text-[#929BA8] hover:text-[#E6EAF0]'
                }`}
              >
                {cat === 'ALL' ? 'All Courses' : cat}
              </button>
            ))}
          </div>
        </div>

        {/* Responsive Course Catalogue Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {filtered.map((course) => {
            const done = course.lessons.filter((l) => l.completed).length;
            const total = course.lessons.length;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            const unlocked = hasAccess(course.requiredTier);

            return (
              <div
                key={course.id}
                className="term-panel flex flex-col justify-between overflow-hidden transition-transform duration-200 hover:-translate-y-[2px] hover:border-[#2585D6]/60"
              >
                <div>
                  {/* Bespoke Market-Structure Course Thumbnail */}
                  <div className="h-24 bg-[#101318] border-b border-[#2B323F] p-3 flex items-center justify-between gap-2">
                    <div className="flex flex-col justify-between h-full">
                      <span className="text-[11px] font-medium text-[#2585D6]">
                        {course.category}
                      </span>
                      <div className="flex items-center gap-1.5 text-[11px] font-mono text-[#929BA8]">
                        <span>{course.level}</span>
                        <span>•</span>
                        <span>{course.requiredTier}</span>
                      </div>
                    </div>
                    <CourseDiagram category={course.category} />
                  </div>

                  {/* Course Metadata */}
                  <div className="p-3.5 space-y-2">
                    <h2 className="font-display text-sm font-semibold text-[#E6EAF0] leading-snug">
                      {course.title}
                    </h2>
                    <p className="text-xs text-[#929BA8] line-clamp-2">{course.description}</p>

                    <div className="flex items-center justify-between text-[11px] font-mono text-[#929BA8] pt-1">
                      <span>{course.instructor} • {course.language ?? 'English / Tamil'}</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" /> {course.totalDuration}
                      </span>
                    </div>

                    <div className="space-y-1 pt-1">
                      <div className="flex items-center justify-between text-[11px] font-mono">
                        <span className="inline-flex items-center gap-1 text-[#929BA8]">
                          <BookOpen className="w-3 h-3" /> {done}/{total} Lessons
                        </span>
                        <span className="text-[#26A69A] font-semibold">{pct}%</span>
                      </div>
                      <div className="w-full h-1.5 bg-[#101318] border border-[#2B323F]">
                        <div className="h-full bg-[#2585D6]" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="p-3.5 pt-0">
                  <Link
                    to={`/academy/${course.id}`}
                    className={
                      unlocked ? 'term-btn-primary w-full py-2' : 'term-btn-secondary w-full py-2'
                    }
                  >
                    {unlocked ? (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        {pct > 0 ? 'Continue Learning' : 'Start Course'}
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5 text-[#EAB308]" />
                        Preview ({course.requiredTier} Tier)
                      </>
                    )}
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </TerminalShell>
  );
};
