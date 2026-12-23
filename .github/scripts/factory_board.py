"""Rewrite one GitHub issue so it always says what needs the owner, what can merge and what is next.

Everything here is worked out from GitHub each time. Nothing is stored, so the board can't drift.
"""
import json
import os
import re
import subprocess
import time
from collections import defaultdict

from security_tickets import BOT, gh

MARKER = "<!-- factory-board -->"
CODEX = "chatgpt-codex-connector[bot]"
CI = {"Backend tests", "Frontend lint and build", "Browser tests"}
# Agents may not merge changes to these. Login, secrets and spending can't be told from a path: the scout reads the diff.
OWNER_ONLY = (".github/", ".claude/", "docs/factory/", "CLAUDE.md", "AGENTS.md",
              "backend/prompts/", "backend/brain/modes.py", "backend/model_config.py")
SECTIONS = {
    "Needs you": "Nothing. The agents can carry on.",
    "Ready to merge": "Nothing.",
    "In review": "Nothing.",
    "Being built": "Nothing.",
    "Up next": "Nothing is ready to build.",
    "Blocked": "Nothing.",
    "Needs triage": "Nothing.",
}
NOTES = {
    "Ready to merge": "Every check passed. The scout reads the change once more, then merges it.",
    "Up next": "Builders take these from the top.",
    "Blocked": "Each moves on by itself once the tickets it waits for are closed.",
}


def labels(item):
    return {label["name"] for label in item["labels"]}


def ci_state(runs):
    latest = {run["name"]: run for run in sorted(runs, key=lambda r: r["id"])}
    results = [latest[name]["conclusion"] if name in latest else None for name in CI]
    if any(r not in (None, "success") for r in results):
        return "failed"
    return "running" if None in results else "passed"


def codex_state(comments, sha):
    """Codex keeps one comment up to date with the commit it reviewed."""
    for comment in reversed(comments):
        found = re.search(r"<!-- codex-review-state:v1 (\{.*?\}) -->", comment["body"] or "")
        if found and comment["user"]["login"] == CODEX:
            review = json.loads(found[1]).get("code_review") or {}
            if review.get("commit_sha") != sha or review.get("status") != "completed":
                return "waiting"
            return {True: "findings", False: "passed"}.get(review.get("has_any_findings"), "waiting")
    return "waiting"


def inspector_state(reviews, sha, owner):
    for review in reversed(reviews):
        found = re.match(r"FACTORY-REVIEW: (PASSED|CHANGES NEEDED|NEEDS HUMAN)", review["body"] or "")
        if found and review["user"]["login"] == owner and review["commit_id"] == sha:
            return found[1]
    return "waiting"


def place_pull(pr, owner):
    """Which section a pull request belongs in, and why."""
    if pr["draft"]:
        return "Being built", "draft pull request"
    sha, names = pr["head"]["sha"], labels(pr)
    ci, codex = ci_state(pr["runs"]), codex_state(pr["comments"], sha)
    inspector = inspector_state(pr["reviews"], sha, owner)
    by_agents = "agent-built" in names and (pr["head"]["repo"] or {}).get("full_name") == pr["base"]["repo"]["full_name"]

    to_fix = [text for wrong, text in [
        (ci == "failed", "failing checks"),
        (pr["mergeable"] is False, "merge conflicts"),
        (codex == "findings", "Codex's findings"),
        (inspector == "CHANGES NEEDED", "the inspector's findings"),
    ] if wrong]
    waiting = [text for missing, text in [
        (ci == "running", "CI"),
        (pr["mergeable"] is None, "GitHub's check for merge conflicts"),
        (codex == "waiting", "Codex"),
        (by_agents and inspector == "waiting", "the inspector"),
    ] if missing]
    state = "; ".join(part for part in [
        "to fix: " + ", ".join(to_fix) if to_fix else "",
        "waiting for " + ", ".join(waiting) if waiting else "",
    ] if part)

    if "needs-human" in names or inspector == "NEEDS HUMAN":
        return "Needs you", f"decide on this pull request ({state or 'all checks passed'})"
    if state:
        return "In review", state
    if pr["blockers"]:
        return "Blocked", "all checks passed, but its ticket is waiting for " + ", ".join(f"#{n}" for n in pr["blockers"])
    if not by_agents:
        return "Needs you", "review and merge: all checks passed, and agents only merge their own work"
    owner_only = [path for path in pr["files"] if path.startswith(OWNER_ONLY)]
    if owner_only:
        return "Needs you", f"review and merge: all checks passed, and it changes `{owner_only[0]}`"
    return "Ready to merge", "all checks passed"


def place_issue(issue, owner):
    names = labels(issue)
    if issue["blockers"]:
        return "Blocked", "waiting for " + ", ".join(f"#{n}" for n in issue["blockers"])
    if "needs-human" in names:
        # Anyone can open an issue here, so only the owner's own text is repeated.
        why = re.search(r"\*\*Why a person:\*\* (.+?[.!?])(?:\s|$)", issue["body"] or "")
        return "Needs you", why[1] if why and issue["user"]["login"] == owner else "decide"
    if "agent-building" in names:
        return "Being built", ""
    if "agent-in-review" in names:
        return "In review", "no open pull request found, so the label is probably wrong"
    if "agent-ready" in names:
        return "Up next", ""
    return "Needs triage", ""


