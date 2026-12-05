import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  Play,
  Square,
} from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';

export const CourseDetailPage: React.FC = () => {
  const { courseId } = useParams<{ courseId: string }>();
  const { courses, toggleLessonComplete } = usePlatform();

  const course = courses.find((c) => c.id === courseId) ?? courses[0];
  const [activeLessonIdx, setActiveLessonIdx] = useState(0);
  const [downloadedNote, setDownloadedNote] = useState<string | null>(null);

  const lessons = course.lessons;
  const activeLesson = lessons[activeLessonIdx] ?? lessons[0];
  const completedCount = lessons.filter((l) => l.completed).length;
  const pct = lessons.length > 0 ? Math.round((completedCount / lessons.length) * 100) : 0;

  const resources = activeLesson?.resources ?? [
    { name: `${course.category.replace(/\s+/g, '_')}_Checklist.pdf`, size: '420 KB' },
    { name: 'Institutional_Risk_Template.xlsx', size: '185 KB' },
  ];

  return (
    <TerminalShell>
      <div className="space-y-3">
        {/* Course Breadcrumb & Header */}
        <div className="term-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to="/academy"
              className="term-btn-secondary text-[11px] shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Catalogue
            </Link>
            <div className="min-w-0">
              <p className="text-[10px] font-mono text-[#2585D6] uppercase">
                {course.category} • {course.level} • {course.language ?? 'English / Tamil'}
              </p>
              <h1 className="text-xs sm:text-sm font-bold text-[#E6EAF0] truncate">
                {course.title}
              </h1>
            </div>
          </div>
          <span className="text-xs font-mono text-[#26A69A] shrink-0">
            {completedCount}/{lessons.length} Completed ({pct}%)
          </span>
        </div>

        <div className="grid lg:grid-cols-12 gap-3">
          {/* Video Player + Lesson Details + Resources */}
          <div className="lg:col-span-8 space-y-3">
            <div className="term-surface overflow-hidden">
              <div className="aspect-video bg-[#101318] border-b border-[#303743] flex flex-col items-center justify-center p-6 text-center">
                <div className="w-12 h-12 rounded-[3px] bg-[#1D222B] border border-[#303743] flex items-center justify-center text-[#2585D6] mb-3">
                  <Play className="w-6 h-6" />
                </div>
                <span className="text-[10px] font-mono px-2 py-0.5 bg-[#1D222B] border border-[#303743] text-[#EAB308] mb-2">
                  VIDEO STREAM PLACEHOLDER — CONNECT MUX / VIMEO / CLOUDFLARE STREAM
                </span>
                <p className="text-sm font-bold text-[#E6EAF0]">{activeLesson?.title}</p>
                <p className="text-xs font-mono text-[#929BA8] mt-1">
                  Duration: {activeLesson?.duration} • Instructor: {course.instructor}
                </p>
              </div>

              <div className="p-3 flex flex-wrap items-center justify-between gap-2">
                <button
                  onClick={() => activeLesson && toggleLessonComplete(course.id, activeLesson.id)}
                  className={
                    activeLesson?.completed
                      ? 'term-btn-secondary text-xs text-[#26A69A]'
                      : 'term-btn-primary text-xs'
                  }
                >
                  {activeLesson?.completed ? (
                    <>
                      <CheckSquare className="w-3.5 h-3.5" /> Marked Completed
                    </>
                  ) : (
                    <>
                      <Square className="w-3.5 h-3.5" /> Mark Lesson Complete
                    </>
                  )}
                </button>

                <div className="flex items-center gap-2">
                  <button
                    disabled={activeLessonIdx === 0}
                    onClick={() => setActiveLessonIdx((i) => Math.max(0, i - 1))}
                    className="term-btn-secondary text-xs disabled:opacity-40"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" /> Previous
                  </button>
                  <button
                    disabled={activeLessonIdx >= lessons.length - 1}
                    onClick={() => setActiveLessonIdx((i) => Math.min(lessons.length - 1, i + 1))}
                    className="term-btn-primary text-xs disabled:opacity-40"
                  >
                    Next <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Lesson Description & Course Introduction */}
            <div className="term-surface p-3 space-y-2 text-xs">
              <p className="font-bold uppercase tracking-wider text-[#E6EAF0]">
                Lesson Overview &amp; Course Introduction
              </p>
              <p className="text-[#929BA8] leading-relaxed">
                {activeLesson?.description ?? course.description}
              </p>
            </div>

            {/* Downloadable Resources */}
            <div className="term-surface p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                  Downloadable Learning Materials
                </span>
                {downloadedNote && (
                  <span className="text-[11px] font-mono text-[#26A69A]">
                    Prepared: {downloadedNote} (Demo)
                  </span>
                )}
              </div>
              <div className="grid sm:grid-cols-2 gap-2">
                {resources.map((res) => (
                  <button
                    key={res.name}
                    onClick={() => setDownloadedNote(res.name)}
                    className="p-2.5 bg-[#101318] border border-[#303743] hover:border-[#2585D6] rounded-[3px] flex items-center justify-between text-left text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-[#E6EAF0] truncate">{res.name}</p>
                      <p className="text-[10px] font-mono text-[#929BA8]">{res.size}</p>
                    </div>
                    <Download className="w-4 h-4 text-[#2585D6] shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Lesson Sidebar */}
          <aside className="lg:col-span-4 term-surface flex flex-col h-fit">
            <div className="px-3 py-2 border-b border-[#303743]">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
                Course Curriculum ({lessons.length})
              </span>
            </div>
            <div className="divide-y divide-[#303743]/60">
              {lessons.map((lesson, idx) => {
                const isCurrent = idx === activeLessonIdx;
                return (
                  <div
                    key={lesson.id}
                    className={`p-2.5 flex items-start justify-between gap-2 ${
                      isCurrent ? 'bg-[#2585D6]/15 border-l-2 border-l-[#2585D6]' : 'hover:bg-[#1D222B]'
                    }`}
                  >
                    <button
                      onClick={() => setActiveLessonIdx(idx)}
                      className="text-left flex-1 min-w-0"
                    >
                      <p className="text-xs font-semibold text-[#E6EAF0]">
                        {idx + 1}. {lesson.title}
                      </p>
                      <p className="text-[10px] font-mono text-[#929BA8] mt-0.5">
                        {lesson.type.toUpperCase()} • {lesson.duration}
                      </p>
                    </button>
                    <button
                      onClick={() => toggleLessonComplete(course.id, lesson.id)}
                      className="p-1 shrink-0"
                      title="Toggle completion"
                    >
                      {lesson.completed ? (
                        <CheckSquare className="w-4 h-4 text-[#26A69A]" />
                      ) : (
                        <Square className="w-4 h-4 text-[#929BA8]" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </aside>
        </div>
      </div>
    </TerminalShell>
  );
};
