# Alpona

Handwriting-first AI whiteboard. React + tldraw frontend, FastAPI backend. Claude does the reasoning, canvas actions and handwriting recognition; the OpenAI Realtime API does voice only. `README.md` has the feature list, project structure and configuration.

## No ticket, no work

- Before changing anything, find or file the GitHub issue, give it a "Done when" list and mark it in progress. Work found along the way gets its own ticket.
- **No task given? Find what is next:** run `GH_REPO=FiddleINC/AlphaSurface python3 .github/scripts/factory_board.py --print` on the latest `main`. Take the first ticket under "Build next" unless it says paused, and replace its `agent-ready` label with `agent-building` before you start, so nobody else takes it. Leave the other sections to their agents.
- **Don't ask the owner what to work on or whether to merge.** The queue decides both. If it is empty or paused, say so and stop.
- When the work is done and the checks pass, open the pull request without asking and label it `agent-built`, in any session. The inspector, fixer, scout and check-in then take it to the merge, so leave it to them. The limits in `docs/factory/` still apply.
- If a pull request or ticket waits for the owner, label it `needs-human` and say what they need to decide. Without the label, the owner takes it that nothing is needed from them. On a pull request, leave the label to the inspector: it reviews first and adds the label only if the owner is needed. Anything it passes is merged without asking.

## Check your work

Run all of these before you push. CI runs the same ones on every pull request.

```bash
cd backend && uv run pytest
cd frontend && npm ci && npm run lint && npm run build && npm test && npm run test:fullstack
```

- None of them need API keys or a running server. Backend tests use fake Claude/OpenAI clients; browser tests (`frontend/e2e/`) use `e2e/fakeBackend.js`; the full-stack test (`frontend/e2e-fullstack/`) starts the real backend and frontend with `fakeClaude.js` in place of Claude. Keep it that way: tests never call a real AI service.
- First browser run on a new machine: `npx playwright install chromium`.
- A change in behaviour comes with a test. UI or canvas behaviour goes in `frontend/e2e/`, backend logic in `backend/tests/`.
- Never skip, delete or loosen a test to get a pass. If a test is wrong, say why in the pull request.
- Passing tests don't show that the AI's answers are good. Nothing measures that yet, so call out any change to `prompts/system.txt`, tool docstrings, models or effort levels in the pull request.

## How it fits together

- Browser → backend over `/ws`: `canvas_snapshot`, `canvas_image`, `voice_request`, `ink_ask`, `set_mode`. Handled in `backend/main.py`.
- Backend → browser over `/ws`: `ai_status`, `ai_reply`, `voice_result` (handled in `agent/AlphaSurfaceInner.jsx`); every other type is a canvas action, handled in `canvas/canvasActions.js`.
- Handwriting: strokes → pause → `ink/inkRecognition.js` → `POST /api/ink/recognize` → result stored in the lead stroke's `meta.ink`.
- Modes (Tutor, Checker, Collaborator, Quiet): the rules live in `backend/brain/modes.py`, the labels in `components/modeInfo.js`.
- "Explain my board": `board/explainBoard.js` → `POST /api/board/explain` → `ExplainPanel.jsx`.
- Claude's tools put actions on `canvas_action_queue`; `main.py` broadcasts them.

## Rules that are easy to break

- **New canvas action:** the backend emitter and `canvasActions.js` must change together. Add the type to `PAYLOAD_ACTIONS`, or the browser drops it with only a console warning.
- **New Claude tool:** a typed function with a clear docstring in `backend/tools/`, added to `AGENT_TOOLS`. The signature and docstring *are* the tool definition Claude sees. Keep the list order stable, because it is part of the cached prompt.
- **Shape ids:** always send them to the browser with the `shape:` prefix (`tools.state.full_id`). Claude sees them without it.
- **Undo:** each AI change is its own undo step. Animations and recognition results write with `history: "ignore"` so they never add steps.
- **Colours:** aliases live in both `backend/tools/colors.py` and `canvasActions.js`. Keep them the same.
- **Models and settings** go in `backend/model_config.py` with an env override and a row in the README table.
- **Keys stay on the backend.** The browser only ever gets a short-lived Realtime key.

## Small code, focused reviews

- Writing or fixing code: follow `.claude/skills/ponytail/SKILL.md` (level: full). Reuse what is here and make the smallest change that fully solves the problem.
- Reviewing: use sections 1 to 3 of `.claude/skills/ponytail-review/SKILL.md`. Report real problems only, briefly, each with the case that makes it fail. Code that should not exist is worth reporting, but blocks a merge only if it causes a real problem.
- This file, and any output format you were given, win over those skills. In particular, a change in behaviour always comes with a test.
- Both are copies of [Ponytail](https://github.com/DietrichGebert/ponytail) at commit `c018488` (MIT). Update them on purpose, after reading the changes.

## Not safe for public use yet

The backend keeps one board in memory, shared by every connected browser, and has no login or rate limits. Don't deploy it publicly or add features that assume separate users until that is fixed.

## Ask a person first

- Deploying, or anything that spends money
- Secrets, login, or how user data is stored
- Weakening CI, tests or these rules
- Adding a paid service or a large dependency
