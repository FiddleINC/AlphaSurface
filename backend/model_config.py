"""Model + provider settings. Every value can be overridden with an env var."""

import os

import anthropic
from anthropic.lib.credentials import default_credentials


def _env(name: str, default: str) -> str:
    value = os.environ.get(name, "").strip()
    return value or default


# ── Claude (reasoning, canvas actions, handwriting) ──────────────────────────
# The canvas agent that answers voice, Ask AI and handwritten questions.
CLAUDE_MODEL = _env("ALPHASURFACE_CLAUDE_MODEL", "claude-opus-5-5")
# Effort trades depth for latency. "low" keeps spoken replies snappy.
CLAUDE_AGENT_EFFORT = _env("ALPHASURFACE_AGENT_EFFORT", "low")

# Handwriting / sketch recognition (one structured call per ink cluster).
CLAUDE_INK_MODEL = _env("ALPHASURFACE_INK_MODEL", CLAUDE_MODEL)
CLAUDE_INK_EFFORT = _env("ALPHASURFACE_INK_EFFORT", "low")

# Background sub-agents.
CLAUDE_RESEARCH_EFFORT = _env("ALPHASURFACE_RESEARCH_EFFORT", "medium")
CLAUDE_SUPER_THINK_EFFORT = _env("ALPHASURFACE_SUPER_THINK_EFFORT", "high")
# "Explain my board" session summary.
CLAUDE_EXPLAIN_EFFORT = _env("ALPHASURFACE_EXPLAIN_EFFORT", "medium")

# ── OpenAI Realtime (voice only) ─────────────────────────────────────────────
# Speech-to-speech model the browser talks to over WebRTC. It handles the
# conversation and hands every whiteboard request to Claude.
OPENAI_REALTIME_MODEL = _env("ALPHASURFACE_REALTIME_MODEL", "gpt-realtime-2.1")
OPENAI_REALTIME_VOICE = _env("ALPHASURFACE_REALTIME_VOICE", "marin")


NO_CLAUDE_ACCESS = (
    "Claude access is not set up. Sign in with `ant auth login`, or set ANTHROPIC_API_KEY "
    "in backend/.env, then restart the backend"
)


# The example values in the README's setup section.
PLACEHOLDER_KEYS = ("your_anthropic_key", "your_openai_key")


def claude_key_variable() -> str | None:
    """Name of the variable that supplies a key. The library uses it before any saved sign-in."""
    return next((v for v in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN") if os.environ.get(v)), None)


def has_claude_credentials() -> bool:
    if claude_key_variable():
        return True
    try:
        return default_credentials() is not None  # the library looks for a saved sign-in
    except anthropic.AnthropicError:  # it found a sign-in setup it can't use
        return False


def has_openai_credentials() -> bool:
    return os.environ.get("OPENAI_API_KEY", "").strip() not in ("", *PLACEHOLDER_KEYS)
