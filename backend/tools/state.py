import asyncio

# ── Shared state ──────────────────────────────────────────────────────────────
canvas_action_queue: asyncio.Queue = asyncio.Queue()

canvas_state: dict = {
    "shapes": [],
    "shape_count": 0,
    "viewport": {"x": 0, "y": 0, "w": 1200, "h": 800, "zoom": 1.0},
    "selected_shape_ids": [],
}


def full_id(shape_id) -> str:
    """tldraw id with the "shape:" prefix (the model sees ids without it)."""
    sid = str(shape_id).strip()
    return sid if sid.startswith("shape:") else f"shape:{sid}"


# ── Local placement registry ──────────────────────────────────────────────────
# Tracks shapes placed in the current session so overlap detection works
# even before the next canvas_snapshot arrives (snapshots come every 3 s).
# Tools that place boxes, notes or text record them here. Cleared when the
# board is cleared (see update_canvas_state).
_local_placed: list[dict] = []


def _clear_local_registry():
    _local_placed.clear()


def _register_local(x: int, y: int, w: int, h: int, shape_id: str):
    _local_placed.append({"id": shape_id, "x": x, "y": y, "w": w, "h": h})


def _all_shapes() -> list[dict]:
    """Combined view: canvas_state shapes + locally placed shapes not yet in state."""
    known_ids = {s.get("id") for s in canvas_state["shapes"] if isinstance(s, dict)}
    local_unseen = [s for s in _local_placed if s["id"] not in known_ids]
    return list(canvas_state["shapes"]) + local_unseen


def update_canvas_state(
    shapes: list,
    shape_count: int,
    viewport: dict | None = None,
    selected_shape_ids: list | None = None,
) -> None:
    """Called by main.py when a canvas_snapshot arrives."""
    was_empty = canvas_state["shape_count"] == 0
    canvas_state["shapes"] = shapes
    canvas_state["shape_count"] = shape_count
    if viewport:
        canvas_state["viewport"] = viewport
    if selected_shape_ids is not None:
        canvas_state["selected_shape_ids"] = [full_id(i) for i in selected_shape_ids if i]

    # Board cleared: forget shapes placed locally but never confirmed by a snapshot.
    if shape_count == 0 and not was_empty:
        _clear_local_registry()
