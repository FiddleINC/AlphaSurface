# AlphaSurface: guide for agents

Read `CLAUDE.md` first. It has the architecture, the checks to run and the rules that are easy to break, and it applies to every agent.

## Code Review Rules

Report only problems you can point to in the code, with the input or situation that makes it fail. Skip style preferences. Finding nothing is a valid result.

Follow sections 1 to 3 of `.claude/skills/ponytail-review/SKILL.md` for what to look for. Keep each finding short, and report oversized or duplicated code only when the smaller version is clear.

Treat these as P1:

- The change does not fully do what its linked issue asks, or changes things the issue did not ask for.
- A canvas action type exists on only one side: the backend emitter, or `PAYLOAD_ACTIONS` and the handler in `frontend/src/canvas/canvasActions.js`.
- A shape id reaches the browser without the `shape:` prefix.
- An AI change that is not its own undo step, or an animation or recognition result that adds one.
- An API key, or anything secret, can reach the browser, the logs or the repository.
- A test is skipped, deleted or loosened, a test calls a real AI service, or changed behaviour has no test.
- CI (`.github/`), `CLAUDE.md` or this file is weakened.
- Changes to `backend/prompts/`, tool docstrings, `backend/brain/modes.py`, models or effort levels that the pull request does not call out. Nothing measures AI quality yet, so a person decides these.
- Code that assumes separate users: the backend keeps one board shared by every browser.
