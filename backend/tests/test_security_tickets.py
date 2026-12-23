import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[2] / ".github" / "scripts"))

from security_tickets import BOT, build_tickets, plan  # noqa: E402

TRIVY = {"Results": [
    {"Target": "backend/uv.lock", "Vulnerabilities": [
        {"PkgName": "urllib3", "InstalledVersion": "2.6.3", "FixedVersion": "2.7.0", "Severity": "HIGH",
         "VulnerabilityID": "CVE-1", "PrimaryURL": "https://example.com/1"},
        {"PkgName": "anyio", "InstalledVersion": "4.12.1", "FixedVersion": "4.14.2", "Severity": "CRITICAL",
         "VulnerabilityID": "CVE-2"},
    ]},
    {"Target": "backend/leaky.py", "Secrets": [{"RuleID": "aws-access-key-id", "StartLine": 2, "EndLine": 2}]},
]}


def finding(rule, path, line, confidence="HIGH"):
    return {"check_id": rule, "path": path, "start": {"line": line}, "end": {"line": line}, "extra": {"message": "Avoid this.", "metadata": {"confidence": confidence}}}


SEMGREP = {"results": [
    finding("python.lang.security.eval", "backend/a.py", 3),
    finding("python.lang.security.eval", "backend/b.py", 9),
    finding("javascript.audit.maybe", "frontend/c.js", 2, confidence="LOW"),
    finding("generic.secrets.security.detected-key", "backend/hidden.py", 1),
]}


@pytest.fixture(autouse=True)
def checkout(tmp_path, monkeypatch):
    (tmp_path / "backend").mkdir()
    (tmp_path / "backend/leaky.py").write_text("import os\nKEY = 'example'\n")
    (tmp_path / "backend/hidden.py").write_text("TOKEN = 'example'\n")
    (tmp_path / "backend/a.py").write_text("\n\neval(a)\n")
    (tmp_path / "backend/b.py").write_text("\n" * 8 + "eval(b)\n")
    monkeypatch.chdir(tmp_path)


def tickets():
    return {t["key"]: t for t in build_tickets(TRIVY, SEMGREP)}


def issue(t, state="open", reason=None, author=BOT, number=5):
    return {"number": number, "state": state, "state_reason": reason, "body": t["body"], "user": {"login": author}}


def test_one_ticket_per_lockfile_and_per_rule():
    found = tickets()
    assert set(found) == {"deps:backend/uv.lock", "rule:python.lang.security.eval", "secrets"}
    deps = found["deps:backend/uv.lock"]["body"]
    assert "| urllib3 | 2.6.3 | 2.7.0 | HIGH |" in deps and "CVE-2" in deps
    code = found["rule:python.lang.security.eval"]["body"]
    assert "`backend/a.py` line 3" in code and "`backend/b.py` line 9" in code


def test_secret_ticket_needs_a_person_and_does_not_say_where():
    found = tickets()
    assert found["secrets"]["labels"] == ["security", "needs-human"]
    everything = "".join(t["title"] + t["body"] for t in found.values())
    assert "leaky.py" not in everything and "hidden.py" not in everything


def test_a_dismissed_secret_ticket_comes_back_when_the_value_changes():
    before = tickets()["secrets"]
    dismissed = issue(before, "closed", "not_planned")
    assert plan([tickets()["secrets"]], [dismissed]) == ([], [])
    for path, text in [("backend/leaky.py", "import os\nKEY = 'a real one'\n"), ("backend/hidden.py", "TOKEN = 'a real one'\n")]:
        original = Path(path).read_text()
        Path(path).write_text(text)
        after = tickets()["secrets"]
        assert plan([after], [dismissed]) == ([after], [])
        assert "a real one" not in after["body"]
        Path(path).write_text(original)


def test_a_dismissed_rule_ticket_comes_back_only_for_a_new_finding():
    rule, path = "python.lang.security.eval", Path("backend/a.py")

    def scan(text, *lines):
        path.write_text(text)
        return build_tickets({}, {"results": [finding(rule, str(path), n) for n in lines]})[0]

    dismissed = issue(scan("eval(a)\n", 1), "closed", "not_planned")
    moved = scan("import os\neval(a)\n", 2)
    assert plan([moved], [dismissed]) == ([], [])
    for text, lines in [("eval(a)\neval(b)\n", (1, 2)), ("eval(a)\neval(a)\n", (1, 2)), ("eval(b)\n", (1,))]:
        after = scan(text, *lines)
        assert plan([after], [dismissed]) == ([after], [])


def test_the_scan_never_approves_its_own_tickets():
    assert all("agent-ready" not in t["labels"] for t in tickets().values())


def test_clean_scan_files_nothing():
    assert build_tickets({}, {"results": []}) == []


def test_plan_does_not_file_twice_and_refreshes_open_tickets():
    t = tickets()["deps:backend/uv.lock"]
    assert plan([t], []) == ([t], [])
    assert plan([t], [issue(t)]) == ([], [])
    newer = build_tickets({"Results": [{**TRIVY["Results"][0], "Vulnerabilities": TRIVY["Results"][0]["Vulnerabilities"][:1]}]}, {"results": []})[0]
    assert plan([newer], [issue(t)]) == ([], [(5, newer)])


def test_plan_respects_not_planned_until_the_findings_change():
    t = tickets()["deps:backend/uv.lock"]
    dismissed = issue(t, "closed", "not_planned")
    assert plan([t], [dismissed]) == ([], [])
    changed = {**t, "digest": "different"}
    assert plan([changed], [dismissed]) == ([changed], [])
    # Closed as done but still found: the fix didn't work, so file it again.
    assert plan([t], [issue(t, "closed", "completed")]) == ([t], [])


def test_plan_ignores_markers_in_other_peoples_issues():
    t = tickets()["secrets"]
    assert plan([t], [issue(t, author="stranger")]) == ([t], [])
