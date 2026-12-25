import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const htmlPath = path.resolve("pipforge_trading_chart_v7.html");
const html = readFileSync(htmlPath, "utf8");

// Extract createMeetRtc directly from pipforge_trading_chart_v7.html
const startIdx = html.indexOf("function createMeetRtc(opts){");
const endIdx = html.indexOf("window._createMeetRtc=createMeetRtc;", startIdx);
assert(startIdx !== -1 && endIdx !== -1, "createMeetRtc not found in pipforge_trading_chart_v7.html");
const rtcSource = html.slice(startIdx, endIdx + "window._createMeetRtc=createMeetRtc;".length);

class MockMediaStreamTrack {
  constructor(kind, id) {
    this.kind = kind;
    this.id = id || `${kind}-${Math.random().toString(36).slice(2, 7)}`;
    this.enabled = true;
    this.readyState = "live";
    this.stopped = false;
    this.onended = null;
    this.onmute = null;
    this.onunmute = null;
  }
  stop() {
    this.stopped = true;
    this.readyState = "ended";
  }
}

class MockMediaStream {
  constructor(tracks = []) {
    this._tracks = [...tracks];
  }
  addTrack(t) {
    if (!this._tracks.includes(t)) this._tracks.push(t);
  }
  getTracks() {
    return [...this._tracks];
  }
  getAudioTracks() {
    return this._tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this._tracks.filter((t) => t.kind === "video");
  }
}

class MockRTCSessionDescription {
  constructor(init) {
    this.type = init.type;
    this.sdp = init.sdp;
  }
  toJSON() {
    return { type: this.type, sdp: this.sdp };
  }
}

class MockRTCIceCandidate {
  constructor(init) {
    this.candidate = init.candidate;
    this.sdpMid = init.sdpMid || "0";
    this.sdpMLineIndex = init.sdpMLineIndex ?? 0;
  }
  toJSON() {
    return {
      candidate: this.candidate,
      sdpMid: this.sdpMid,
      sdpMLineIndex: this.sdpMLineIndex,
    };
  }
}

class MockRTCPeerConnection {
  static instances = [];
  constructor(config) {
    this.config = config;
    this.signalingState = "stable";
    this.connectionState = "new";
    this.iceConnectionState = "new";
    this.localDescription = null;
    this.remoteDescription = null;
    this.senders = [];
    this.transceivers = [];
    this.addedIce = [];
    this.restartIceCalled = 0;
    this.closed = false;
    this.onicecandidate = null;
    this.ontrack = null;
    this.onconnectionstatechange = null;
    this.oniceconnectionstatechange = null;
    MockRTCPeerConnection.instances.push(this);
  }
  addTrack(track, stream) {
    const sender = {
      track,
      stream,
      replacedWith: [],
      async replaceTrack(nextTrack) {
        this.track = nextTrack;
        this.replacedWith.push(nextTrack);
      },
    };
    this.senders.push(sender);
    this.transceivers.push({ mid: track.kind, direction: "sendrecv", sender, receiver: { track: { kind: track.kind } } });
    return sender;
  }
  addTransceiver(kind, opts = {}) {
    const sender = {
      track: null,
      replacedWith: [],
      async replaceTrack(nextTrack) {
        this.track = nextTrack;
        this.replacedWith.push(nextTrack);
      },
    };
    this.senders.push(sender);
    const trans = {
      mid: kind,
      direction: opts.direction || "sendrecv",
      sender,
      receiver: { track: { kind } },
    };
    this.transceivers.push(trans);
    return trans;
  }
  getTransceivers() {
    return this.transceivers;
  }
  getSenders() {
    return this.senders;
  }
  async createOffer(opts = {}) {
    return {
      type: "offer",
      sdp: opts.iceRestart ? "v=0-offer-restart" : "v=0-offer",
    };
  }
  async createAnswer() {
    return { type: "answer", sdp: "v=0-answer" };
  }
  async setLocalDescription(desc) {
    if (desc && desc.type === "rollback") {
      this.localDescription = null;
      this.signalingState = "stable";
      return;
    }
    this.localDescription = new MockRTCSessionDescription(desc);
    this.signalingState = desc.type === "offer" ? "have-local-offer" : "stable";
  }
  async setRemoteDescription(desc) {
    this.remoteDescription = new MockRTCSessionDescription(desc);
    this.signalingState = desc.type === "offer" ? "have-remote-offer" : "stable";
  }
  async addIceCandidate(cand) {
    if (!this.remoteDescription) {
      throw new Error("remoteDescription not set");
    }
    this.addedIce.push(cand);
  }
  restartIce() {
    this.restartIceCalled += 1;
  }
  close() {
    this.closed = true;
    this.connectionState = "closed";
    this.iceConnectionState = "closed";
  }
  emitIce(candidateStr) {
    if (this.onicecandidate) {
      this.onicecandidate({
        candidate: new MockRTCIceCandidate({ candidate: candidateStr }),
      });
    }
  }
  emitTrack(track, stream) {
    if (this.ontrack) {
      this.ontrack({ track, streams: [stream] });
    }
  }
  emitConnectionState(state) {
    this.connectionState = state;
    this.iceConnectionState = state;
    if (this.onconnectionstatechange) this.onconnectionstatechange();
  }
}

