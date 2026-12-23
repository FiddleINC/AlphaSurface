"""Failure notes from background tasks blame the right thing. No API keys needed."""

import asyncio

import anthropic
import httpx2  # the HTTP library the Claude SDK builds its errors with
import pytest

from sub_agents import emit_failure_note

_REQUEST = httpx2.Request("POST", "https://api.anthropic.com/v1/messages")

CAPACITY = "Temporary capacity limit"
TIMEOUT = "That took too long"
AUTH = "Authorization issue"
GENERAL = "Could not complete that request"


def _api_error(status, kind=None):
    """What the SDK raises. Errors sent mid-stream keep the stream's 200 status."""
    client = anthropic.AsyncAnthropic(api_key="test")
    body = {"type": "error", "error": {"type": kind, "message": "nope"}} if kind else None
    return client._make_status_error("nope", body=body, response=httpx2.Response(status, request=_REQUEST))


def _note_text(error):
    sent = []

    async def broadcast(msg):
        sent.append(msg)

    asyncio.run(emit_failure_note(broadcast, "ResearchAgent", error))
    return sent[0]["payload"]["text"]


@pytest.mark.parametrize("error, expected", [
    (_api_error(429), CAPACITY),
    (_api_error(529), CAPACITY),
    (_api_error(200, "rate_limit_error"), CAPACITY),
    (_api_error(200, "overloaded_error"), CAPACITY),
    (anthropic.APITimeoutError(_REQUEST), TIMEOUT),
    (_api_error(408), TIMEOUT),
    (_api_error(504), TIMEOUT),
    (_api_error(200, "timeout_error"), TIMEOUT),
    (httpx2.ReadTimeout(""), TIMEOUT),
    (TimeoutError(), TIMEOUT),
    (_api_error(401), AUTH),
    (_api_error(403), AUTH),
    (_api_error(200, "authentication_error"), AUTH),
    (_api_error(200, "permission_error"), AUTH),
    (anthropic.CredentialsError("no credentials file"), AUTH),
    # The SDK raises a plain TypeError when no API key is configured.
    (TypeError('"Could not resolve authentication method. Expected one of api_key, ..."'), AUTH),
])
def test_provider_failures_get_their_specific_message(error, expected):
    assert expected in _note_text(error)


@pytest.mark.parametrize("error", [
    "could not generate output",
    RuntimeError("could not generate output"),
    "KeyError: 'title'",
    KeyError("title"),
    "author missing",
    ValueError("author missing"),
    ValueError("expected 429 items"),
    _api_error(400, "invalid_request_error"),
    _api_error(500, "api_error"),
])
def test_ordinary_failures_get_the_general_message(error):
    assert GENERAL in _note_text(error)
