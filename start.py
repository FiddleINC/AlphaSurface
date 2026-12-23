"""
Install and start the whole app: `python3 start.py` (Windows: `py start.py`).

Installs the backend and frontend packages, checks the keys and sign-in
(backend/check_access.py), then runs both servers until Ctrl+C.
Standard library only, because it runs before anything is installed.
"""

import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND, FRONTEND = ROOT / "backend", ROOT / "frontend"
BACKEND_PORT, FRONTEND_PORT = 8000, 5173  # frontend/vite.config.js sends /api and /ws to 8000
INSTALL = {
    "uv": "https://docs.astral.sh/uv/getting-started/installation/",
    "node": "https://nodejs.org/en/download",
    "npm": "https://nodejs.org/en/download (it comes with Node.js)",
}


def port_open(port):
    try:
        socket.create_connection(("localhost", port), timeout=1).close()
        return True
    except OSError:
        return False


def problem():
    """What stops the app from starting on this computer, or None."""
    missing = [name for name in INSTALL if not shutil.which(name)]
    if missing:
        return "\n".join(f"{name} is not installed. Get it from {INSTALL[name]}" for name in missing) + (
            "\nThen open a new terminal and run this again.")
    for port in (BACKEND_PORT, FRONTEND_PORT):
        if port_open(port):
            return f"Port {port} is already in use. Is the app already running? Stop it, then run this again."
    return None


def serve(servers):
    """Start each (command, folder, port) once the one before it answers. Returns when any stops; stops the rest."""
    running = []
    try:
        for command, folder, port in servers:
            running.append(subprocess.Popen(command, cwd=folder))
            while not port_open(port):
                if any(p.poll() is not None for p in running):
                    return
                time.sleep(0.2)
        print(f"\nOpen http://localhost:{servers[-1][2]} in your browser. Press Ctrl+C to stop.\n", flush=True)
        while all(p.poll() is None for p in running):
            time.sleep(0.2)
    finally:
        for p in running:
            p.terminate()
        for p in running:
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                p.kill()


def main():
    found = problem()
    if found:
        return found
    # Full paths, because Windows only finds npm.cmd that way.
    uv, node, npm = (shutil.which(name) for name in ("uv", "node", "npm"))
    for command, folder in (
        ([uv, "sync", "--locked"], BACKEND),
        ([uv, "run", "--no-sync", "python", "check_access.py"], BACKEND),
        ([npm, "install", "--no-audit", "--no-fund"], FRONTEND),
    ):
        code = subprocess.run(command, cwd=folder).returncode
        if code:
            return code  # the command has said what went wrong
    # Not through `uv run`: on Windows, stopping uv can leave the server running.
    python = subprocess.check_output(
        [uv, "run", "--no-sync", "python", "-c", "import sys; print(sys.executable)"], cwd=BACKEND, text=True).strip()
    serve([
        ([python, "-m", "uvicorn", "main:app", "--port", str(BACKEND_PORT),
          "--timeout-graceful-shutdown", "3"], BACKEND, BACKEND_PORT),
        # Not through npm: on Windows, stopping npm leaves Vite running.
        # clearScreen would wipe the messages above, such as "Voice is off".
        ([node, "node_modules/vite/bin/vite.js", "--port", str(FRONTEND_PORT), "--strictPort",
          "--clearScreen", "false"], FRONTEND, FRONTEND_PORT),
    ])
    return "The app stopped because one of its two servers stopped. The reason is above."


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\nStopped.")