def priority(item):
    return min(labels(item) & {"P0", "P1", "P2", "P3"}, default="P4")


def line(item, why):
    title = re.sub(r"([\\`*_\[\]<>|])", r"\\\1", item["title"]).replace("@", "@\u200b")  # no links or pings from titles
    due = ((item.get("milestone") or {}).get("due_on") or "")[:10]
    notes = [priority(item) if priority(item) != "P4" else "", f"due {due}" if due else "", why]
    return " · ".join([f"[#{item['number']}]({item['html_url']}) {title}", *filter(None, notes)])


def next_steps(sections, open_pulls):
    """The one thing to do now, for the owner and for the agents. Same limits as docs/factory/builder.md."""
    def first(name):
        return line(*sections[name][0]) if sections[name] else ""

    building = [item for item, _ in sections["Being built"] if "head" not in item]  # tickets, not draft pull requests
    if len(building) >= 3 or open_pulls + len(building) >= 5:
        build = f"nothing new for now: open pull requests: {open_pulls}, tickets being built: {len(building)} (limits: 5 together, 3 being built)"
    else:
        build = first("Up next") or "nothing is ready"
    return "\n".join([
        "## Do this next",
        f"- **You:** {first('Needs you') or 'nothing'}",
        f"- **Merge:** {first('Ready to merge') or 'nothing has passed everything yet'}",
        f"- **Review or fix:** {first('In review') or 'nothing'}",
        f"- **Build:** {build}",
    ])


def render(issues, pulls, owner):
    placed, in_pull = defaultdict(list), set()
    for pr in pulls:
        closes = {int(n) for n in re.findall(r"(?i)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):? #(\d+)", pr["body"] or "")}
        in_pull |= closes
        tickets = [issue for issue in issues if issue["number"] in closes]
        pr = {**pr, "labels": pr["labels"] + [{"name": priority(t)} for t in tickets],
              "blockers": sorted({n for t in tickets for n in t["blockers"]} - closes)}
        section, why = place_pull(pr, owner)
        placed[section].append((pr, why))
    for issue in issues:
        if "tracker" in labels(issue):
            continue
        section, why = place_issue(issue, owner)
        if issue["number"] in in_pull and section != "Needs you":
            continue  # its pull request is already on the board
        placed[section].append((issue, why))

    out = ["Updated by itself when a ticket or pull request changes, and every hour. Edits here are overwritten."]
    for items in placed.values():
        # Pull requests go first within a priority: finishing one frees a place for new work.
        items.sort(key=lambda pair: (priority(pair[0]), "head" not in pair[0], pair[0]["number"]))
    out.append(next_steps(placed, len(pulls)))
    for section, empty in SECTIONS.items():
        items = placed[section]
        out.append(f"## {section} ({len(items)})")
        if items and section in NOTES:
            out.append(NOTES[section])
        out.append("\n".join(f"{i}. {line(*pair)}" for i, pair in enumerate(items, 1)) or empty)
    return "\n\n".join([*out, f"---\n_Written by `.github/workflows/board.yml`._\n{MARKER}"])


def fetch(repo):
    def every(path):
        return [item for page in gh("--paginate", "--slurp", f"{repo}/{path}") for item in page]

    everything = every("issues?state=open&per_page=100")
    issues = [i for i in everything if "pull_request" not in i]
    for issue in issues:
        blocked = (issue.get("issue_dependencies_summary") or {}).get("blocked_by")
        issue["blockers"] = [b["number"] for b in every(f"issues/{issue['number']}/dependencies/blocked_by")
                             if b["state"] == "open"] if blocked else []
    pulls = []
    for number in (i["number"] for i in everything if "pull_request" in i):
        for _ in range(3):  # GitHub works out merge conflicts only once asked, and says null until it is done
            pr = gh(f"{repo}/pulls/{number}")
            if pr["mergeable"] is not None:
                break
            time.sleep(2)
        pr["runs"] = gh(f"{repo}/commits/{pr['head']['sha']}/check-runs?per_page=100")["check_runs"]
        pr["comments"] = every(f"issues/{number}/comments?per_page=100")
        pr["reviews"] = every(f"pulls/{number}/reviews?per_page=100")
        pr["files"] = [f["filename"] for f in every(f"pulls/{number}/files?per_page=100")]
        pulls.append(pr)
    return issues, pulls


def main():
    repo = f"repos/{os.environ['GH_REPO']}"
    issues, pulls = fetch(repo)
    body = render(issues, pulls, os.environ["GH_REPO"].split("/")[0])
    board = next((i for i in issues if i["user"]["login"] == BOT and MARKER in (i["body"] or "")), None)
    if board is None:
        board = gh(f"{repo}/issues", data={"title": "Board: what needs you, what can merge, what is next",
                                           "body": body, "labels": ["tracker"]})
        # Pinning is a convenience: the board works without it, and the owner can pin it by hand.
        subprocess.run(["gh", "issue", "pin", str(board["number"])])
    elif board["body"] != body:
        gh("-X", "PATCH", f"{repo}/issues/{board['number']}", data={"body": body})
    print(board["html_url"])


if __name__ == "__main__":
    main()
