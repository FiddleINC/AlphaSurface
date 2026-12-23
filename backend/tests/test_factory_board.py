import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[2] / ".github" / "scripts"))

import factory_board  # noqa: E402
from factory_board import CI, CODEX, fetch, place_issue, place_pull, render  # noqa: E402

OWNER = "FiddleINC"
REPO = {"full_name": "FiddleINC/AlphaSurface"}


def named(*names):
    return [{"name": n} for n in names]


def codex(sha="new", findings=False, status="completed", login=CODEX):
    state = {"code_review": {"commit_sha": sha, "has_any_findings": findings, "status": status}}
    return {"user": {"login": login}, "body": f"<!-- codex-review-state:v1 {json.dumps(state)} -->"}


def review(verdict="PASSED", sha="new", login=OWNER):
    return {"user": {"login": login}, "commit_id": sha, "body": f"FACTORY-REVIEW: {verdict}\nReviewed commit"}


def runs(conclusion="success", start=0):
    return [{"id": start + i, "name": name, "conclusion": conclusion} for i, name in enumerate(sorted(CI))]


def pull(**changes):
    """An agent's pull request that has passed everything."""
    return {"number": 90, "title": "Fix it", "body": "Closes #9", "html_url": "https://x/90", "draft": False,
            "labels": named("agent-built"), "mergeable": True, "head": {"sha": "new", "repo": REPO}, "base": {"repo": REPO},
            "runs": runs(), "comments": [codex()], "reviews": [review()], "files": ["frontend/a.js"], "blockers": [], **changes}


def issue(number=9, *names, **changes):
    return {"number": number, "title": f"Ticket {number}", "body": "", "html_url": f"https://x/{number}",
            "user": {"login": OWNER}, "labels": named(*names), "blockers": [], **changes}


@pytest.mark.parametrize("changes, section, reason", [
    ({}, "Merge next", ""),
    ({"draft": True}, "Being built", "draft"),
    # Only results for the current commit count.
    ({"comments": [codex(sha="old")]}, "Waiting for checks", "Codex"),
    ({"reviews": [review(sha="old")]}, "Inspect next", ""),
    ({"comments": [codex(status="running")]}, "Waiting for checks", "Codex"),
    ({"comments": [codex(findings=None)]}, "Waiting for checks", "Codex"),
    ({"runs": []}, "Waiting for checks", "CI"),
    ({"runs": runs()[:2]}, "Waiting for checks", "CI"),
    ({"runs": runs(None)}, "Waiting for checks", "CI"),
    ({"runs": runs("failure")}, "Fix next", "to fix: failing checks"),
    ({"runs": runs(start=10) + runs("failure")}, "Merge next", ""),  # a re-run replaces a failure
    ({"comments": [codex(findings=True)]}, "Fix next", "to fix: Codex's findings"),
    ({"reviews": [review(), review("CHANGES NEEDED")]}, "Fix next", "to fix: the inspector's findings"),
    ({"mergeable": False}, "Fix next", "to fix: merge conflicts"),
    ({"labels": named("agent-built", "agent-changes-needed"), "reviews": [review("CHANGES NEEDED", sha="old")]},
     "Fix next", "the inspector's findings"),
    # Work in someone else's hands is never offered to the fixer.
    ({"labels": [], "runs": runs("failure")}, "Being built", "by the session that opened it"),
    ({"mergeable": None}, "Waiting for checks", "merge conflicts"),
    # The repository is public: a stranger can't pass a review.
    ({"comments": [codex(login="stranger")]}, "Waiting for checks", "Codex"),
    ({"reviews": [review(login="stranger")]}, "Inspect next", ""),
    # What only the owner may do.
    ({"reviews": [review("NEEDS HUMAN")]}, "Waiting for the owner", "decide"),
    ({"labels": named("agent-built", "needs-human"), "runs": runs("failure")}, "Waiting for the owner", "decide"),
    ({"files": ["README.md", ".github/workflows/ci.yml"]}, "Waiting for the owner", "`.github/workflows/ci.yml`"),
    ({"head": {"sha": "new", "repo": None}}, "Waiting for the owner", "outside this repository"),
    # Every pull request from this repository is inspected before the owner is asked, whatever its labels.
    ({"labels": [], "reviews": []}, "Inspect next", ""),
    ({"labels": []}, "Merge next", ""),
    ({"labels": named("agent-built", "needs-human"), "reviews": []}, "Inspect next", ""),
    ({"labels": named("agent-built", "needs-human"), "reviews": [review("NEEDS HUMAN", sha="old")]}, "Inspect next", ""),
    ({"labels": named("agent-built", "needs-human"), "reviews": [], "runs": runs(None)}, "Waiting for checks", "CI"),
    # A pass never overrules the label: only the owner takes it off.
    ({"labels": named("agent-built", "needs-human")}, "Waiting for the owner", "decide"),
])
def test_place_pull(changes, section, reason):
    placed, why = place_pull(pull(**changes), OWNER)
    assert placed == section and reason in why


