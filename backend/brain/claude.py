"""Shared Claude client + request defaults."""

from __future__ import annotations

import anthropic
from anthropic.lib.credentials import WorkloadIdentityError

from model_config import claude_key_variable

# Models that accept the server-side refusal fallback: if Claude declines a
# request on policy grounds, the API re-runs it on a suitable fallback model
# inside the same call instead of returning an empty refusal.
_FALLBACK_MODELS = {"claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-fable-5-1"}
FALLBACK_BETA = "server-side-fallback-2026-07-01"

_client: anthropic.AsyncAnthropic | None = None


def get_client() -> anthropic.AsyncAnthropic:
    global _client
    if _client is None:
        _client = anthropic.AsyncAnthropic()
    return _client


def access_problem(error: Exception | str) -> str | None:
    """How to fix it when Claude refused the key or sign-in; None for any other failure."""
    status = getattr(error, "status_code", None)
    if isinstance(error, WorkloadIdentityError):
        # Renewing an expired sign-in failed. With a cause and no status it was the network.
        refused = status in (400, 401, 403) or (status is None and error.__cause__ is None)
    else:
        refused = (
            status in (401, 403)
            # Errors sent mid-stream keep the stream's 200 status, so `type` is checked too.
            or getattr(error, "type", None) in ("authentication_error", "permission_error")
            or isinstance(error, anthropic.CredentialsError)
            # With no key or sign-in, the SDK raises a plain TypeError.
            or "Could not resolve authentication method" in str(error)
        )
    if not refused:
        return None
    if variable := claude_key_variable():
        return (
            f"Claude rejected the key in {variable}. Replace it, or remove it and sign in with "
            "`ant auth login`, then restart the backend"
        )
    return "The Claude sign-in expired or was rejected. Run `ant auth login` again, then restart the backend"


def log_text(error: Exception) -> str:
    """An error for the log. Access errors can quote a key or token, so only their type is kept."""
    if access_problem(error) or isinstance(error, WorkloadIdentityError):
        return f"{type(error).__name__} (status {getattr(error, 'status_code', None)})"
    return repr(error)


def request_defaults(model: str, effort: str) -> dict:
    """Common kwargs for client.beta.messages.create / .parse."""
    kwargs: dict = {"model": model, "output_config": {"effort": effort}}
    if model in _FALLBACK_MODELS:
        kwargs["betas"] = [FALLBACK_BETA]
        kwargs["fallbacks"] = "default"
    return kwargs


def text_of(content) -> str:
    """Concatenate the text blocks of a response."""
    return "".join(getattr(b, "text", "") for b in content if getattr(b, "type", "") == "text").strip()
