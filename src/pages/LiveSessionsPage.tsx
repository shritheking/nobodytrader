import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarClock, Copy, Plus, Radio, Trash2, Video } from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { NobodyMeet } from '../components/meet/NobodyMeet';
import { usePlatform } from '../context/PlatformContext';
import {
  cancelMeetSession,
  createMeetSession,
  listMeetSessions,
  type MeetSession,
} from '../services/meet/meetApi';

function formatIst(iso: string | null): string {
  if (!iso) return 'Time to be announced';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }) + ' IST'
  );
}

export const LiveSessionsPage: React.FC = () => {
  const { currentUser, sessions: sampleSessions } = usePlatform();
  const [searchParams, setSearchParams] = useSearchParams();
  const deepLinkCode = searchParams.get('meet') ?? '';

  const [meetings, setMeetings] = useState<MeetSession[]>([]);
  const [listError, setListError] = useState('');
  const [loading, setLoading] = useState(true);
  const [activeCode, setActiveCode] = useState(deepLinkCode);
  const [activeTitle, setActiveTitle] = useState('');
  const [joinCode, setJoinCode] = useState(deepLinkCode);
  const [notice, setNotice] = useState('');

  const [title, setTitle] = useState('');
  const [agenda, setAgenda] = useState('');
  const [hostName, setHostName] = useState(currentUser?.name ?? '');
  const [startLocal, setStartLocal] = useState('');
  const [duration, setDuration] = useState(60);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    const res = await listMeetSessions();
    setMeetings(res.meetings);
    setListError(res.ok ? '' : res.message ?? 'Nobody Meet backend unavailable.');
    setLoading(false);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { if (currentUser?.name) setHostName(currentUser.name); }, [currentUser?.name]);
  useEffect(() => {
    if (deepLinkCode) {
      setActiveCode(deepLinkCode);
      setJoinCode(deepLinkCode);
    }
  }, [deepLinkCode]);

  const openMeeting = (code: string, meetingTitle?: string) => {
    const clean = code.trim().toLowerCase();
    if (!clean) return;
    setActiveCode(clean);
    setActiveTitle(meetingTitle ?? '');
    setSearchParams({ meet: clean });
  };

  const closeMeeting = () => {
    setActiveCode('');
    setActiveTitle('');
    setSearchParams({});
    void refresh();
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    setNotice('');
    if (!currentUser) {
      setCreateError('Sign in first — only signed-in hosts can schedule a Nobody Meet session.');
      return;
    }
    if (!title.trim() || !startLocal) {
      setCreateError('Title and start date/time (IST) are required.');
      return;
    }
    setCreating(true);
    // datetime-local is read as IST wall time for this India-first classroom.
    const startIso = new Date(`${startLocal}:00+05:30`).toISOString();
    const res = await createMeetSession({
      title: title.trim(),
      agenda: agenda.trim(),
      hostName: hostName.trim() || currentUser.name,
      startTime: startIso,
      durationMinutes: duration,
    });
    setCreating(false);
    if (!res.ok || !res.meeting) {
      setCreateError(res.message ?? 'Could not create the meeting.');
      return;
    }
    setTitle('');
    setAgenda('');
    setNotice(
      `Nobody Meet scheduled. Meeting code ${res.meeting.code} — share ${window.location.origin}/sessions?meet=${res.meeting.code}`
    );
    await refresh();
  };

  const handleCancel = async (code: string) => {
    const res = await cancelMeetSession(code);
    if (!res.ok) {
      setNotice(res.message ?? 'Could not cancel that meeting.');
      return;
    }
    setNotice(`Meeting ${code} cancelled.`);
    await refresh();
  };

  if (activeCode) {
    return (
      <TerminalShell>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-sm font-bold text-[#F5F5F5] inline-flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#E05D66]" /> Nobody Meet
              {activeTitle ? <span className="text-[#9297A1] font-medium">· {activeTitle}</span> : null}
            </h1>
            <button onClick={closeMeeting} className="term-btn-secondary text-[11px]">
              Back to sessions
            </button>
          </div>
          <NobodyMeet
            code={activeCode}
            displayName={currentUser?.name ?? ''}
            onLeave={closeMeeting}
          />
        </div>
      </TerminalShell>
    );
  }

  return (
    <TerminalShell>
      <div className="space-y-4">
        <header className="space-y-1">
          <h1 className="text-lg font-bold text-[#F5F5F5] inline-flex items-center gap-2">
            <Video className="w-5 h-5 text-[#3987E8]" /> Nobody Meet — Live Sessions
          </h1>
          <p className="text-xs leading-relaxed text-[#9297A1] max-w-2xl">
            Shri&apos;s own independent live classroom: camera, mic, screen share, chat and host
            controls, right inside Nobody Trader. No external meeting account is needed — join
            with a meeting code or link.
          </p>
        </header>

        {notice && (
          <div className="p-3 bg-[#20B99A]/10 border border-[#20B99A]/40 rounded-lg text-xs text-[#20B99A]">
            {notice}
          </div>
        )}

        <div className="grid lg:grid-cols-5 gap-4 items-start">
          <section className="lg:col-span-3 space-y-3">
            <div className="term-panel p-4 space-y-3">
              <h2 className="text-xs font-bold text-[#F5F5F5]">Join with a meeting code</h2>
              <form
                className="flex gap-2"
                onSubmit={(e) => { e.preventDefault(); openMeeting(joinCode); }}
              >
                <input
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  placeholder="abc-defg-hij"
                  className="term-input flex-1 font-mono"
                  aria-label="Meeting code"
                />
                <button type="submit" className="term-btn-primary px-4">Join</button>
              </form>
            </div>

            <div className="term-panel p-4 space-y-3">
              <h2 className="text-xs font-bold text-[#F5F5F5] inline-flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-[#3987E8]" /> Upcoming Nobody Meet sessions
              </h2>
              {loading ? (
                <p className="text-xs text-[#9297A1]">Loading sessions…</p>
              ) : listError ? (
                <p className="text-xs leading-relaxed text-[#F59E0B]">
                  {listError} Scheduled sessions will appear here once the Nobody Meet backend
                  (FastAPI signaling host, or Vercel KV polling) is configured.
                </p>
              ) : meetings.length === 0 ? (
                <p className="text-xs text-[#9297A1]">
                  No sessions scheduled yet. {currentUser ? 'Create the first one on the right.' : 'Sign in to schedule one.'}
                </p>
              ) : (
                <ul className="divide-y divide-[#292D35]/70">
                  {meetings.map((m) => (
                    <li key={m.code} className="py-3 flex flex-wrap items-center gap-3 justify-between">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#F5F5F5]">
                          {m.title}
                          {m.status === 'live' && (
                            <span className="ml-2 text-[10px] font-mono text-[#E05D66]">● LIVE</span>
                          )}
                        </p>
                        <p className="text-[11px] text-[#9297A1]">
                          {formatIst(m.startTime)} · {m.durationMinutes} min · Host {m.hostName}
                          {typeof m.participantCount === 'number' && m.participantCount > 0
                            ? ` · ${m.participantCount} in room`
                            : ''}
                        </p>
                        {m.agenda && <p className="text-[11px] text-[#9297A1] mt-0.5">{m.agenda}</p>}
                        <p className="text-[11px] font-mono text-[#3987E8] mt-0.5">Code {m.code}</p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => openMeeting(m.code, m.title)}
                          className="term-btn-primary text-[11px] px-3"
                        >
                          Join
                        </button>
                        <button
                          onClick={() => {
                            void navigator.clipboard?.writeText(
                              `${window.location.origin}/sessions?meet=${m.code}`
                            );
                            setNotice(`Join link for ${m.code} copied.`);
                          }}
                          className="term-btn-secondary text-[11px]"
                          aria-label={`Copy join link for ${m.title}`}
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        {currentUser && (
                          <button
                            onClick={() => void handleCancel(m.code)}
                            className="term-btn-secondary text-[11px] text-[#E05D66]"
                            aria-label={`Cancel ${m.title}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {(listError || meetings.length === 0) && sampleSessions.length > 0 && (
              <div className="term-panel p-4 space-y-2">
                <h2 className="text-xs font-bold text-[#F5F5F5]">
                  Sample session topics{' '}
                  <span className="font-mono text-[10px] text-[#F59E0B]">SAMPLE — NOT JOINABLE</span>
                </h2>
                <ul className="space-y-2">
                  {sampleSessions.slice(0, 4).map((s) => (
                    <li key={s.id} className="text-xs">
                      <span className="font-semibold text-[#F5F5F5]">{s.title}</span>{' '}
                      <span className="text-[#9297A1]">
                        · {s.instructor} · {s.category} · {s.durationMinutes} min
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="lg:col-span-2 term-panel p-4 space-y-3">
            <h2 className="text-xs font-bold text-[#F5F5F5] inline-flex items-center gap-2">
              <Plus className="w-4 h-4 text-[#3987E8]" /> Schedule a Nobody Meet session
            </h2>
            {!currentUser && (
              <p className="text-xs leading-relaxed text-[#9297A1]">
                You need an account to host.{' '}
                <Link to="/login" className="text-[#3987E8] font-semibold hover:underline">
                  Sign in or create an account
                </Link>{' '}
                — joining with a code works without one.
              </p>
            )}
            <form onSubmit={handleCreate} className="space-y-3">
              {createError && (
                <div className="p-2.5 bg-[#EF5350]/10 border border-[#EF5350]/40 rounded text-xs text-[#EF5350]">
                  {createError}
                </div>
              )}
              <div>
                <label className="block text-[11px] text-[#9297A1] mb-1">Title</label>
                <input value={title} onChange={(e) => setTitle(e.target.value)} required
                  placeholder="London Killzone Live Breakdown" className="term-input" />
              </div>
              <div>
                <label className="block text-[11px] text-[#9297A1] mb-1">Agenda (optional)</label>
                <textarea value={agenda} onChange={(e) => setAgenda(e.target.value)} rows={2}
                  placeholder="What will be covered?" className="term-input" />
              </div>
              <div>
                <label className="block text-[11px] text-[#9297A1] mb-1">Host name</label>
                <input value={hostName} onChange={(e) => setHostName(e.target.value)}
                  placeholder="Host display name" className="term-input" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-[#9297A1] mb-1">Start (IST)</label>
                  <input type="datetime-local" value={startLocal} required
                    onChange={(e) => setStartLocal(e.target.value)} className="term-input" />
                </div>
                <div>
                  <label className="block text-[11px] text-[#9297A1] mb-1">Duration (min)</label>
                  <input type="number" min={5} max={480} value={duration}
                    onChange={(e) => setDuration(Number(e.target.value) || 60)} className="term-input" />
                </div>
              </div>
              <button type="submit" disabled={creating || !currentUser}
                className="term-btn-primary w-full py-2 disabled:opacity-60">
                {creating ? 'Scheduling…' : 'Schedule Nobody Meet'}
              </button>
              <p className="text-[11px] leading-relaxed text-[#9297A1]">
                You get a meeting code and join link to share with members. The host who created
                the session gets mute-request, remove and end-for-all controls in the room.
              </p>
            </form>
          </section>
        </div>
      </div>
    </TerminalShell>
  );
};