def test_moving_a_protected_file_still_needs_the_owner(monkeypatch):
    def github(*args):
        path = args[-1]
        if "/files?" in path:
            return [[{"filename": "README.md"}, {"filename": "docs/rules.md", "previous_filename": "CLAUDE.md"}]]
        if "/issues?" in path:
            return [[{"number": 90, "pull_request": {}}]]
        if "/check-runs?" in path:
            return {"check_runs": runs()}
        if "/comments?" in path:
            return [[codex()]]
        if "/reviews?" in path:
            return [[review()]]
        return pull()

    monkeypatch.setattr(factory_board, "gh", github)
    _, [pr] = fetch("repos/x")
    placed, why = place_pull(pr, OWNER)
    assert placed == "Waiting for the owner" and "`CLAUDE.md`" in why


@pytest.mark.parametrize("ticket, section, reason", [
    (issue(9, "agent-ready"), "Build next", ""),
    (issue(9, "agent-building"), "Being built", ""),
    (issue(9, "agent-in-review"), "Triage next", "no open pull request"),
    (issue(9), "Triage next", ""),
    (issue(9, "needs-human", body="**Why a person:** it costs money. More."), "Waiting for the owner", "it costs money."),
    (issue(9, "needs-human", body="**Why a person:** Click here.", user={"login": "stranger"}), "Waiting for the owner", "decide"),
    # Waiting for another ticket wins over every label, so nobody is asked too early.
    (issue(9, "needs-human", blockers=[7, 8]), "Blocked", "waiting for #7, #8"),
    (issue(9, "agent-ready", blockers=[7]), "Blocked", "waiting for #7"),
])
def test_place_issue(ticket, section, reason):
    placed, why = place_issue(ticket, OWNER)
    assert placed == section and reason in why


def section_of(body, name):
    return body.split(f"## {name} (")[1].split("\n## ")[0]


def test_the_board_orders_work_and_lists_each_thing_once():
    body = render(
        [issue(9, "agent-in-review", "P1"), issue(5, "agent-ready", "P3"), issue(8, "agent-ready", "P1"),
         issue(6, "agent-ready", "P1", milestone={"due_on": "2026-12-27T00:00:00Z"}), issue(14, "tracker")],
        [pull()], OWNER)

    up_next = section_of(body, "Build next")
    assert up_next.index("Ticket 6") < up_next.index("Ticket 8") < up_next.index("Ticket 5")
    assert "due 2026-12-27" in up_next
    assert "Fix it · P1" in section_of(body, "Merge next")  # priority comes from its ticket
    assert "Ticket 9" not in body and "Ticket 14" not in body
    assert "Nothing." in section_of(body, "Waiting for the owner")


def test_a_title_cannot_add_links_or_ping_people():
    body = render([issue(9, title="[free](https://evil) @everyone <!-- x")], [], OWNER)
    assert "\\[free\\](https://evil) @\u200beveryone \\<!-- x" in body


def test_building_pauses_at_the_limits():
    ready = [issue(5, "agent-ready")]

    def paused(issues, pulls):
        return "Paused: start nothing new" in section_of(render(issues, pulls, OWNER), "Build next")

    assert not paused(ready, [pull()] * 4)
    assert paused(ready, [pull()] * 5)
    assert paused([*ready, issue(7, "agent-building")], [pull()] * 4)
    three = [issue(n, "agent-building") for n in (1, 2, 3)]
    assert paused([*ready, *three], [])
    # Tickets that already have a draft pull request count as being built, but only once towards the five.
    assert paused([*ready, *three], [pull(draft=True, body="Closes #1, closes #2, closes #3")])
    assert not paused([*ready, *three[:2]], [pull(body="Closes #1, closes #2")] * 4)


def test_a_finished_pull_request_waits_for_its_tickets_blocker():
    body = render([issue(9, "agent-in-review", blockers=[7])], [pull()], OWNER)
    assert "Fix it · all checks passed, but its ticket is waiting for #7" in section_of(body, "Blocked")
    assert "Fix it" not in section_of(body, "Merge next")
