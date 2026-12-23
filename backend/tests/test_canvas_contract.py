"""Every canvas action the backend can send must be accepted and handled by the browser.

Reads the source of both sides, so a new emitter is covered without being listed here.
"""

import ast
import re
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
CANVAS_ACTIONS_JS = BACKEND.parent / "frontend" / "src" / "canvas" / "canvasActions.js"

# Sent over the same socket, but handled in agent/AlphaSurfaceInner.jsx: not canvas actions.
MESSAGES = {"ai_status", "ai_reply", "voice_result"}

# main.py's drain loop re-sends what the tools queued; those are read where they are queued.
FORWARDS = {("main.py", "broadcast(action)")}


# ── Backend: which types can be sent ─────────────────────────────────────────

def _dict_value(node: ast.Dict, key: str) -> ast.expr | None:
    return next((v for k, v in zip(node.keys, node.values)
                 if isinstance(k, ast.Constant) and k.value == key), None)


def _is_envelope(node: ast.AST) -> bool:
    """A {"type": ..., "payload": ...} literal, the shape of every message to the browser."""
    return isinstance(node, ast.Dict) and bool(_dict_value(node, "type") and _dict_value(node, "payload"))


def _is_send(call: ast.Call) -> bool:
    func = ast.unparse(call.func)
    return (func.endswith("canvas_action_queue.put_nowait") or func.endswith("canvas_action_queue.put")
            or func.split(".")[-1] in ("broadcast", "broadcast_fn"))


def _strings(node: ast.expr, scope: ast.AST) -> set[str] | None:
    """Every string `node` can be, following plain assignments in `scope`; None if unknown."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return {node.value}
    if isinstance(node, ast.IfExp):
        options = [node.body, node.orelse]
    elif isinstance(node, ast.Name):
        bindings = [n for n in ast.walk(scope)
                    if (isinstance(n, ast.Name) and n.id == node.id and isinstance(n.ctx, ast.Store))
                    or (isinstance(n, ast.arg) and n.arg == node.id)]
        options = [n.value for n in ast.walk(scope) if isinstance(n, ast.Assign)
                   and any(isinstance(t, ast.Name) and t.id == node.id for t in n.targets)]
        if not options or len(options) != len(bindings):
            return None
    else:
        return None
    found = [_strings(o, scope) for o in options]
    return None if None in found else set().union(*found)


def _sent_types(source: str, filename: str) -> tuple[set[str], list[str]]:
    """(types sent, places where the type can't be read from the source)."""
    types, unreadable = set(), []

    def visit(node: ast.AST, scope: ast.AST) -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            scope = node
        if _is_envelope(node):
            found = _strings(_dict_value(node, "type"), scope)
            if found is None:
                unreadable.append(f"{filename}:{node.lineno}")
            else:
                types.update(found)
        elif (isinstance(node, ast.Call) and _is_send(node)
              and not (node.args and _is_envelope(node.args[0]))
              and (filename, ast.unparse(node)) not in FORWARDS):
            unreadable.append(f"{filename}:{node.lineno}")
        for child in ast.iter_child_nodes(node):
            visit(child, scope)

    tree = ast.parse(source)
    visit(tree, tree)
    return types, unreadable


def _backend_types() -> tuple[set[str], list[str]]:
    types, unreadable = set(), []
    for path in sorted(BACKEND.rglob("*.py")):
        rel = path.relative_to(BACKEND)
        if rel.parts[0] == "tests" or any(part.startswith(".") for part in rel.parts):
            continue
        found, unknown = _sent_types(path.read_text(encoding="utf-8"), rel.as_posix())
        types |= found
        unreadable += unknown
    return types, unreadable


# ── Browser: which types are accepted and handled ────────────────────────────

def _browser_types() -> tuple[set[str], set[str]]:
    """(accepted by validateCanvasAction, handled by a `case` in handleCanvasMessage)."""
    js = re.sub(r"^\s*//.*$", "", CANVAS_ACTIONS_JS.read_text(encoding="utf-8"), flags=re.M)

    def set_literal(name: str) -> str:
        match = re.search(rf"const {name} = new Set\(\[(.*?)\]\)", js, re.S)
        assert match, f"{name} not found in {CANVAS_ACTIONS_JS.name}; update this test's parser"
        return match.group(1)

    valid = set_literal("VALID_ACTIONS")
    assert "...PAYLOAD_ACTIONS" in valid
    accepted = set(re.findall(r'"(\w+)"', set_literal("PAYLOAD_ACTIONS") + valid))

    _, found, body = js.partition("switch (message.type) {")
    assert found, f"action switch not found in {CANVAS_ACTIONS_JS.name}; update this test's parser"
    # Four spaces: this switch's own cases, not those of one nested inside a case.
    return accepted, set(re.findall(r'^ {4}case "(\w+)":', body, re.M))


# ── The contract ─────────────────────────────────────────────────────────────

def test_browser_accepts_and_handles_every_backend_action():
    sent, unreadable = _backend_types()
    assert not unreadable, (
        f"can't tell which action type is sent at {unreadable}; "
        'send a {"type": ..., "payload": ...} literal whose type is a plain string')
    assert MESSAGES <= sent, "MESSAGES lists a type the backend no longer sends"
    actions = sent - MESSAGES

    accepted, handled = _browser_types()
    assert not actions - accepted, (
        f"the browser would drop {sorted(actions - accepted)}: add to PAYLOAD_ACTIONS in canvasActions.js")
    assert not accepted - handled, (
        f"{sorted(accepted - handled)} accepted by canvasActions.js but its switch has no case for it")


@pytest.mark.parametrize("source, types", [
    ('q.canvas_action_queue.put_nowait({"type": "a", "payload": {}})', {"a"}),
    ('def f(x):\n if x: t = "a"\n else: t = "b"\n broadcast_fn({"type": t, "payload": {}})', {"a", "b"}),
    ('msg = {"type": "a" if x else "b", "payload": {}}', {"a", "b"}),
])
def test_scan_finds_sent_types(source, types):
    assert _sent_types(source, "x.py") == (types, [])


@pytest.mark.parametrize("source", [
    'canvas_action_queue.put_nowait(action)',
    'self.broadcast({"type": "a"})',
    'def f(t): broadcast({"type": t, "payload": {}})',
    'def f(t):\n if not t: t = "a"\n broadcast({"type": t, "payload": {}})',
    'for t in names:\n broadcast({"type": t, "payload": {}})',
])
def test_scan_reports_types_it_cannot_read(source):
    assert _sent_types(source, "x.py")[1]
