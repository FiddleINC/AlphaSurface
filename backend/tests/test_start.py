"""The one-command start: what it checks first, and that it leaves nothing running."""

import socket
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import check_access
import main
from model_config import has_openai_credentials
from test_claude_access import KEY, _sign_in

sys.path.insert(0, str(Path(__file__).parents[2]))

import start  # noqa: E402


@pytest.fixture
def ant_installed(monkeypatch):
    monkeypatch.setattr(check_access.shutil, "which", lambda name: f"/bin/{name}")


def test_a_key_is_enough(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", KEY)
    assert check_access.claude_problem() is None


def test_a_saved_sign_in_is_enough(claude_config_dir):
    _sign_in(claude_config_dir)
    assert check_access.claude_problem() is None


def test_without_access_it_says_how_to_sign_in(ant_installed):
    problem = check_access.claude_problem()
    assert "`ant auth login`" in problem and "ANTHROPIC_API_KEY" in problem
    assert check_access.ANT_INSTALL not in problem


def test_the_install_link_is_there_when_ant_is_missing(monkeypatch):
    monkeypatch.setattr(check_access.shutil, "which", lambda name: None)
    assert check_access.ANT_INSTALL in check_access.claude_problem()


def test_the_readme_placeholder_is_not_a_claude_key(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "your_anthropic_key")
    assert "Remove it" in check_access.claude_problem()


@pytest.mark.parametrize("key, on", [(None, False), ("", False), ("your_openai_key", False), ("sk-made-up", True)])
def test_voice_is_on_only_with_a_real_key(key, on, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    if key is not None:
        monkeypatch.setenv("OPENAI_API_KEY", key)
    assert has_openai_credentials() is on
    assert TestClient(main.app).get("/health").json()["voice"] is on


@pytest.mark.parametrize("tool", ["uv", "node", "npm"])
def test_a_missing_tool_is_named_with_its_link(tool, monkeypatch):
    monkeypatch.setattr(start.shutil, "which", lambda name: None if name == tool else f"/bin/{name}")
    problem = start.problem()
    assert problem.startswith(f"{tool} is not installed") and start.INSTALL[tool] in problem


def test_a_port_in_use_is_reported(monkeypatch):
    monkeypatch.setattr(start.shutil, "which", lambda name: f"/bin/{name}")
    with socket.create_server(("127.0.0.1", 0)) as busy:
        port = busy.getsockname()[1]
        monkeypatch.setattr(start, "BACKEND_PORT", port)
        assert f"Port {port} is already in use" in start.problem()


def test_neither_server_is_started_through_a_wrapper(monkeypatch):
    served = []
    monkeypatch.setattr(start, "problem", lambda: None)
    monkeypatch.setattr(start.shutil, "which", lambda name: f"/bin/{name}")
    monkeypatch.setattr(start.subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=0))
    monkeypatch.setattr(start.subprocess, "check_output", lambda *a, **k: "/venv/python\n")
    monkeypatch.setattr(start, "serve", served.extend)
    start.main()
    assert [command[0] for command, _, _ in served] == ["/venv/python", "/bin/node"]


@pytest.mark.parametrize("ending", ["ctrl+c", "one server stops"])
def test_both_servers_stop_together(ending, monkeypatch, capfd):
    ports = []
    for _ in range(2):
        with socket.create_server(("127.0.0.1", 0)) as free:
            ports.append(free.getsockname()[1])
    listen = "import socket, sys, time; s = socket.create_server(('127.0.0.1', int(sys.argv[1]))); time.sleep(60)"
    started, popen = [], start.subprocess.Popen

    def record(*args, **kwargs):
        started.append(popen(*args, **kwargs))
        return started[-1]

    def end_once_both_run(seconds):
        if len(started) == 2 and all(start.port_open(p) for p in ports):
            if ending == "ctrl+c":
                raise KeyboardInterrupt
            started[0].kill()
        time.sleep(seconds)

    monkeypatch.setattr(start.subprocess, "Popen", record)
    monkeypatch.setattr(start, "time", SimpleNamespace(sleep=end_once_both_run))
    servers = [([sys.executable, "-c", listen, str(port)], ".", port) for port in ports]
    if ending == "ctrl+c":
        with pytest.raises(KeyboardInterrupt):
            start.serve(servers)
    else:
        start.serve(servers)
    assert len(started) == 2 and all(p.poll() is not None for p in started)