const sandbox = {
  window: {},
  MediaStream: MockMediaStream,
  RTCPeerConnection: MockRTCPeerConnection,
  RTCSessionDescription: MockRTCSessionDescription,
  RTCIceCandidate: MockRTCIceCandidate,
  setInterval,
  clearInterval,
};
vm.runInNewContext(rtcSource, sandbox);
const createMeetRtc = sandbox.window._createMeetRtc;
assert(typeof createMeetRtc === "function", "createMeetRtc was not attached to window._createMeetRtc");

// Markup & room integration sanity checks
assert(html.includes('class="gm-rvid'), "remote video tile markup missing");
assert(html.includes("data-raud="), "remote audio element markup missing");
assert(html.includes("data-mute="), "per-participant mute button missing");
assert(html.includes("gm-screen"), "screen-share tile styling missing");
assert(html.includes("S.locked=1"), "meeting lock on end/remove missing");

// Shared simulated signaling bus between two peers (peer-a and peer-b)
const deliveredSignals = [];
const peerControllers = new Map();

function makePeer(peerId, mediaDevices) {
  const notes = [];
  const errs = [];
  let changes = 0;
  const meetCall = async (action, payload) => {
    if (action === "signal") {
      deliveredSignals.push({ ...payload });
      const target = peerControllers.get(payload.to);
      if (target) {
        await target.handleSignal({
          from: payload.peerId,
          to: payload.to,
          type: payload.type,
          payload: payload.payload,
        });
      }
    }
    return { r: { ok: true, status: 200 }, d: { ok: true } };
  };
  const rtc = createMeetRtc({
    meetCall,
    getCode: () => "room-123",
    getPeerId: () => peerId,
    onChange: () => { changes += 1; },
    onErr: (m) => errs.push(m),
    onNote: (m) => notes.push(m),
    RTCPeerConnection: MockRTCPeerConnection,
    RTCSessionDescription: MockRTCSessionDescription,
    RTCIceCandidate: MockRTCIceCandidate,
    mediaDevices,
  });
  peerControllers.set(peerId, rtc);
  return { rtc, notes, errs, getChanges: () => changes };
}

// Test 1: Local media acquisition ({ audio: true, video: true })
const camTrackA = new MockMediaStreamTrack("video", "cam-a");
const micTrackA = new MockMediaStreamTrack("audio", "mic-a");
const screenTrackA = new MockMediaStreamTrack("video", "screen-a");
let getUserMediaCallsA = [];
const peerA = makePeer("peer-a", {
  async getUserMedia(constraints) {
    getUserMediaCallsA.push(constraints);
    return new MockMediaStream([micTrackA, camTrackA]);
  },
  async getDisplayMedia() {
    return new MockMediaStream([screenTrackA]);
  },
});

