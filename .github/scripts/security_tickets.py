"""Turn Trivy and Semgrep reports into GitHub issues, one per piece of work.

The repository is public: a leaked secret gets a ticket that doesn't say where it is.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

BOT = "github-actions[bot]"
MARKER = re.compile(r"<!-- security-scan:(\S+) (\w+) -->")


def ticket(key, ids, title, problem, done, labels=("security",)):
    digest = hashlib.sha256("\n".join(sorted(ids)).encode()).hexdigest()[:12]
    body = (
        f"**Problem:** {problem}\n\n**Done when**\n"
        + "\n".join(f"- {line}" for line in done)
        + f"\n\n---\n_Filed by the security scan (`.github/workflows/security.yml`)._\n<!-- security-scan:{key} {digest} -->"
    )
    return {"key": key, "digest": digest, "title": title, "body": body, "labels": list(labels)}


def flagged_text(path, start, end):
    """The flagged source itself, so a new value on the same line counts as a new finding."""
    lines = Path(path).read_text(errors="replace").splitlines()[start - 1:end]
    return "\n".join([path, *lines])


def build_tickets(trivy, semgrep):
    tickets, secrets, rules = [], [], defaultdict(list)
    for result in trivy.get("Results") or []:
        target = result["Target"]
        secrets += [flagged_text(target, s["StartLine"], s["EndLine"]) for s in result.get("Secrets") or []]
        vulns = result.get("Vulnerabilities") or []
        if vulns:
            rows = sorted(
                f"| {v['PkgName']} | {v['InstalledVersion']} | {v['FixedVersion']} | {v['Severity']} "
                f"| [{v['VulnerabilityID']}]({v.get('PrimaryURL', '')}) |"
                for v in vulns
            )
            tickets.append(ticket(
                f"deps:{target}",
                [f"{v['PkgName']} {v['VulnerabilityID']}" for v in vulns],
                f"Security: update vulnerable packages in {target}",
                f"`{target}` locks package versions with known high or critical vulnerabilities.\n\n"
                "| Package | Locked | Fixed in | Severity | Advisory |\n|---|---|---|---|---|\n" + "\n".join(rows),
                [
                    "Every package above is locked at a fixed version, using the smallest upgrades that do it.",
                    "All checks in `CLAUDE.md` pass.",
                    "The pull request names any package that can't be upgraded yet, and why.",
                ],
            ))
    for r in semgrep["results"]:
        if "secrets" in r["check_id"].split("."):
            secrets.append(flagged_text(r["path"], r["start"]["line"], r["end"]["line"]))
        elif r["extra"]["metadata"].get("confidence") != "LOW":  # mostly false alarms
            rules[r["check_id"]].append((r["path"], r["start"]["line"], r["extra"]["message"].strip(),
                                         flagged_text(r["path"], r["start"]["line"], r["end"]["line"])))

    for rule, places in rules.items():
        tickets.append(ticket(
            f"rule:{rule}",
            [text for *_, text in places],  # not line numbers, which move with unrelated edits
            f"Security: {rule.split('.')[-1]} in {places[0][0]}" + (f" and {len(places) - 1} more" if len(places) > 1 else ""),
            f"the scan rule `{rule}` matched.\n\n{places[0][2]}\n\n"
            + "\n".join(f"- `{path}` line {line}" for path, line, *_ in places),
            [
                "Each place is fixed, or shown in the pull request to be a false alarm and marked with a "
                "`nosemgrep: <rule>` comment that gives the reason.",
                "A test covers any change in behaviour.",
            ],
        ))
    if secrets:
        tickets.append(ticket(
            "secrets",
            secrets,
            "Security: possible secret committed to the repository",
            f"the scan found {len(secrets)} possible secret(s). This issue is public, so it doesn't say where. "
            "To see them, run `trivy fs --scanners secret .` and `semgrep scan --config p/default .` in a fresh clone.",
            ["The owner has replaced each real secret with its provider; deleting it from the code is not enough."],
            ("security", "needs-human"),
        ))
    return tickets


def plan(tickets, issues):
    """Decide what to do: (create, [(issue number, ticket)] to refresh)."""
    open_issues, dismissed = {}, set()
    for issue in issues:
        found = MARKER.search(issue["body"] or "")
        if not found or issue["user"]["login"] != BOT:
            continue  # anyone can open an issue here, so only trust our own markers
        if issue["state"] == "open":
            open_issues[found[1]] = issue
        elif issue["state_reason"] == "not_planned":
            dismissed.add(found.groups())
    create, refresh = [], []
    for t in tickets:
        current = open_issues.get(t["key"])
        if current:
            if current["body"] != t["body"]:
                refresh.append((current["number"], t))
        elif (t["key"], t["digest"]) not in dismissed:
            create.append(t)
    return create, refresh


def gh(*args, data=None):
    out = subprocess.run(["gh", "api", *args, *(["--input", "-"] if data else [])],
                         input=json.dumps(data) if data else None, text=True, check=True, stdout=subprocess.PIPE)
    return json.loads(out.stdout)


def main(trivy_path, semgrep_path):
    with open(trivy_path) as trivy, open(semgrep_path) as semgrep:
        tickets = build_tickets(json.load(trivy), json.load(semgrep))
    repo = f"repos/{os.environ['GH_REPO']}"
    pages = gh("--paginate", "--slurp", f"{repo}/issues?state=all&per_page=100")
    create, refresh = plan(tickets, [issue for page in pages for issue in page])
    for t in create:
        issue = gh(f"{repo}/issues", data={k: t[k] for k in ("title", "body", "labels")})
        print("Filed", issue["html_url"])
    for number, t in refresh:
        issue = gh("-X", "PATCH", f"{repo}/issues/{number}", data={"title": t["title"], "body": t["body"]})
        print("Updated", issue["html_url"])
    print(f"{len(tickets)} open problem(s), {len(create)} new, {len(refresh)} updated")


if __name__ == "__main__":
    main(*sys.argv[1:])
