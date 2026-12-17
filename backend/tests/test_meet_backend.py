"""Nobody Meet tests: meeting codes, signaling rooms, host controls, WS."""

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest
from fastapi.testclient import TestClient

from services.meet_service import MeetRoom, Peer, generate_meeting_code


def test_meeting_code_format():
    for _ in range(20):
        code = generate_meeting_code()
        parts = code.split("-")
        assert [len(p) for p in parts] == [3, 4, 3]
        assert code.replace("-", "").isalpha() and code.islower()


def make_peer(peer_id, name, role, inbox):
    async def send(message):
        inbox.append(message)

    return Peer(peer_id=peer_id, name=name, role=role, send=send)


def test_signaling_relay_chat_and_presence():
    async def run():
        room = MeetRoom("abc-defg-hij")
        host_inbox, guest_inbox = [], []
        host = make_peer("host1", "Host", "host", host_inbox)
        guest = make_peer("guest1", "Guest", "participant", guest_inbox)
        welcome = await room.join(host)
        assert welcome["participants"] == []
        welcome = await room.join(guest)
        assert [p["peerId"] for p in welcome["participants"]] == ["host1"]
        assert any(m["type"] == "peer-joined" for m in host_inbox)

        await room.handle("guest1", {"type": "offer", "to": "host1", "payload": {"sdp": "x"}})
        assert any(m["type"] == "offer" and m["from"] == "guest1" for m in host_inbox)
        await room.handle("host1", {"type": "ice", "to": "guest1", "payload": {"candidate": "y"}})
        assert any(m["type"] == "ice" for m in guest_inbox)
        # Relay to unknown peer is dropped silently.
        await room.handle("host1", {"type": "offer", "to": "nobody", "payload": {}})

        await room.handle("guest1", {"type": "chat", "text": "hello class"})
        assert any(m["type"] == "chat" and m["text"] == "hello class" for m in host_inbox)
        await room.handle("guest1", {"type": "presence", "mic": True, "cam": True, "hand": True})
        presence = [m for m in host_inbox if m["type"] == "presence"]
        assert presence and presence[-1]["peer"]["hand"] is True

        await room.leave("guest1")
        assert any(m["type"] == "peer-left" for m in host_inbox)

    asyncio.run(run())


def test_host_controls_enforced():
    async def run():
        room = MeetRoom("abc-defg-hij")
        host_inbox, guest_inbox, guest2_inbox = [], [], []
        await room.join(make_peer("host1", "Host", "host", host_inbox))
        await room.join(make_peer("guest1", "Guest", "participant", guest_inbox))
        await room.join(make_peer("guest2", "Guest2", "participant", guest2_inbox))

        # Participant cannot mute/remove/end.
        await room.handle("guest1", {"type": "mute-request", "to": "guest2"})
        assert not any(m["type"] == "mute-request" for m in guest2_inbox)
        assert any(m["type"] == "error" for m in guest_inbox)
        await room.handle("guest1", {"type": "end"})
        assert room.ended is False

        # Host can mute-request and remove.
        await room.handle("host1", {"type": "mute-request", "to": "guest1"})
        assert any(m["type"] == "mute-request" for m in guest_inbox)
        await room.handle("host1", {"type": "remove", "to": "guest1"})
        assert "guest1" not in room.peers
        assert any(m["type"] == "removed" for m in guest_inbox)

        await room.handle("host1", {"type": "end"})
        assert room.ended is True
        assert any(m["type"] == "ended" for m in guest2_inbox)

    asyncio.run(run())


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("MEET_DB_PATH", str(tmp_path / "meet.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret-for-unit-tests-only")
    from main import app

    return TestClient(app)


def test_meeting_crud_requires_auth_and_ws_signaling(client):
    # Creating a meeting requires sign-in.
    r = client.post("/api/meet/meetings", json={"title": "London Open"})
    assert r.status_code == 401

    r = client.post("/api/auth/signup", json={
        "email": "host@example.com", "name": "Host", "password": "password123",
    })
    assert r.status_code == 201
    r = client.post("/api/meet/meetings", json={
        "title": "London Open", "agenda": "Liquidity", "duration": 60,
        "timezone": "Asia/Kolkata",
    })
    assert r.status_code == 201, r.text
    meeting = r.json()["meeting"]
    code = meeting["code"]
    assert meeting["provider"] == "nobody-meet"

    r = client.get("/api/meet/meetings")
    assert any(m["code"] == code for m in r.json()["meetings"])
    assert client.get(f"/api/meet/meetings/{code}").status_code == 200
    assert client.get("/api/meet/meetings/zzz-zzzz-zzz").status_code == 404
    ice = client.get("/api/meet/ice-config").json()
    assert ice["iceServers"][0]["urls"][0].startswith("stun:")

    # Host (signed-in creator, cookie) + guest signaling over WebSocket.
    with client.websocket_connect(f"/ws/meet/{code}?name=Host") as host_ws:
        welcome = host_ws.receive_json()
        assert welcome["type"] == "welcome" and welcome["role"] == "host"
        guest_client = TestClient(client.app)
        with guest_client.websocket_connect(f"/ws/meet/{code}?name=Guest") as guest_ws:
            guest_welcome = guest_ws.receive_json()
            assert guest_welcome["role"] == "participant"
            assert len(guest_welcome["participants"]) == 1
            joined = host_ws.receive_json()
            assert joined["type"] == "peer-joined"
            guest_ws.send_json({"type": "chat", "text": "hi host"})
            chat = host_ws.receive_json()
            assert chat["type"] == "chat" and chat["text"] == "hi host"
            host_ws.send_json({"type": "end"})
            ended = guest_ws.receive_json()
            assert ended["type"] == "ended"

    # Cancel by host works; unknown code 404s.
    r = client.delete(f"/api/meet/meetings/{code}")
    assert r.status_code == 200