const camTrackB = new MockMediaStreamTrack("video", "cam-b");
const micTrackB = new MockMediaStreamTrack("audio", "mic-b");
const peerB = makePeer("peer-b", {
  async getUserMedia() {
    return new MockMediaStream([micTrackB, camTrackB]);
  },
});

const mediaA = await peerA.rtc.acquireMedia(true, true);
assert(mediaA.mic && mediaA.cam && !mediaA.error, "Test 1 failed: peerA did not acquire mic+cam");
assert(
  Boolean(getUserMediaCallsA[0]?.audio) && Boolean(getUserMediaCallsA[0]?.video),
  "Test 1 failed: getUserMedia was not called with audio and video constraints"
);
const mediaB = await peerB.rtc.acquireMedia(true, true);
assert(mediaB.mic && mediaB.cam, "Test 1 failed: peerB did not acquire mic+cam");

// Test 2: Two-peer offer/answer negotiation (deterministic offerer: peer-a < peer-b)
const activePeers = [
  { peerId: "peer-a", name: "Alice" },
  { peerId: "peer-b", name: "Bob" },
];
await peerA.rtc.syncPeers(activePeers);
await peerB.rtc.syncPeers(activePeers);

const pcAtoB = peerA.rtc.getPcMap().get("peer-b").pc;
const pcBtoA = peerB.rtc.getPcMap().get("peer-a").pc;
assert(pcAtoB.localDescription?.type === "offer", "Test 2 failed: peer-a should be offerer");
assert(pcAtoB.remoteDescription?.type === "answer", "Test 2 failed: peer-a did not receive answer");
assert(pcBtoA.remoteDescription?.type === "offer", "Test 2 failed: peer-b did not receive offer");
assert(pcBtoA.localDescription?.type === "answer", "Test 2 failed: peer-b did not create answer");
const offerCount = deliveredSignals.filter((s) => s.type === "offer").length;
const answerCount = deliveredSignals.filter((s) => s.type === "answer").length;
assert(offerCount === 1 && answerCount === 1, `Test 2 failed: expected 1 offer & 1 answer, got ${offerCount}/${answerCount}`);

// Test 3: ICE candidate exchange (including queued ICE before remoteDescription)
const camTrackC = new MockMediaStreamTrack("video", "cam-c");
const peerC = makePeer("peer-c", {
  async getUserMedia() {
    return new MockMediaStream([new MockMediaStreamTrack("audio", "mic-c"), camTrackC]);
  },
});
// Send ICE from peer-a to peer-c BEFORE peer-c receives peer-a's offer
await peerC.rtc.handleSignal({
  from: "peer-a",
  to: "peer-c",
  type: "ice",
  payload: { candidate: "candidate:early-1", sdpMid: "0", sdpMLineIndex: 0 },
});
const pcCtoA = peerC.rtc.getPcMap().get("peer-a").pc;
assert(pcCtoA.addedIce.length === 0, "Test 3 failed: ICE arrived before remoteDescription should be queued");
assert(peerC.rtc.getPcMap().get("peer-a").pendingIce.length === 1, "Test 3 failed: early ICE was not queued");

// Now peer-c receives offer -> queued ICE flushes; also test live trickle ICE after remoteDescription
await peerC.rtc.handleSignal({
  from: "peer-a",
  to: "peer-c",
  type: "offer",
  payload: { type: "offer", sdp: "v=0-offer-ac" },
});
assert(pcCtoA.addedIce.length === 1, "Test 3 failed: queued ICE was not flushed after setRemoteDescription");
pcAtoB.emitIce("candidate:live-ab");
await new Promise((r) => setTimeout(r, 10));
assert(pcBtoA.addedIce.length === 1, "Test 3 failed: live ICE candidate was not delivered to peer-b");

