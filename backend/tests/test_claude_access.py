"""Finding a key or saved sign-in, and saying so when Claude refuses it. Uses made-up credentials only."""

import asyncio
import base64
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from fastapi.testclient import TestClient

import main
from brain.canvas_agent import CanvasAgent
from brain.claude import get_client
from model_config import NO_CLAUDE_ACCESS, has_claude_credentials

KEY = "sk-ant-made-up-key"
TOKEN = "made-up-access-token"
REFRESH = "made-up-refresh-token"
INK = {"image": base64.b64encode(b"png").decode(), "rect": {"x": 0, "y": 0, "w": 10, "h": 10}}


def _sign_in(config_dir, expires_at=4102444800):
    """What `ant auth login` leaves behind."""
    for folder, data in (
        ("configs", {"authentication": {"type": "user_oauth", "client_id": "made-up"}}),
        ("credentials", {"type": "oauth_token", "access_token": TOKEN, "refresh_token": REFRESH,
                         "expires_at": expires_at}),
    ):
        path = config_dir / folder / "default.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(data))
        path.chmod(0o600)


@pytest.fixture
def claude(monkeypatch):
    """A stand-in Claude server on this computer. It refuses everything and repeats what it was sent."""
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            sent = self.rfile.read(int(self.headers["Content-Length"])).decode()
            auth = self.headers.get("X-Api-Key") or self.headers.get("Authorization")
            server.seen.append((self.path.split("?")[0], auth))
            if "oauth/token" in self.path:
                status, body = server.token_status, {"error": "invalid_grant", "error_description": sent}
            else:
                status = server.status
                body = {"type": "error", "error": {"type": "authentication_error", "message": f"bad {auth}"}}
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    server.status, server.token_status, server.seen = 401, 400, []
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("ANTHROPIC_BASE_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    yield server
    server.shutdown()
    server.server_close()


def _ask():
    """Run one Ask AI turn; returns the last status the browser gets."""
    sent = []

    async def broadcast(msg):
        sent.append(msg["payload"])

    async def go():
        agent = CanvasAgent(broadcast=broadcast)
        assert agent.submit("hi", "ask")
        await agent._worker

    asyncio.run(go())
    return sent[-1]


def _assert_no_secrets(*texts):
    for secret in (KEY, TOKEN, REFRESH):
        assert all(secret not in text for text in texts)


def test_a_saved_sign_in_is_enough(claude_config_dir):
    assert has_claude_credentials() is False
    _sign_in(claude_config_dir)
    assert has_claude_credentials() is True
    assert get_client().credentials is not None
    assert TestClient(main.app).get("/health").json()["claude"] is True


def test_the_saved_sign_in_is_used_and_a_key_wins_over_it(claude_config_dir, claude, monkeypatch):
    _sign_in(claude_config_dir)
    _ask()
    assert claude.seen[0] == ("/v1/messages", f"Bearer {TOKEN}")

    claude.seen.clear()
    monkeypatch.setenv("ANTHROPIC_API_KEY", KEY)
    monkeypatch.setattr("brain.claude._client", None)
    _ask()
    assert [(path, auth.removeprefix("Bearer ")) for path, auth in claude.seen] == [("/v1/messages", KEY)]


def test_without_access_everything_says_how_to_set_it_up():
    assert "`ant auth login`" in NO_CLAUDE_ACCESS and "ANTHROPIC_API_KEY" in NO_CLAUDE_ACCESS
    http = TestClient(main.app)
    with http.websocket_connect("/ws") as ws:
        hello = ws.receive_json()["payload"]
        assert (hello["status"], hello["detail"]) == ("disconnected", NO_CLAUDE_ACCESS)
        ws.send_json({"type": "ink_ask", "payload": {}})
        assert ws.receive_json()["payload"] == {"status": "disconnected", "detail": NO_CLAUDE_ACCESS}
    for url, body in (("/api/ink/recognize", INK), ("/api/board/explain", {"items": [{"text": "x"}]})):
        res = http.post(url, json=body)
        assert (res.status_code, res.json()["detail"]) == (503, NO_CLAUDE_ACCESS)


@pytest.mark.parametrize("access, status, fix", [
    ("key", 401, "Claude rejected the key in ANTHROPIC_API_KEY"),
    ("key", 403, "Claude rejected the key in ANTHROPIC_API_KEY"),
    ("sign-in", 401, "The Claude sign-in expired or was rejected"),
    ("sign-in", 403, "The Claude sign-in expired or was rejected"),
    ("expired sign-in", 401, "The Claude sign-in expired or was rejected"),
])
def test_refused_access_says_how_to_fix_it(access, status, fix, claude_config_dir, claude, monkeypatch, capfd):
    claude.status = status
    if access == "key":
        monkeypatch.setenv("ANTHROPIC_API_KEY", KEY)
    else:
        _sign_in(claude_config_dir, **({"expires_at": 1} if access == "expired sign-in" else {}))

    answer = _ask()
    assert answer["status"] == "disconnected" and answer["detail"].startswith(fix)
    assert "`ant auth login`" in answer["detail"]

    http = TestClient(main.app)
    for url, body in (("/api/ink/recognize", INK), ("/api/board/explain", {"items": [{"text": "x"}]})):
        monkeypatch.setattr("brain.claude._client", None)  # each asyncio loop needs its own
        res = http.post(url, json=body)
        assert (res.status_code, res.json()["detail"]) == (503, answer["detail"])
    _assert_no_secrets(answer["detail"], *capfd.readouterr())


def test_a_sign_in_service_outage_is_not_blamed_on_the_user(claude_config_dir, claude, capfd):
    _sign_in(claude_config_dir, expires_at=1)
    claude.token_status = 500
    assert _ask() == {"status": "idle", "detail": "AI turn failed"}
    _assert_no_secrets(*capfd.readouterr())


def test_background_tasks_keep_tokens_out_of_the_log(claude_config_dir, claude, monkeypatch, capfd):
    from sub_agents.research_agent import run_research
    from sub_agents.super_think_agent import run_super_think

    _sign_in(claude_config_dir, expires_at=1)
    notes = []

    async def broadcast(msg):
        notes.append(json.dumps(msg))

    for run in (run_research({"query": "x"}, broadcast), run_super_think({"query": "x"}, broadcast, {"shapes": []})):
        monkeypatch.setattr("brain.claude._client", None)
        asyncio.run(run)
    assert sum("Authorization issue" in n for n in notes) == 2
    _assert_no_secrets(*notes, *capfd.readouterr())
