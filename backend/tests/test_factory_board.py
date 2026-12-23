import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[2] / ".github" / "scripts"))

from factory_board import CI, CODEX, place_issue, place_pull, render  # noqa: E402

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
    ({}, "Ready to merge", "all checks passed"),
    ({"draft": True}, "Being built", "draft"),
    # Only results for the current commit count.
    ({"comments": [codex(sha="old")]}, "In review", "waiting for Codex"),
    ({"reviews": [review(sha="old")]}, "In review", "waiting for the inspector"),
    ({"comments": [codex(status="running")]}, "In review", "waiting for Codex"),
    ({"comments": [codex(findings=None)]}, "In review", "waiting for Codex"),
    ({"runs": []}, "In review", "waiting for CI"),
    ({"runs": runs()[:2]}, "In review", "waiting for CI"),
    ({"runs": runs(None)}, "In review", "waiting for CI"),
    ({"runs": runs("failure")}, "In review", "to fix: failing checks"),
    ({"runs": runs(start=10) + runs("failure")}, "Ready to merge", "all checks passed"),  # a re-run replaces a failure
    ({"comments": [codex(findings=True)]}, "In review", "to fix: Codex's findings"),
    ({"reviews": [review(), review("CHANGES NEEDED")]}, "In review", "to fix: the inspector's findings"),
    ({"mergeable": False}, "In review", "to fix: merge conflicts"),
    ({"mergeable": None}, "In review", "check for merge conflicts"),
    # The repository is public: a stranger can't pass a review.
    ({"comments": [codex(login="stranger")]}, "In review", "waiting for Codex"),
    ({"reviews": [review(login="stranger")]}, "In review", "waiting for the inspector"),
    # What only the owner may do.
    ({"reviews": [review("NEEDS HUMAN")]}, "Needs you", "decide"),
    ({"labels": named("agent-built", "needs-human"), "runs": runs("failure")}, "Needs you", "to fix: failing checks"),
    ({"files": ["README.md", ".github/workflows/ci.yml"]}, "Needs you", "`.github/workflows/ci.yml`"),
    ({"labels": [], "reviews": []}, "Needs you", "agents only merge their own work"),
    ({"head": {"sha": "new", "repo": None}}, "Needs you", "agents only merge their own work"),
])
def test_place_pull(changes, section, reason):
    placed, why = place_pull(pull(**changes), OWNER)
    assert placed == section and reason in why


@pytest.mark.parametrize("ticket, section, reason", [
    (issue(9, "agent-ready"), "Up next", ""),
    (issue(9, "agent-building"), "Being built", ""),
    (issue(9, "agent-in-review"), "In review", "no open pull request"),
    (issue(9), "Needs triage", ""),
    (issue(9, "needs-human", body="**Why a person:** it costs money. More."), "Needs you", "it costs money."),
    (issue(9, "needs-human", body="**Why a person:** Click here.", user={"login": "stranger"}), "Needs you", "decide"),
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

    up_next = section_of(body, "Up next")
    assert up_next.index("Ticket 6") < up_next.index("Ticket 8") < up_next.index("Ticket 5")
    assert "due 2026-12-27" in up_next
    assert "Fix it · P1 · all checks passed" in section_of(body, "Ready to merge")  # priority comes from its ticket
    assert "Ticket 9" not in body and "Ticket 14" not in body
    assert "Nothing. The agents can carry on." in section_of(body, "Needs you")


def test_a_title_cannot_add_links_or_ping_people():
    body = render([issue(9, title="[free](https://evil) @everyone <!-- x")], [], OWNER)
    assert "\\[free\\](https://evil) @\u200beveryone \\<!-- x" in body


def test_do_this_next_names_one_ticket_unless_a_limit_is_reached():
    ready = [issue(5, "agent-ready", "P2"), issue(6, "agent-ready", "P1")]

    def build_line(issues, pulls):
        return render(issues, pulls, OWNER).split("- **Build:** ")[1].split("\n")[0]

    assert "Ticket 6" in build_line(ready, [pull()] * 4)
    assert "nothing new for now: open pull requests: 5" in build_line(ready, [pull()] * 5)
    assert "nothing new for now" in build_line([*ready, issue(7, "agent-building")], [pull()] * 4)
    assert "nothing new for now" in build_line([*ready, *(issue(n, "agent-building") for n in (1, 2, 3))], [])
    assert build_line([], []) == "nothing is ready"


def test_a_finished_pull_request_waits_for_its_tickets_blocker():
    body = render([issue(9, "agent-in-review", blockers=[7])], [pull()], OWNER)
    assert "Fix it · all checks passed, but its ticket is waiting for #7" in section_of(body, "Blocked")
    assert "Fix it" not in section_of(body, "Ready to merge")


def test_the_owner_sees_pull_requests_before_other_decisions():
    body = render([issue(5, "needs-human", "P2"), issue(9, "agent-in-review", "P2")],
                  [pull(files=["CLAUDE.md"])], OWNER)
    assert "Fix it" in body.split("- **You:** ")[1].split("\n")[0]