// Test 4: Remote track rendering
const remoteStreamFromB = new MockMediaStream([camTrackB, micTrackB]);
pcAtoB.emitTrack(camTrackB, remoteStreamFromB);
const storedRemoteB = peerA.rtc.getRemoteStreams().get("peer-b");
assert(storedRemoteB && storedRemoteB.getVideoTracks().length === 1, "Test 4 failed: remote stream/track not stored on ontrack");

// Test 5: Microphone mute
const micAfterMute = peerA.rtc.setMicEnabled(false);
assert(micAfterMute === false && micTrackA.enabled === false, "Test 5 failed: mic track was not disabled");
assert(camTrackA.enabled === true, "Test 5 failed: muting mic unexpectedly disabled camera");
const micAfterUnmute = peerA.rtc.setMicEnabled(true);
assert(micAfterUnmute === true && micTrackA.enabled === true, "Test 5 failed: mic track was not re-enabled");

// Test 6: Camera toggle
const camOff = peerA.rtc.setCamEnabled(false);
assert(camOff === false && camTrackA.enabled === false, "Test 6 failed: camera track was not disabled");
const camOn = peerA.rtc.setCamEnabled(true);
assert(camOn === true && camTrackA.enabled === true, "Test 6 failed: camera track was not re-enabled");

// Test 7: Screen sharing (replaces outgoing video track with screenTrackA)
let endedCbFired = false;
const ss = await peerA.rtc.startScreenShare(() => {
  endedCbFired = true;
});
assert(ss && peerA.rtc.getScreenStream() === ss, "Test 7 failed: screen stream not stored");
const videoSenderA = pcAtoB.getSenders().find((s) => s.track && s.track.kind === "video");
assert(videoSenderA.track === screenTrackA, "Test 7 failed: outgoing video sender was not replaced with screen share track");

// Test 8: Screen-share restoration (manual stop + native browser onended)
await peerA.rtc.stopScreenShare();
assert(screenTrackA.stopped === true, "Test 8 failed: screen track was not stopped");
assert(peerA.rtc.getScreenStream() === null, "Test 8 failed: screenStream was not cleared");
assert(videoSenderA.track === camTrackA, "Test 8 failed: camera track was not restored after stopScreenShare");

// Start again and simulate browser native "Stop Sharing" button (track.onended)
const screenTrackA2 = new MockMediaStreamTrack("video", "screen-a-2");
const peerAWithSecondShare = peerA; // reuse same mediaDevices? update mock return for second share:
const ss2 = await peerAWithSecondShare.rtc.startScreenShare(() => {
  endedCbFired = true;
});
const activeScreenTrack = ss2.getVideoTracks()[0];
assert(typeof activeScreenTrack.onended === "function", "Test 8 failed: screen track onended handler not attached");
activeScreenTrack.onended();
await new Promise((r) => setTimeout(r, 10));
assert(endedCbFired === true, "Test 8 failed: browser Stop Sharing callback did not fire");
assert(videoSenderA.track === camTrackA, "Test 8 failed: camera track not restored on browser Stop Sharing");

// Test 9: Participant departure
await peerA.rtc.syncPeers([{ peerId: "peer-a", name: "Alice" }]);
assert(!peerA.rtc.getPcMap().has("peer-b"), "Test 9 failed: departed peer-b still in pcMap");
assert(pcAtoB.closed === true, "Test 9 failed: departed peer-b RTCPeerConnection was not closed");
assert(!peerA.rtc.getRemoteStreams().has("peer-b"), "Test 9 failed: departed peer-b remote stream not removed");

