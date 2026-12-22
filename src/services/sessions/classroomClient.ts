import { meetSignalingUrl } from './sessionsApi';

type SignalHandler = (message: Record<string, unknown>) => void;

export class ClassroomClient {
  private ws: WebSocket | null = null;
  private pollTimer: number | null = null;
  private peerId = '';
  private code = '';
  private name = 'Trader';
  private closed = false;
  onMessage: SignalHandler = () => undefined;

  async join(code: string, name: string): Promise<boolean> {
    this.code = code;
    this.name = name;
    this.closed = false;
    const wsOk = await this.tryWebSocket();
    if (wsOk) return true;
    return this.tryPolling();
  }

  send(message: Record<string, unknown>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
      return;
    }
    if (!this.peerId) return;
    const type = String(message.type || '');
    if (type === 'chat') {
      void fetch('/api/meet-signaling?action=chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: this.code, peerId: this.peerId, name: this.name, text: message.text }),
      });
    } else if (type === 'presence') {
      void fetch('/api/meet-signaling?action=presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: this.code, peerId: this.peerId, ...message }),
      });
    } else if (type === 'offer' || type === 'answer' || type === 'ice') {
      void fetch('/api/meet-signaling?action=signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: this.code,
          from: this.peerId,
          to: message.to,
          type,
          payload: message.payload,
        }),
      });
    }
  }

  leave() {
    this.closed = true;
    if (this.pollTimer) window.clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    if (this.peerId) {
      void fetch('/api/meet-signaling?action=leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: this.code, peerId: this.peerId }),
      });
    }
  }

  private tryWebSocket(): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const ws = new WebSocket(meetSignalingUrl(this.code, this.name));
        const timer = window.setTimeout(() => {
          ws.close();
          resolve(false);
        }, 2500);
        ws.onopen = () => {
          window.clearTimeout(timer);
          this.ws = ws;
          resolve(true);
        };
        ws.onmessage = (evt) => {
          try {
            const payload = JSON.parse(evt.data) as Record<string, unknown>;
            if (payload.type === 'welcome' && typeof payload.peerId === 'string') {
              this.peerId = payload.peerId;
            }
            this.onMessage(payload);
          } catch {
            /* ignore malformed signaling */
          }
        };
        ws.onerror = () => {
          window.clearTimeout(timer);
          resolve(false);
        };
        ws.onclose = () => {
          if (this.ws === ws) this.ws = null;
        };
      } catch {
        resolve(false);
      }
    });
  }

  private async tryPolling(): Promise<boolean> {
    try {
      this.peerId = Math.random().toString(16).slice(2, 14);
      const res = await fetch('/api/meet-signaling?action=join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: this.code, peerId: this.peerId, name: this.name }),
      });
      if (!res.ok) return false;
      const welcome = (await res.json()) as Record<string, unknown>;
      if (typeof welcome.peerId === 'string') this.peerId = welcome.peerId;
      this.onMessage({ ...welcome, type: 'welcome' });
      this.pollTimer = window.setInterval(() => {
        void this.poll();
      }, 1500);
      return true;
    } catch {
      return false;
    }
  }

  private async poll() {
    if (this.closed || !this.peerId) return;
    try {
      const res = await fetch(
        `/api/meet-signaling?action=poll&code=${encodeURIComponent(this.code)}&peerId=${encodeURIComponent(this.peerId)}`
      );
      if (!res.ok) return;
      const data = (await res.json()) as { messages?: Record<string, unknown>[] };
      for (const message of data.messages || []) this.onMessage(message);
    } catch {
      /* keep polling */
    }
  }
}
