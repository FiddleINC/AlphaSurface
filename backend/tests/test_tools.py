"""Canvas tools, placement, shape ids and sub-agent layout — no API keys needed."""

import asyncio

import pytest

from tools import smart_write, state


def _drain(q):
    out = []
    while not q.empty():
        out.append(q.get_nowait())
    return out


@pytest.fixture
def board(monkeypatch):
    monkeypatch.setitem(state.canvas_state, "shapes", [
        {"id": "shape:a", "type": "geo", "x": 0, "y": 0, "w": 200, "h": 100, "text": "Alpha"},
        {"id": "shape:b", "type": "note", "x": 400, "y": 0, "w": 200, "h": 200, "text": "Beta"},
    ])
    monkeypatch.setitem(state.canvas_state, "viewport", {"x": 0, "y": 0, "w": 1600, "h": 1000, "zoom": 1})
    monkeypatch.setitem(state.canvas_state, "selected_shape_ids", [])
    _drain(state.canvas_action_queue)
    state._clear_local_registry()
    yield
    _drain(state.canvas_action_queue)
    state._clear_local_registry()


# ── Shape ids: the model sees ids without "shape:"; the browser needs them ───

def test_tools_send_full_shape_ids(board):
    from tools.basic_write import bind_arrow, delete_shapes, move_shape, update_shape
    from tools.organize import align_shapes, distribute_shapes, stack_shapes

    bind_arrow("a", "shape:b", "", "")
    delete_shapes(["a", "shape:b"])
    move_shape("a", 1, 2)
    update_shape("b", "hi", "")
    align_shapes(["a", "b"], "top")
    distribute_shapes(["a", "b", "c"], "horizontal")
    stack_shapes(["a", "b"], "vertical")
    actions = {a["type"]: a["payload"] for a in _drain(state.canvas_action_queue)}

    assert actions["bind_arrow"]["fromShapeId"] == "shape:a"
    assert actions["bind_arrow"]["toShapeId"] == "shape:b"
    assert actions["delete_shapes"]["shapeIds"] == ["shape:a", "shape:b"]
    assert actions["move_shape"]["shapeId"] == "shape:a"
    assert actions["update_shape"]["shapeId"] == "shape:b"
    for kind in ("align_shapes", "distribute_shapes", "stack_shapes"):
        assert all(i.startswith("shape:") for i in actions[kind]["shapeIds"]), kind


def test_selected_shapes_match_snapshot_ids_without_prefix(board):
    from brain.canvas_agent import board_summary
    from tools.snapshot import apply_snapshot
    from tools.spatial_read import get_selected_shapes

    apply_snapshot({
        "blurryShapes": [{"shapeId": "a", "type": "rectangle", "x": 0, "y": 0, "w": 200, "h": 100, "text": "Alpha"}],
        "selectedShapeIds": ["a"],
        "shape_count": 1,
    })
    sel = get_selected_shapes()
    assert sel["count"] == 1 and sel["selected"][0]["text"] == "Alpha"
    assert '"selected":["a"]' in board_summary()


# ── Colors and placement ─────────────────────────────────────────────────────

def test_normalize_color_aliases_and_fallback():
    from tools.colors import normalize_color
    assert normalize_color("Light Purple", "black") == "light-violet"
    assert normalize_color("gray", "black") == "grey"
    assert normalize_color("cyan", "black") == "light-blue"
    assert normalize_color("chartreuse", "violet") == "violet"
    assert normalize_color("", "yellow") == "yellow"


def test_find_free_spot_avoids_shapes():
    from tools.placement import find_free_spot, overlaps
    shapes = [{"x": 0, "y": 0, "w": 300, "h": 300}]
    assert find_free_spot(1000, 1000, 100, 100, shapes) == (1000, 1000)
    x, y = find_free_spot(50, 50, 100, 100, shapes, pad=10)
    assert (x, y) != (50, 50) and not overlaps(x, y, 100, 100, shapes, 10)


def test_place_near_keeps_requested_geo(board):
    from tools.smart_write import place_near
    place_near("a", "Gamma", "ellipse", "below", "blue")
    (action,) = _drain(state.canvas_action_queue)
    assert action["type"] == "add_geo" and action["payload"]["geo"] == "ellipse"
    assert action["payload"]["y"] >= 100  # below the anchor