// Test 10: Permission denial (graceful fallback without throwing)
const deniedPeer = makePeer("peer-denied", {
  async getUserMedia() {
    const err = new Error("Permission denied");
    err.name = "NotAllowedError";
    throw err;
  },
});
const deniedRes = await deniedPeer.rtc.acquireMedia(true, true);
assert(
  deniedRes.stream === null && deniedRes.mic === false && deniedRes.cam === false && deniedRes.error === "denied",
  "Test 10 failed: permission denial did not fall back gracefully to listen-only"
);

// Test 11: Duplicate peer prevention
await peerA.rtc.syncPeers([
  { peerId: "peer-a", name: "Alice" },
  { peerId: "peer-b", name: "Bob" },
]);
const firstPc = peerA.rtc.getPcMap().get("peer-b").pc;
await peerA.rtc.syncPeers([
  { peerId: "peer-a", name: "Alice" },
  { peerId: "peer-b", name: "Bob" },
]);
await peerA.rtc.ensurePeer("peer-b", true);
const secondPc = peerA.rtc.getPcMap().get("peer-b").pc;
assert(firstPc === secondPc, "Test 11 failed: duplicate RTCPeerConnection created for same remote peer");

// Test 12: Connection failure and recovery
const signalsBeforeRecovery = deliveredSignals.length;
firstPc.emitConnectionState("failed");
await new Promise((r) => setTimeout(r, 10));
assert(firstPc.restartIceCalled === 1, "Test 12 failed: restartIce was not called on connection failure");
const recoveryOffers = deliveredSignals.slice(signalsBeforeRecovery).filter((s) => s.type === "offer");
assert(recoveryOffers.length === 1, "Test 12 failed: recovery offer was not sent after ICE restart");
assert(recoveryOffers[0].payload.sdp === "v=0-offer-restart", "Test 12 failed: recovery offer did not use iceRestart");

// Test 13: Camera denied/off (recvonly) -> startScreenShare upgrades transceiver & renegotiates
const ssRecvOnly = new MockMediaStreamTrack("video", "screen-recvonly");
const camOffPeer = makePeer("peer-camoff", {
  async getUserMedia() {
    const err = new Error("NotAllowed");
    err.name = "NotAllowedError";
    throw err;
  },
  async getDisplayMedia() {
    return new MockMediaStream([ssRecvOnly]);
  },
});
const viewerPeer = makePeer("peer-zviewer", {});
await camOffPeer.rtc.acquireMedia(true, true);
await camOffPeer.rtc.syncPeers([
  { peerId: "peer-camoff", name: "Presenter" },
  { peerId: "peer-zviewer", name: "Viewer" },
]);
await viewerPeer.rtc.syncPeers([
  { peerId: "peer-camoff", name: "Presenter" },
  { peerId: "peer-zviewer", name: "Viewer" },
]);
const camOffPc = camOffPeer.rtc.getPcMap().get("peer-zviewer").pc;
const vTransBefore = camOffPc.getTransceivers().find((t) => t.mid === "video");
assert(vTransBefore.direction === "recvonly", "Test 13 failed: expected initial recvonly video transceiver");
const sigBeforeScreen = deliveredSignals.length;
const startedRecvOnly = await camOffPeer.rtc.startScreenShare();
assert(startedRecvOnly, "Test 13 failed: startScreenShare failed on recvonly peer");
assert(vTransBefore.direction === "sendrecv", "Test 13 failed: video transceiver not upgraded to sendrecv");
assert(vTransBefore.sender.track === ssRecvOnly, "Test 13 failed: screen track not attached to sender");
const renegOffers = deliveredSignals.slice(sigBeforeScreen).filter((s) => s.type === "offer");
assert(renegOffers.length === 1, "Test 13 failed: renegotiation offer not sent after recvonly->sendrecv");
await camOffPeer.rtc.stopScreenShare();
assert(vTransBefore.sender.track === null && camOffPeer.rtc.getScreenStream() === null, "Test 13 failed: stopScreenShare did not clear track");

