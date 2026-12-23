"""Before start.py starts the app: is there a Claude key or sign-in, and is voice on? Never prints a key."""

import os
import shutil
import sys

import main  # noqa: F401  (loads .env exactly as the server does)
from model_config import PLACEHOLDER_KEYS, has_claude_credentials, has_openai_credentials

ANT_INSTALL = "https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart"


def claude_problem() -> str | None:
    if os.environ.get("ANTHROPIC_API_KEY", "").strip() in PLACEHOLDER_KEYS:
        return ("ANTHROPIC_API_KEY is still the example text from the README. Remove it from backend/.env "
                "(or from your environment), or replace it with a real key.")
    if has_claude_credentials():
        return None
    install = "" if shutil.which("ant") else f"install `ant` from {ANT_INSTALL}, then "
    return (f"No Claude access found. To sign in, {install}run `ant auth login`. "
            "Or add ANTHROPIC_API_KEY=<your key> to backend/.env.")


if __name__ == "__main__":
    if not has_openai_credentials():
        print("Voice is off: no OpenAI key found. To turn it on, add OPENAI_API_KEY=<your key> to backend/.env.")
    sys.exit(claude_problem())
