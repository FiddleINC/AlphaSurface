"""Keep every test away from this computer's real Claude key and sign-in."""

import pytest

import brain.claude
import main  # noqa: F401  (loads backend/.env now, so the fixture below can remove its keys)


@pytest.fixture(autouse=True)
def claude_config_dir(monkeypatch, tmp_path):
    """No key, no cached client, and an empty folder where the library looks for a sign-in."""
    for name in ("API_KEY", "AUTH_TOKEN", "PROFILE", "BASE_URL", "FEDERATION_RULE_ID"):
        monkeypatch.delenv(f"ANTHROPIC_{name}", raising=False)
    config_dir = tmp_path / "anthropic"
    monkeypatch.setenv("ANTHROPIC_CONFIG_DIR", str(config_dir))
    monkeypatch.setattr(brain.claude, "_client", None)
    return config_dir