// Test 14: Cancelled getDisplayMedia handled gracefully without throwing
const cancelSharePeer = makePeer("peer-cancelshare", {
  async getUserMedia() { return new MockMediaStream([new MockMediaStreamTrack("audio"), new MockMediaStreamTrack("video")]); },
  async getDisplayMedia() {
    const err = new Error("Permission dismissed");
    err.name = "NotAllowedError";
    throw err;
  },
});
const cancelSs = await cancelSharePeer.rtc.startScreenShare();
assert(cancelSs === null && cancelSharePeer.rtc.getScreenStream() === null, "Test 14 failed: cancelled screen share did not return null");
assert(cancelSharePeer.notes.some((n) => n.includes("cancelled")), "Test 14 failed: cancellation note missing");

// Test 15: displaySurface === "monitor" triggers recommendation warning and resets on stop
const monTrack = new MockMediaStreamTrack("video", "mon-screen");
monTrack.getSettings = () => ({ displaySurface: "monitor" });
const monPeer = makePeer("peer-mon", {
  async getUserMedia() { return new MockMediaStream([new MockMediaStreamTrack("audio"), new MockMediaStreamTrack("video")]); },
  async getDisplayMedia() { return new MockMediaStream([monTrack]); },
});
await monPeer.rtc.acquireMedia(true, true);
await monPeer.rtc.startScreenShare();
assert(monPeer.rtc.getShareSurface() === "monitor", "Test 15 failed: getShareSurface did not return monitor");
assert(monPeer.notes.some((n) => n.includes("browser tab or separate window")), "Test 15 failed: monitor warning missing");
await monPeer.rtc.stopScreenShare();
assert(monPeer.rtc.getShareSurface() === "", "Test 15 failed: getShareSurface did not reset on stop");

// Test 16: reacquireCam preserves existing audio track, upgrades recvonly->sendrecv, and handles denial
const micOnlyTrack = new MockMediaStreamTrack("audio", "mic-only");
let allowCamOnRetry = false;
const reacqPeer = makePeer("peer-reacq", {
  async getUserMedia(c) {
    if (c.audio && c.video) throw new Error("video denied");
    if (c.audio && !c.video) return new MockMediaStream([micOnlyTrack]);
    if (c.video && !allowCamOnRetry) throw new Error("NotAllowedError");
    return new MockMediaStream([new MockMediaStreamTrack("video", "cam-reacq")]);
  },
});
const acqRes = await reacqPeer.rtc.acquireMedia(true, true);
assert(acqRes.mic === true && acqRes.cam === false, "Test 16 failed: expected audio-only initial state");
await reacqPeer.rtc.syncPeers([{ peerId: "peer-reacq", name: "Host" }, { peerId: "peer-zviewer", name: "Viewer" }]);
assert((await reacqPeer.rtc.reacquireCam()) === false, "Test 16 failed: denied reacquireCam should return false");
allowCamOnRetry = true;
assert((await reacqPeer.rtc.reacquireCam()) === true, "Test 16 failed: allowed reacquireCam should return true");
assert(reacqPeer.rtc.getLocalStream().getAudioTracks().includes(micOnlyTrack), "Test 16 failed: existing audio track was lost");
assert(reacqPeer.rtc.getLocalStream().getVideoTracks().length === 1, "Test 16 failed: new video track not attached");

// Cleanup
peerA.rtc.closeAll();
peerB.rtc.closeAll();
peerC.rtc.closeAll();
camOffPeer.rtc.closeAll();
viewerPeer.rtc.closeAll();
cancelSharePeer.rtc.closeAll();
monPeer.rtc.closeAll();
reacqPeer.rtc.closeAll();
assert(camTrackA.stopped && micTrackA.stopped, "Cleanup failed: local media tracks not stopped on closeAll");

console.log("phase 1 webrtc meet tests passed (16/16 scenarios)");
