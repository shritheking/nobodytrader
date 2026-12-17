import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Hand, MessageSquare, Mic, MicOff, MonitorUp, PhoneOff, Send,
  ShieldCheck, Users, Video, VideoOff, X,
} from 'lucide-react';
import {
  connectSignaling,
  type MeetMessage,
  type MeetPeer,
  type SignalingTransport,
} from '../../services/meet/meetApi';

interface ChatEntry { id: string; name: string; text: string; mine: boolean }

/**
 * Nobody Meet — Shri's own independent live classroom (WebRTC mesh).
 * Camera/mic/screen-share, participant grid, chat, hand raise and host
 * controls over FastAPI WebSocket signaling (polling fallback on Vercel).
 */
export const NobodyMeet: React.FC<{
  code: string;
  displayName: string;
  onLeave: () => void;
}> = ({ code, displayName, onLeave }) => {
  const [phase, setPhase] = useState<'prejoin' | 'joining' | 'in' | 'ended'>('prejoin');
  const [name, setName] = useState(displayName || 'Trader');
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [hand, setHand] = useState(false);
  const [error, setError] = useState('');
  const [role, setRole] = useState<'host' | 'participant'>('participant');
  const [mode, setMode] = useState('');
  const [participants, setParticipants] = useState<MeetPeer[]>([]);
  const [chat, setChat] = useState<ChatEntry[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [panel, setPanel] = useState<'chat' | 'participants'>('chat');
  const [, setStreamTick] = useState(0);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const transportRef = useRef<SignalingTransport | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const myPeerIdRef = useRef('');
  const iceServersRef = useRef<RTCIceServer[]>([
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ]);
  const stateRef = useRef({ micOn, camOn, hand, sharing });
  stateRef.current = { micOn, camOn, hand, sharing };

  const sendPresence = useCallback(() => {
    const s = stateRef.current;
    transportRef.current?.send({
      type: 'presence', mic: s.micOn, cam: s.camOn, hand: s.hand, sharing: s.sharing,
    });
  }, []);

  const attachLocal = useCallback(() => {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = sharing && screenStreamRef.current
        ? screenStreamRef.current
        : localStreamRef.current;
    }
    if (previewRef.current && localStreamRef.current) {
      previewRef.current.srcObject = localStreamRef.current;
    }
  }, [sharing]);

  useEffect(() => { attachLocal(); }, [attachLocal, phase, camOn]);

  const ensureLocalStream = useCallback(async (wantMic: boolean, wantCam: boolean) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera/microphone API unavailable (needs HTTPS or localhost).');
    }
    if (!localStreamRef.current) {
      localStreamRef.current = await navigator.mediaDevices.getUserMedia({
        audio: true, video: true,
      });
    }
    localStreamRef.current.getAudioTracks().forEach((t) => { t.enabled = wantMic; });
    localStreamRef.current.getVideoTracks().forEach((t) => { t.enabled = wantCam; });
    attachLocal();
    return localStreamRef.current;
  }, [attachLocal]);

  const createPeerConnection = useCallback((remotePeerId: string) => {
    const existing = peersRef.current.get(remotePeerId);
    if (existing) return existing;
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    peersRef.current.set(remotePeerId, pc);
    const stream = localStreamRef.current;
    if (stream) stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        transportRef.current?.send({
          type: 'ice', to: remotePeerId, payload: event.candidate.toJSON(),
        });
      }
    };
    pc.ontrack = (event) => {
      const [remote] = event.streams;
      if (remote) {
        remoteStreamsRef.current.set(remotePeerId, remote);
        setStreamTick((n) => n + 1);
      }
    };
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) {
        // Keep tile; presence/leave messages drive removal.
      }
    };
    return pc;
  }, []);

  const offerTo = useCallback(async (remotePeerId: string) => {
    const pc = createPeerConnection(remotePeerId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    transportRef.current?.send({
      type: 'offer', to: remotePeerId,
      payload: { type: offer.type, sdp: offer.sdp },
    });
  }, [createPeerConnection]);

  const handleMessage = useCallback(async (message: MeetMessage) => {
    switch (message.type) {
      case 'welcome': {
        myPeerIdRef.current = String(message.peerId || '');
        setRole(message.role === 'host' ? 'host' : 'participant');
        if (Array.isArray(message.iceServers)) {
          iceServersRef.current = message.iceServers as RTCIceServer[];
        }
        const existing = (message.participants as MeetPeer[]) || [];
        setParticipants(existing);
        setPhase('in');
        // New joiner initiates offers to everyone already in the room.
        for (const peer of existing) void offerTo(peer.peerId);
        break;
      }
      case 'peer-joined': {
        const peer = message.peer as MeetPeer;
        setParticipants((prev) => [...prev.filter((p) => p.peerId !== peer.peerId), peer]);
        break;
      }
      case 'peer-left': {
        const peerId = String(message.peerId || '');
        setParticipants((prev) => prev.filter((p) => p.peerId !== peerId));
        peersRef.current.get(peerId)?.close();
        peersRef.current.delete(peerId);
        remoteStreamsRef.current.delete(peerId);
        setStreamTick((n) => n + 1);
        break;
      }
      case 'participants': {
        const list = (message.participants as MeetPeer[]) || [];
        setParticipants(list.filter((p) => p.peerId !== myPeerIdRef.current));
        break;
      }
      case 'presence': {
        const peer = message.peer as MeetPeer;
        setParticipants((prev) => prev.map((p) => (p.peerId === peer.peerId ? peer : p)));
        break;
      }
      case 'offer': {
        const from = String(message.from || '');
        const pc = createPeerConnection(from);
        await pc.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        transportRef.current?.send({
          type: 'answer', to: from,
          payload: { type: answer.type, sdp: answer.sdp },
        });
        break;
      }
      case 'answer': {
        const pc = peersRef.current.get(String(message.from || ''));
        if (pc && pc.signalingState !== 'stable') {
          await pc.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
        }
        break;
      }
      case 'ice': {
        const pc = peersRef.current.get(String(message.from || ''));
        if (pc && message.payload) {
          try { await pc.addIceCandidate(message.payload as RTCIceCandidateInit); }
          catch { /* candidate may arrive before remote description */ }
        }
        break;
      }
      case 'chat': {
        setChat((prev) => [...prev, {
          id: `${Date.now()}-${prev.length}`,
          name: String(message.name || 'Trader'),
          text: String(message.text || ''),
          mine: false,
        }]);
        break;
      }
      case 'mute-request': {
        setMicOn(false);
        localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = false; });
        setError('The host asked you to mute. Your microphone is now muted.');
        break;
      }
      case 'removed': {
        setError('The host removed you from this meeting.');
        setPhase('ended');
        break;
      }
      case 'ended': {
        setPhase('ended');
        break;
      }
      case 'error': {
        setError(String(message.message || 'Meeting error.'));
        break;
      }
      default:
        break;
    }
  }, [createPeerConnection, offerTo]);

  const cleanup = useCallback(() => {
    transportRef.current?.close();
    transportRef.current = null;
    peersRef.current.forEach((pc) => pc.close());
    peersRef.current.clear();
    remoteStreamsRef.current.clear();
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    screenStreamRef.current = null;
  }, []);

  useEffect(() => () => cleanup(), [cleanup]);

  const join = async () => {
    setError('');
    setPhase('joining');
    try {
      try {
        await ensureLocalStream(micOn, camOn);
      } catch {
        // Join without devices rather than blocking the classroom.
        setMicOn(false);
        setCamOn(false);
        setError('Camera/microphone unavailable or denied — joining without them.');
      }
      const transport = await connectSignaling(
        code,
        name.trim() || 'Trader',
        (message) => { void handleMessage(message); },
        () => { /* leave/ended handled in UI */ },
      );
      transportRef.current = transport;
      setMode(transport.mode);
      sendPresence();
    } catch (err) {
      setPhase('prejoin');
      setError(err instanceof Error ? err.message : 'Could not join the meeting.');
    }
  };

  const toggleMic = async () => {
    const next = !micOn;
    try {
      const stream = await ensureLocalStream(next, camOn);
      stream.getAudioTracks().forEach((t) => { t.enabled = next; });
      setMicOn(next);
      stateRef.current = { ...stateRef.current, micOn: next };
      sendPresence();
    } catch {
      setError('Microphone permission denied or no microphone detected.');
    }
  };

  const toggleCam = async () => {
    const next = !camOn;
    try {
      const stream = await ensureLocalStream(micOn, next);
      stream.getVideoTracks().forEach((t) => { t.enabled = next; });
      setCamOn(next);
      stateRef.current = { ...stateRef.current, camOn: next };
      attachLocal();
      sendPresence();
    } catch {
      setError('Camera permission denied or no camera detected.');
    }
  };

  const toggleShare = async () => {
    if (sharing) {
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      const camTrack = localStreamRef.current?.getVideoTracks()[0];
      peersRef.current.forEach((pc) => {
        pc.getSenders().find((s) => s.track?.kind === 'video')
          ?.replaceTrack(camTrack ?? null).catch(() => undefined);
      });
      setSharing(false);
      stateRef.current = { ...stateRef.current, sharing: false };
      sendPresence();
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError('Screen sharing is not supported on this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      screenStreamRef.current = stream;
      const screenTrack = stream.getVideoTracks()[0];
      peersRef.current.forEach((pc) => {
        pc.getSenders().find((s) => s.track?.kind === 'video')
          ?.replaceTrack(screenTrack).catch(() => undefined);
      });
      screenTrack.addEventListener('ended', () => { void toggleShareRef.current(); });
      setSharing(true);
      stateRef.current = { ...stateRef.current, sharing: true };
      sendPresence();
    } catch {
      setError('Screen sharing was cancelled or blocked.');
    }
  };
  const toggleShareRef = useRef(toggleShare);
  toggleShareRef.current = toggleShare;

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    transportRef.current?.send({ type: 'chat', text });
    setChat((prev) => [...prev, { id: `${Date.now()}`, name: name || 'You', text, mine: true }]);
    setChatInput('');
  };

  const leave = () => {
    cleanup();
    onLeave();
  };

  if (phase === 'prejoin' || phase === 'joining') {
    return (
      <div className="term-surface p-4 space-y-4">
        <div>
          <h2 className="text-sm font-bold text-[#F5F5F5]">Nobody Meet · {code}</h2>
          <p className="text-xs text-[#9297A1] mt-1">
            Shri&apos;s own live classroom — camera, microphone and screen sharing over WebRTC.
            No external meeting account needed.
          </p>
        </div>
        {error && (
          <div className="p-3 rounded-lg bg-[#E05D66]/15 border border-[#E05D66]/40 text-xs text-[#E05D66]">{error}</div>
        )}
        <div className="relative aspect-video bg-[#08090B] border border-[#292D35] rounded-xl overflow-hidden flex items-center justify-center">
          {camOn ? (
            <video ref={previewRef} autoPlay playsInline muted className="w-full h-full object-cover" />
          ) : (
            <div className="text-center space-y-2">
              <div className="w-16 h-16 mx-auto rounded-full bg-[#171A20] border border-[#292D35] flex items-center justify-center text-lg font-bold text-[#3987E8]">
                {(name || 'T').slice(0, 2).toUpperCase()}
              </div>
              <p className="text-xs text-[#9297A1]">Camera preview is off</p>
            </div>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto_auto] gap-2 items-end">
          <div>
            <label className="block text-[11px] text-[#9297A1] mb-1">Display name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className="term-input" />
          </div>
          <button onClick={toggleMic} className="term-btn-secondary min-h-[44px]">
            {micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4 text-[#E05D66]" />}
            {micOn ? 'Mic on' : 'Muted'}
          </button>
          <button onClick={toggleCam} className="term-btn-secondary min-h-[44px]">
            {camOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4 text-[#E05D66]" />}
            {camOn ? 'Cam on' : 'Cam off'}
          </button>
          <button onClick={join} disabled={phase === 'joining'} className="term-btn-primary min-h-[44px] px-5">
            {phase === 'joining' ? 'Joining…' : 'Join meeting'}
          </button>
        </div>
      </div>
    );
  }

  if (phase === 'ended') {
    return (
      <div className="term-surface p-6 text-center space-y-3">
        <h2 className="text-sm font-bold text-[#F5F5F5]">Meeting ended</h2>
        {error && <p className="text-xs text-[#E05D66]">{error}</p>}
        <button onClick={leave} className="term-btn-primary">Back to sessions</button>
      </div>
    );
  }

  const tiles = [
    { peerId: 'me', name: `${name} (You)`, role, mic: micOn, cam: camOn, hand, sharing },
    ...participants,
  ];

  return (
    <div className="space-y-3">
      <div className="term-surface p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-bold text-[#F5F5F5]">Nobody Meet · {code}</span>
          {role === 'host' && (
            <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded bg-[#20B99A]/15 border border-[#20B99A]/40 text-[#20B99A]">
              <ShieldCheck className="w-3 h-3" /> HOST
            </span>
          )}
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#171A20] border border-[#292D35] text-[#9297A1]">
            {mode === 'polling' ? 'POLLING SIGNALING' : 'WEBSOCKET SIGNALING'} · {tiles.length} IN ROOM
          </span>
        </div>
        <button
          onClick={() => {
            void navigator.clipboard?.writeText(`${window.location.origin}/sessions?meet=${code}`);
          }}
          className="text-xs font-semibold text-[#3987E8] hover:underline"
        >
          Copy join link
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-[#E05D66]/15 border border-[#E05D66]/40 text-xs text-[#E05D66] flex justify-between gap-2">
          <span>{error}</span>
          <button onClick={() => setError('')} aria-label="Dismiss"><X className="w-4 h-4" /></button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-8 flex flex-col bg-[#111318] border border-[#292D35] rounded-xl overflow-hidden">
          <div className={`grid gap-2 p-2 bg-[#08090B] ${tiles.length > 2 ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-2'}`}>
            {tiles.map((tile) => (
              <div key={tile.peerId} className="relative aspect-video bg-[#111318] border border-[#292D35] rounded-lg overflow-hidden">
                {tile.peerId === 'me' ? (
                  camOn || sharing ? (
                    <video ref={localVideoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
                  ) : (
                    <TilePlaceholder name={tile.name} />
                  )
                ) : remoteStreamsRef.current.get(tile.peerId) ? (
                  <video
                    autoPlay
                    playsInline
                    className="w-full h-full object-cover"
                    ref={(el) => {
                      const stream = remoteStreamsRef.current.get(tile.peerId);
                      if (el && stream && el.srcObject !== stream) el.srcObject = stream;
                    }}
                  />
                ) : (
                  <TilePlaceholder name={tile.name} />
                )}
                <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1.5 text-[11px] bg-black/60 rounded px-2 py-0.5">
                  <span className="font-semibold text-white">{tile.name}</span>
                  {tile.role === 'host' && <span className="text-[#20B99A] font-mono text-[9px]">HOST</span>}
                  {tile.hand && <Hand className="w-3.5 h-3.5 text-[#F59E0B]" />}
                  {tile.mic ? <Mic className="w-3.5 h-3.5 text-[#20B99A]" /> : <MicOff className="w-3.5 h-3.5 text-[#E05D66]" />}
                </div>
              </div>
            ))}
          </div>

          <div className="p-2.5 bg-[#171A20] border-t border-[#292D35] flex flex-wrap items-center justify-center gap-2">
            <ControlButton onClick={toggleMic} active={micOn} label={micOn ? 'Mic on' : 'Muted'}>
              {micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4 text-[#E05D66]" />}
            </ControlButton>
            <ControlButton onClick={toggleCam} active={camOn} label={camOn ? 'Cam on' : 'Cam off'}>
              {camOn ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4 text-[#E05D66]" />}
            </ControlButton>
            <ControlButton onClick={toggleShare} active={sharing} label={sharing ? 'Stop share' : 'Share'}>
              <MonitorUp className="w-4 h-4" />
            </ControlButton>
            <ControlButton
              onClick={() => {
                const next = !hand;
                setHand(next);
                stateRef.current = { ...stateRef.current, hand: next };
                sendPresence();
              }}
              active={hand}
              label={hand ? 'Raised' : 'Hand'}
            >
              <Hand className="w-4 h-4" />
            </ControlButton>
            {role === 'host' && (
              <button
                onClick={() => {
                  transportRef.current?.send({ type: 'end' });
                  setPhase('ended');
                }}
                className="min-h-[44px] px-3 rounded-lg border border-[#E05D66] text-[#E05D66] text-xs font-semibold"
              >
                End for all
              </button>
            )}
            <button
              onClick={leave}
              className="min-h-[44px] px-3 rounded-lg bg-[#E05D66] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <PhoneOff className="w-4 h-4" /> Leave
            </button>
          </div>
        </div>

        <aside className="lg:col-span-4 term-surface flex flex-col h-[480px] overflow-hidden">
          <div className="grid grid-cols-2 border-b border-[#292D35]">
            <button
              onClick={() => setPanel('chat')}
              className={`py-2.5 text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${panel === 'chat' ? 'bg-[#171A20] text-[#3987E8] border-b-2 border-[#3987E8]' : 'text-[#9297A1]'}`}
            >
              <MessageSquare className="w-3.5 h-3.5" /> Chat
            </button>
            <button
              onClick={() => setPanel('participants')}
              className={`py-2.5 text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${panel === 'participants' ? 'bg-[#171A20] text-[#3987E8] border-b-2 border-[#3987E8]' : 'text-[#9297A1]'}`}
            >
              <Users className="w-3.5 h-3.5" /> Participants ({tiles.length})
            </button>
          </div>
          {panel === 'chat' ? (
            <>
              <div className="flex-1 p-3 space-y-2 overflow-y-auto">
                {chat.length === 0 && <p className="text-xs text-[#9297A1]">No messages yet.</p>}
                {chat.map((entry) => (
                  <div key={entry.id} className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg text-xs">
                    <span className="font-bold text-[#3987E8] block text-[11px]">{entry.name}</span>
                    <span className="text-[#F5F5F5]">{entry.text}</span>
                  </div>
                ))}
              </div>
              <form onSubmit={sendChat} className="p-2.5 border-t border-[#292D35] flex gap-2">
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Message classroom..."
                  className="term-input"
                />
                <button type="submit" className="term-btn-primary px-3" aria-label="Send">
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </>
          ) : (
            <div className="flex-1 p-3 space-y-2 overflow-y-auto">
              {tiles.map((tile) => (
                <div key={tile.peerId} className="p-2.5 bg-[#171A20] border border-[#292D35] rounded-lg flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#F5F5F5] truncate">
                    {tile.name}
                    {tile.hand && <Hand className="w-3.5 h-3.5 inline ml-1 text-[#F59E0B]" />}
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[11px] font-mono text-[#9297A1]">
                      {tile.role === 'host' ? 'Host' : tile.mic ? 'Mic on' : 'Muted'}
                    </span>
                    {role === 'host' && tile.peerId !== 'me' && (
                      <>
                        <button
                          onClick={() => transportRef.current?.send({ type: 'mute-request', to: tile.peerId })}
                          className="px-2 py-1 rounded border border-[#292D35] text-[11px] hover:border-[#3987E8]"
                        >
                          Ask mute
                        </button>
                        <button
                          onClick={() => transportRef.current?.send({ type: 'remove', to: tile.peerId })}
                          className="px-2 py-1 rounded border border-[#E05D66]/50 text-[#E05D66] text-[11px]"
                        >
                          Remove
                        </button>
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};

const TilePlaceholder: React.FC<{ name: string }> = ({ name }) => (
  <div className="w-full h-full flex flex-col items-center justify-center gap-2">
    <div className="w-14 h-14 rounded-full bg-[#171A20] border border-[#292D35] flex items-center justify-center text-base font-bold text-[#3987E8]">
      {name.replace(' (You)', '').slice(0, 2).toUpperCase()}
    </div>
    <p className="text-xs text-[#9297A1]">{name}</p>
  </div>
);

const ControlButton: React.FC<{
  onClick: () => void;
  active: boolean;
  label: string;
  children: React.ReactNode;
}> = ({ onClick, active, label, children }) => (
  <button
    onClick={onClick}
    aria-label={label}
    className={`min-w-[44px] min-h-[44px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ${
      active
        ? 'bg-[#3987E8]/20 border-[#3987E8] text-[#3987E8]'
        : 'bg-[#111318] border-[#292D35] text-[#F5F5F5]'
    }`}
  >
    {children}
    <span className="hidden sm:inline">{label}</span>
  </button>
);