def _placed_rects():
    """Boxes of the shapes queued so far, sized as the placement search sees them."""
    payloads = [a["payload"] for a in _drain(state.canvas_action_queue)]
    by_id = {s["id"]: s for s in state._all_shapes()}
    return [by_id.get(p["id"], p) for p in payloads]


def _assert_no_overlaps(rects):
    from tools.placement import overlaps
    for i, r in enumerate(rects):
        assert not overlaps(r["x"], r["y"], r["w"], r["h"], rects[i + 1:], 0), rects


def _add_geo(x, y, w=200, h=120):
    from tools.basic_write import add_geo_to_canvas
    return add_geo_to_canvas("t", "rectangle", x, y, w, h, "blue", "semi")


def test_two_add_geo_calls_before_a_snapshot_do_not_overlap(board):
    _add_geo(1000, 1000)
    _add_geo(1000, 1000)
    first, second = _placed_rects()
    assert (first["x"], first["y"]) == (1000, 1000)
    _assert_no_overlaps([first, second])


@pytest.mark.parametrize("shape_type", ["note", "text", "rectangle"])
def test_add_geo_then_place_in_empty_space_do_not_overlap(board, shape_type):
    _add_geo(1000, 1000, 400, 300)
    smart_write.place_in_empty_space("x", shape_type, "blue", 1000, 1000)
    rects = _placed_rects()
    assert len(rects) == 2
    _assert_no_overlaps(rects)


def test_place_in_empty_space_then_add_geo_do_not_overlap(board):
    smart_write.place_in_empty_space("x", "note", "yellow", 1000, 1000)
    _add_geo(1000, 1000)
    rects = _placed_rects()
    assert len(rects) == 2
    _assert_no_overlaps(rects)


def test_place_near_finds_a_shape_add_geo_just_placed(board):
    shape_id = _add_geo(1000, 1000).split("id=")[1]
    smart_write.place_near(shape_id, "x", "note", "right", "yellow")
    geo, note = _placed_rects()
    assert note["x"] >= geo["x"] + geo["w"]
    _assert_no_overlaps([geo, note])


def test_text_is_searched_for_with_the_width_it_is_recorded_with(board):
    # 250px of room to the left of the shape: enough for a 220px box, not for 260px text.
    _add_geo(1250, 1000)
    smart_write.place_in_empty_space("x", "text", "black", 1000, 1000)
    _assert_no_overlaps(_placed_rects())


@pytest.mark.parametrize("place", [
    lambda text: smart_write.place_near("a", text, "text", "above", "black"),
    lambda text: smart_write.place_in_empty_space(text, "text", "black", 600, 400),
], ids=["place_near", "place_in_empty_space"])
def test_four_line_text_stays_clear_of_the_shape_below_it(board, monkeypatch, place):
    from tools.placement import overlaps
    shape = {"id": "shape:a", "type": "geo", "x": 600, "y": 500, "w": 200, "h": 120}
    monkeypatch.setitem(state.canvas_state, "shapes", [shape])
    place("1\n2\n3\n4")
    (action,) = _drain(state.canvas_action_queue)
    text = action["payload"]
    # Four lines of size "m" text are about 130px tall in the browser.
    assert not overlaps(text["x"], text["y"], 260, 130, [shape], 0), text


@pytest.mark.parametrize("asked, placed", [
    ((-2900, -1900), (-2900, -1900)),
    ((0, 0), (-2520, -1700)),  # 0 means "start from the visible area"
    ((-2900, 0), (-2900, -1700)),
    ((0, -1900), (-2520, -1900)),
])
def test_place_in_empty_space_respects_negative_positions(board, monkeypatch, asked, placed):
    monkeypatch.setitem(state.canvas_state, "viewport", {"x": -3000, "y": -2000, "w": 1600, "h": 1000, "zoom": 1})
    smart_write.place_in_empty_space("x", "note", "yellow", *asked)
    (action,) = _drain(state.canvas_action_queue)
    assert (action["payload"]["x"], action["payload"]["y"]) == placed


