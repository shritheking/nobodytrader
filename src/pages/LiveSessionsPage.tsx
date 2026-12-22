import React, { useEffect, useRef, useState } from 'react';
import {
  Hand,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Send,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';
import type { LiveSession, UserProfile } from '../types';
import { ClassroomClient } from '../services/sessions/classroomClient';
import {
  fetchSessionChat,
  fetchSessionRoster,
  fetchSessions,
  postSessionChat,
  type ClassroomSession,
} from '../services/sessions/sessionsApi';

export const LiveSessionsPage: React.FC = () => {
  const { sessions: demoSessions, users: demoUsers, currentUser } = usePlatform();
  const [sessions, setSessions] = useState<ClassroomSession[]>(demoSessions);
  const [users, setUsers] = useState<UserProfile[]>(demoUsers);
  const [selectedId, setSelectedId] = useState<string>(demoSessions[0]?.id ?? '');
  const [filter, setFilter] = useState<'ALL' | LiveSession['status']>('ALL');

  // WebRTC / Classroom controls state
  const [inMeeting, setInMeeting] = useState(true);
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [handRaised, setHandRaised] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const [rightPanelTab, setRightPanelTab] = useState<'chat' | 'participants'>('chat');
  const [mobileDrawer, setMobileDrawer] = useState<'none' | 'chat' | 'participants'>('none');

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const classroomRef = useRef<ClassroomClient | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const iceServersRef = useRef<RTCIceServer[]>([{ urls: 'stun:stun.l.google.com:19302' }]);
  const [remoteActive, setRemoteActive] = useState(false);

  const [sessionChat, setSessionChat] = useState([
    { id: 'sc-1', user: 'Karthik Selvam', text: 'Watching London open liquidity sweep at 1.0860.' },
    { id: 'sc-2', user: 'Mr Nobody', text: 'Stick to 0.5% risk ahead of high-impact USD news.' },
  ]);
  const [chatInput, setChatInput] = useState('');

  const activeSession = sessions.find((s) => s.id === selectedId) ?? sessions[0];
  const filteredSessions = sessions.filter((s) => filter === 'ALL' || s.status === filter);

  useEffect(() => {
    let active = true;
    async function load() {
      const [nextSessions, nextUsers] = await Promise.all([fetchSessions(), fetchSessionRoster()]);
      if (!active) return;
      if (nextSessions && nextSessions.length > 0) {
        setSessions(nextSessions);
        setSelectedId((prev) => (nextSessions.some((s) => s.id === prev) ? prev : nextSessions[0].id));
      }
      if (nextUsers && nextUsers.length > 0) setUsers(nextUsers);
    }
    load();
    const timer = window.setInterval(load, 10000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!activeSession?.id) return;
    let active = true;
    async function loadChat() {
      const messages = await fetchSessionChat(activeSession.id);
      if (active && messages) setSessionChat(messages);
    }
    loadChat();
    const timer = window.setInterval(loadChat, 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeSession?.id]);

  const stopTracks = (stream: MediaStream | null) => {
    stream?.getTracks().forEach((t) => t.stop());
  };

  useEffect(() => {
    return () => {
      stopTracks(camStreamRef.current);
      stopTracks(screenStreamRef.current);
    };
  }, []);

  const toggleCamera = async () => {
    setMediaError(null);
    if (camOn) {
      stopTracks(camStreamRef.current);
      camStreamRef.current = null;
      if (localVideoRef.current) localVideoRef.current.srcObject = null;
      setCamOn(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaError('Camera API unavailable in this browser context (requires HTTPS or localhost).');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: micOn });
      camStreamRef.current = stream;
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      peersRef.current.forEach((pc) => {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      });
      setCamOn(true);
    } catch {
      setMediaError('Camera permission denied or no camera device detected.');
    }
  };

  const toggleMic = async () => {
    setMediaError(null);
    if (micOn) {
      setMicOn(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaError('Microphone API unavailable in this browser context.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stopTracks(stream);
      setMicOn(true);
    } catch {
      setMediaError('Microphone permission denied or no audio device detected.');
    }
  };

  const toggleScreenShare = async () => {
    setMediaError(null);
    if (isSharing) {
      stopTracks(screenStreamRef.current);
      screenStreamRef.current = null;
      if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
      setIsSharing(false);
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaError('Screen sharing (getDisplayMedia) is not supported on this mobile browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      screenStreamRef.current = stream;
      if (screenVideoRef.current) screenVideoRef.current.srcObject = stream;
      peersRef.current.forEach((pc) => {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      });
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        setIsSharing(false);
      });
      setIsSharing(true);
    } catch {
      setMediaError('Screen sharing cancelled or blocked by browser permissions.');
    }
  };

  const handleChatSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || !activeSession?.id) return;
    const text = chatInput.trim();
    const user = currentUser?.name ?? 'Trader';
    setChatInput('');
    void postSessionChat(activeSession.id, user, text).then((saved) => {
      if (saved) {
        setSessionChat((prev) => (prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]));
      } else {
        setSessionChat((prev) => [...prev, { id: `sc-${Date.now()}`, user, text }]);
      }
    });
    classroomRef.current?.send({ type: 'chat', text });
  };

  useEffect(() => {
    const code = activeSession?.meetCode;
    if (!inMeeting || !code) return;
    const client = new ClassroomClient();
    classroomRef.current = client;
    const peers = peersRef.current;

    const attachRemote = (stream: MediaStream) => {
      if (remoteVideoRef.current) remoteVideoRef.current.srcObject = stream;
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = stream;
        remoteAudioRef.current.muted = false;
      }
      setRemoteActive(true);
    };

    const ensurePeer = (peerId: string) => {
      let pc = peers.get(peerId);
      if (pc) return pc;
      pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      peers.set(peerId, pc);
      pc.onicecandidate = (evt) => {
        if (evt.candidate) client.send({ type: 'ice', to: peerId, payload: evt.candidate });
      };
      pc.ontrack = (evt) => {
        const stream = evt.streams[0] ?? new MediaStream([evt.track]);
        attachRemote(stream);
      };
      const local = camStreamRef.current ?? screenStreamRef.current;
      local?.getTracks().forEach((track) => pc?.addTrack(track, local));
      return pc;
    };

    client.onMessage = (message) => {
      const type = String(message.type || '');
      if (type === 'welcome') {
        const ice = message.iceServers;
        if (Array.isArray(ice)) iceServersRef.current = ice as RTCIceServer[];
        const participants = Array.isArray(message.participants) ? message.participants : [];
        for (const peer of participants as { peerId?: string }[]) {
          if (!peer.peerId) continue;
          const pc = ensurePeer(peer.peerId);
          void pc.createOffer().then((offer) => {
            void pc.setLocalDescription(offer);
            client.send({ type: 'offer', to: peer.peerId, payload: offer });
          });
        }
      } else if (type === 'offer' && typeof message.from === 'string') {
        const pc = ensurePeer(message.from);
        void pc.setRemoteDescription(message.payload as RTCSessionDescriptionInit).then(async () => {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          client.send({ type: 'answer', to: message.from, payload: answer });
        });
      } else if (type === 'answer' && typeof message.from === 'string') {
        const pc = peers.get(message.from);
        if (pc) void pc.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
      } else if (type === 'ice' && typeof message.from === 'string') {
        const pc = peers.get(message.from);
        if (pc && message.payload) void pc.addIceCandidate(message.payload as RTCIceCandidateInit);
      } else if (type === 'chat' && typeof message.text === 'string') {
        setSessionChat((prev) => [
          ...prev,
          {
            id: `sc-${Date.now()}-${String(message.from || '')}`,
            user: String(message.name || 'Trader'),
            text: String(message.text),
          },
        ]);
      } else if (type === 'peer-left' && typeof message.peerId === 'string') {
        peers.get(message.peerId)?.close();
        peers.delete(message.peerId);
        if (peers.size === 0) setRemoteActive(false);
      }
    };

    void client.join(code, currentUser?.name ?? 'Trader');
    return () => {
      client.leave();
      classroomRef.current = null;
      peers.forEach((pc) => pc.close());
      peers.clear();
      setRemoteActive(false);
    };
  }, [activeSession?.meetCode, inMeeting, currentUser?.name]);

  useEffect(() => {
    classroomRef.current?.send({
      type: 'presence',
      mic: micOn,
      cam: camOn,
      hand: handRaised,
      sharing: isSharing,
    });
  }, [micOn, camOn, handRaised, isSharing]);

  useEffect(() => {
    if (remoteAudioRef.current) remoteAudioRef.current.muted = !speakerOn;
  }, [speakerOn]);

  return (
    <TerminalShell>
      <div className="space-y-4" data-enter>
        {/* Top Classroom Bar */}
        <div className="term-surface p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-[#F5F5F5] truncate">
                {activeSession?.title}
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#171A20] border border-[#292D35] text-[#9297A1]">
                LOCAL WEBRTC CLASSROOM (LIVEKIT READY)
              </span>
            </div>
            <p className="text-[11px] text-[#9297A1]">
              Mentor: {activeSession?.instructor} • {activeSession?.scheduledAt}
            </p>
          </div>
          {!inMeeting && (
            <button onClick={() => setInMeeting(true)} className="term-btn-primary">
              Rejoin Classroom
            </button>
          )}
        </div>

        {mediaError && (
          <div className="p-3 rounded-lg bg-[#E05D66]/15 border border-[#E05D66]/40 text-xs text-[#E05D66]">
            {mediaError}
          </div>
        )}

        {/* ZOOM / GOOGLE MEET STYLE WORKSPACE */}
        {inMeeting && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            {/* Video Stage + Bottom Controls */}
            <div className="lg:col-span-8 flex flex-col bg-[#111318] border border-[#292D35] rounded-xl overflow-hidden">
              {/* Main Speaker / Screen-Share Stage */}
              <div className="relative aspect-video bg-[#08090B] flex flex-col items-center justify-center p-4 text-center">
                {isSharing ? (
                  <video
                    ref={screenVideoRef}
                    autoPlay
                    playsInline
                    className="w-full h-full object-contain"
                  />
                ) : camOn ? (
                  <video
                    ref={localVideoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                ) : remoteActive ? (
                  <video
                    ref={remoteVideoRef}
                    autoPlay
                    playsInline
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="space-y-2 max-w-md">
                    <div className="w-16 h-16 mx-auto rounded-full bg-[#171A20] border border-[#292D35] flex items-center justify-center text-lg font-bold text-[#3987E8]">
                      MN
                    </div>
                    <p className="text-sm font-bold text-[#F5F5F5]">
                      {activeSession?.instructor} — Classroom Stage
                    </p>
                    <p className="text-xs text-[#9297A1]">
                      WebRTC controls below support local Camera, Microphone, and Screen Sharing.
                      Connect a LiveKit server token to stream multi-participant audio/video.
                    </p>
                  </div>
                )}
              </div>
              <audio ref={remoteAudioRef} autoPlay className="hidden" />

              {/* Participant Strip */}
              <div className="p-2.5 bg-[#08090B] border-t border-[#292D35] flex gap-2 overflow-x-auto">
                {users.map((u) => (
                  <div
                    key={u.id}
                    className="min-w-[110px] p-2 rounded-lg bg-[#171A20] border border-[#292D35] flex items-center gap-2 shrink-0"
                  >
                    <div className="w-7 h-7 rounded-full bg-[#111318] border border-[#292D35] flex items-center justify-center text-[10px] font-bold text-[#3987E8]">
                      {u.avatarInitials}
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-[#F5F5F5] truncate">{u.name.split(' ')[0]}</p>
                      <p className="text-[10px] text-[#9297A1]">{u.role === 'admin' ? 'Host' : u.tier}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* One-Handed Meeting Controls Bar */}
              <div className="p-2.5 bg-[#171A20] border-t border-[#292D35] flex flex-wrap items-center justify-center gap-2">
                <button
                  onClick={toggleMic}
                  aria-label="Toggle Microphone"
                  className={`min-w-[44px] min-h-[44px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ${
                    micOn
                      ? 'bg-[#20B99A]/20 border-[#20B99A] text-[#20B99A]'
                      : 'bg-[#111318] border-[#292D35] text-[#F5F5F5]'
                  }`}
                >
                  {micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4 text-[#E05D66]" />}
                  <span className="hidden sm:inline">{micOn ? 'Mic On' : 'Muted'}</span>
                </button>

                <button
                  onClick={toggleCamera}
                  aria-label="Toggle Camera"
                  className={`min-w-[44px] min-h-[44px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ${
                    camOn
                      ? 'bg-[#3987E8]/20 border-[#3987E8] text-[#3987E8]'
                      : 'bg-[#111318] border-[#292D35] text-[#F5F5F5]'
                  }`}
                >
                  {camOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4 text-[#E05D66]" />}
                  <span className="hidden sm:inline">{camOn ? 'Cam On' : 'Cam Off'}</span>
                </button>

                <button
                  onClick={() => setSpeakerOn((s) => !s)}
                  aria-label="Toggle Speaker"
                  className="min-w-[44px] min-h-[44px] px-3 rounded-lg border bg-[#111318] border-[#292D35] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {speakerOn ? <Volume2 className="w-4 h-4 text-[#20B99A]" /> : <VolumeX className="w-4 h-4 text-[#9297A1]" />}
                  <span className="hidden sm:inline">Speaker</span>
                </button>

                <button
                  onClick={toggleScreenShare}
                  aria-label="Share Screen"
                  className={`min-w-[44px] min-h-[44px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ${
                    isSharing
                      ? 'bg-[#3987E8] border-[#3987E8] text-white'
                      : 'bg-[#111318] border-[#292D35] text-[#F5F5F5]'
                  }`}
                >
                  <MonitorUp className="w-4 h-4" />
                  <span className="hidden sm:inline">{isSharing ? 'Stop Share' : 'Share'}</span>
                </button>

                <button
                  onClick={() => setHandRaised((h) => !h)}
                  aria-label="Raise Hand"
                  className={`min-w-[44px] min-h-[44px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ${
                    handRaised
                      ? 'bg-[#3987E8]/20 border-[#3987E8] text-[#3987E8]'
                      : 'bg-[#111318] border-[#292D35] text-[#F5F5F5]'
                  }`}
                >
                  <Hand className="w-4 h-4" />
                  <span className="hidden sm:inline">{handRaised ? 'Raised' : 'Hand'}</span>
                </button>

                {/* Mobile Chat & Participants Drawer Triggers */}
                <button
                  onClick={() => setMobileDrawer('chat')}
                  aria-label="Open Classroom Chat"
                  className="lg:hidden min-w-[44px] min-h-[44px] px-3 rounded-lg border bg-[#111318] border-[#292D35] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <MessageSquare className="w-4 h-4" />
                </button>

                <button
                  onClick={() => setMobileDrawer('participants')}
                  aria-label="Open Participants"
                  className="lg:hidden min-w-[44px] min-h-[44px] px-3 rounded-lg border bg-[#111318] border-[#292D35] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Users className="w-4 h-4" />
                </button>

                <button
                  onClick={() => {
                    stopTracks(camStreamRef.current);
                    stopTracks(screenStreamRef.current);
                    setCamOn(false);
                    setIsSharing(false);
                    setInMeeting(false);
                    classroomRef.current?.leave();
                  }}
                  aria-label="Leave Classroom"
                  className="min-w-[44px] min-h-[44px] px-3 rounded-lg bg-[#E05D66] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <PhoneOff className="w-4 h-4" />
                  <span className="hidden sm:inline">Leave</span>
                </button>
              </div>
            </div>

            {/* Desktop Right-Side Participant & Chat Panel */}
            <aside className="hidden lg:flex lg:col-span-4 term-surface flex-col h-[480px] overflow-hidden">
              <div className="grid grid-cols-2 border-b border-[#292D35]">
                <button
                  onClick={() => setRightPanelTab('chat')}
                  className={`py-2.5 text-xs font-semibold ${
                    rightPanelTab === 'chat'
                      ? 'bg-[#171A20] text-[#3987E8] border-b-2 border-[#3987E8]'
                      : 'text-[#9297A1]'
                  }`}
                >
                  Session Chat
                </button>
                <button
                  onClick={() => setRightPanelTab('participants')}
                  className={`py-2.5 text-xs font-semibold ${
                    rightPanelTab === 'participants'
                      ? 'bg-[#171A20] text-[#3987E8] border-b-2 border-[#3987E8]'
                      : 'text-[#9297A1]'
                  }`}
                >
                  Participants ({users.length})
                </button>
              </div>

              {rightPanelTab === 'chat' ? (
                <>
                  <div className="flex-1 p-3 space-y-2 overflow-y-auto">
                    {sessionChat.map((c) => (
                      <div key={c.id} className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg text-xs">
                        <span className="font-bold text-[#3987E8] block text-[11px]">{c.user}</span>
                        <span className="text-[#F5F5F5]">{c.text}</span>
                      </div>
                    ))}
                  </div>
                  <form onSubmit={handleChatSend} className="p-2.5 border-t border-[#292D35] flex gap-2">
                    <input
                      type="text"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="Message classroom..."
                      className="term-input"
                    />
                    <button type="submit" className="term-btn-primary px-3">
                      <Send className="w-4 h-4" />
                    </button>
                  </form>
                </>
              ) : (
                <div className="flex-1 p-3 space-y-2 overflow-y-auto">
                  {users.map((u) => (
                    <div
                      key={u.id}
                      className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg flex items-center justify-between text-xs"
                    >
                      <span className="font-semibold text-[#F5F5F5]">{u.name}</span>
                      <span className="text-[11px] font-mono text-[#9297A1]">
                        {u.role === 'admin' ? 'Host' : u.tier}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </aside>
          </div>
        )}

        {/* Session Schedule & Recorded Library */}
        <div className="term-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-[#F5F5F5]">Upcoming &amp; Recorded Sessions</h2>
            <div className="flex gap-1.5 flex-wrap">
              {(['ALL', 'DEMO_STREAM', 'UPCOMING', 'COMPLETED'] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setFilter(tab)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                    filter === tab
                      ? 'bg-[#3987E8] border-[#3987E8] text-white'
                      : 'bg-[#171A20] border-[#292D35] text-[#9297A1]'
                  }`}
                >
                  {tab === 'ALL' ? 'All' : tab.replace('_', ' ')}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredSessions.map((s) => (
              <button
                key={s.id}
                onClick={() => setSelectedId(s.id)}
                className={`text-left p-3.5 rounded-lg border transition-colors ${
                  activeSession?.id === s.id
                    ? 'bg-[#3987E8]/10 border-[#3987E8]'
                    : 'bg-[#171A20] border-[#292D35] hover:border-[#3987E8]/60'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] font-mono text-[#9297A1]">
                  <span>{s.category}</span>
                  <span className="text-[#3987E8]">{s.status.replace('_', ' ')}</span>
                </div>
                <p className="text-xs sm:text-sm font-bold text-[#F5F5F5] mt-1">{s.title}</p>
                <p className="text-xs text-[#9297A1] mt-1">
                  {s.instructor} • {s.scheduledAt}
                </p>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Mobile Expandable Chat / Participants Drawer */}
      {mobileDrawer !== 'none' && (
        <div className="fixed inset-0 z-50 lg:hidden bg-black/75 flex items-end">
          <div className="w-full bg-[#111318] border-t border-[#292D35] rounded-t-2xl p-4 max-h-[75vh] flex flex-col space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-[#F5F5F5]">
                {mobileDrawer === 'chat' ? 'Classroom Chat' : `Participants (${users.length})`}
              </span>
              <button onClick={() => setMobileDrawer('none')} aria-label="Close drawer" className="p-2 text-[#9297A1]">
                <X className="w-4 h-4" />
              </button>
            </div>
            {mobileDrawer === 'chat' ? (
              <>
                <div className="flex-1 overflow-y-auto space-y-2">
                  {sessionChat.map((c) => (
                    <div key={c.id} className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg text-xs">
                      <span className="font-bold text-[#3987E8] block">{c.user}</span>
                      <span>{c.text}</span>
                    </div>
                  ))}
                </div>
                <form onSubmit={handleChatSend} className="flex gap-2">
                  <input
                    type="text"
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Message..."
                    className="term-input flex-1"
                  />
                  <button type="submit" className="term-btn-primary px-4">
                    Send
                  </button>
                </form>
              </>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-2">
                {users.map((u) => (
                  <div
                    key={u.id}
                    className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg flex items-center justify-between text-xs"
                  >
                    <span>{u.name}</span>
                    <span className="text-[#9297A1]">{u.role === 'admin' ? 'Host' : u.tier}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </TerminalShell>
  );
};