def test_board_clear_resets_local_placements(board):
    from tools.snapshot import apply_snapshot
    smart_write.place_in_empty_space("x", "note", "yellow", 10, 10)
    assert state._local_placed
    state.canvas_state["shape_count"] = 3
    apply_snapshot({"blurryShapes": [], "shape_count": 0})
    assert state._local_placed == []


def _snapshot(*shapes, viewport=None):
    """Apply a snapshot listing (id, x, y) boxes, as the browser sends it."""
    from tools.snapshot import apply_snapshot
    apply_snapshot({
        "blurryShapes": [{"shapeId": i, "type": "geo", "x": x, "y": y, "w": 220, "h": 120} for i, x, y in shapes],
        "shape_count": 2,
        "viewport": viewport or {"x": 0, "y": 0, "w": 1600, "h": 1000, "zoom": 1},
    })


def test_deleting_a_confirmed_shape_frees_its_spot(board):
    state._register_local(600, 500, 220, 120, "shape:new")
    _snapshot(("a", 0, 0), ("new", 600, 500))
    assert smart_write._is_occupied(600, 500)
    _snapshot(("a", 0, 0))
    assert not smart_write._is_occupied(600, 500)


def test_shape_not_yet_in_a_snapshot_keeps_its_spot(board):
    state._register_local(600, 500, 220, 120, "shape:new")
    _snapshot(("a", 0, 0))
    assert smart_write._is_occupied(600, 500)


def test_shape_scrolled_out_of_view_keeps_its_latest_spot_until_seen_deleted(board):
    state._register_local(600, 500, 220, 120, "shape:new")
    _snapshot(("new", 600, 500))
    _snapshot(("new", 900, 500))  # the user moved it
    # The view's left edge touches the shape's right edge, which is not "in view".
    _snapshot(("a", 0, 0), viewport={"x": 1120, "y": 0, "w": 1600, "h": 1000, "zoom": 1})
    assert smart_write._is_occupied(900, 500)
    assert not smart_write._is_occupied(600, 500, pw=100)
    _snapshot(("a", 0, 0))  # back in view, and gone
    assert not smart_write._is_occupied(900, 500)


# ── Sub-agent layout ─────────────────────────────────────────────────────────

def test_research_keeps_up_to_eight_long_bullets(board, monkeypatch):
    from sub_agents import research_agent

    async def fake_research(query):
        return {"title": "T", "format": "long", "bullets": [f"fact {i}" for i in range(10)],
                "source_url": "https://example.com", "source_label": "Ex"}

    monkeypatch.setattr(research_agent, "_research", fake_research)
    sent = []

    async def broadcast(msg):
        sent.append(msg)

    asyncio.run(research_agent.run_research({"query": "q"}, broadcast))
    card = next(m["payload"] for m in sent if m["type"] == "add_research_card")
    bookmark = next(m["payload"] for m in sent if m["type"] == "add_bookmark")
    assert len(card["bullets"]) == 8
    assert card["source"] == {"url": "https://example.com", "label": "Ex"}
    assert bookmark["y"] >= card["y"] + card["h"]


def test_super_think_lays_out_in_viewport_without_overlap(board):
    from sub_agents.super_think_agent import _place_super_think
    from tools.placement import overlaps

    sent = []

    async def broadcast(msg):
        sent.append(msg)

    sections = {"synthesis": ["s1", "s2"], "tensions": ["t1"], "open_questions": ["q1", "q2", "q3"]}
    asyncio.run(_place_super_think(broadcast, sections))
    created = [m["payload"] for m in sent if m["type"] in ("add_geo", "add_note", "add_text")]
    assert len(created) == 3 + 6 + 1
    assert all(p["id"].startswith("shape:") for p in created)
    vp = state.canvas_state["viewport"]
    xs = [p["x"] for p in created]
    assert vp["x"] <= min(xs) <= vp["x"] + vp["w"]
    assert not any(
        overlaps(p["x"], p["y"], p.get("w", 200), p.get("h", 200), state.canvas_state["shapes"], 0) for p in created
    )
    assert sent[-1]["type"] == "focus_artifact"
