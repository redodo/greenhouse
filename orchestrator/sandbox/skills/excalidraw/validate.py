#!/usr/bin/env python3
"""Validate, summarise or diff a .excalidraw scene.

Excalidraw's importer has no `default:` case for element types and no error
channel: an element it doesn't recognise is dropped from the scene silently, and
a one-sided binding just renders wrong. Validating checks the things that are
invisible until a human opens the file.

--summary and --diff exist for the other direction — reading a scene a human
saved. Their editor writes every field of every element (~865 bytes and ~40
lines per element), so a 50-element drawing is already past the 2000 lines Read
gives you by default. These print the shape of the scene instead of its JSON.

Exit 0 when there are no errors (warnings are advisory), 1 otherwise.
"""

import argparse
import json
import math
import sys
from collections.abc import Iterable, Sequence
from typing import Any, NoReturn, TypeAlias, TypedDict

# An element is deliberately NOT a TypedDict: this script inspects JSON that may
# be malformed, and several of its checks are about keys the format does *not*
# have (SKELETON_KEYS) or that exist only on some element types. Declaring a
# fixed key set would make looking those up a type error rather than the
# question the script is here to ask.
Element: TypeAlias = dict[str, Any]
Scene: TypeAlias = dict[str, Any]


class Row(TypedDict):
    """One element boiled down to what a human reading a diff cares about."""

    id: str | None
    type: str | None
    box: tuple[int, int, int, int]
    text: str | None
    links: list[str]
    container: str | None


TYPES: set[str] = {
    "rectangle",
    "ellipse",
    "diamond",
    "arrow",
    "line",
    "text",
    "freedraw",
    "image",
    "frame",
    "magicframe",
    "iframe",
    "embeddable",
    "selection",
}
# Near-misses worth naming explicitly, since guessing one of these is the
# whole reason this script exists.
ALIASES: dict[str, str] = {
    "rect": "rectangle",
    "box": "rectangle",
    "square": "rectangle",
    "circle": "ellipse",
    "oval": "ellipse",
    "round": "ellipse",
    "rhombus": "diamond",
    "decision": "diamond",
    "label": "text (with containerId)",
    "group": "the groupIds field",
    "edge": "arrow",
    "connector": "arrow",
    "link": "arrow",
}
# Keys that only `convertToExcalidrawElements()` understands. Written into a
# file they are not an error the loader reports: `label` is ignored outright and
# the shape opens blank, and an arrow with `start`/`end` but no `points` makes
# restore() throw, so the scene doesn't open at all.
SKELETON_KEYS: dict[str, str] = {
    "label": "use a `text` element with containerId + the container's boundElements.",
    "start": "give the arrow real `points`, plus startBinding/endBinding.",
    "end": "give the arrow real `points`, plus startBinding/endBinding.",
}
CONTAINERS: set[str] = {"rectangle", "ellipse", "diamond", "arrow"}
ENUMS: dict[str, set[str]] = {
    "fillStyle": {"hachure", "cross-hatch", "solid", "zigzag"},
    "strokeStyle": {"solid", "dashed", "dotted"},
    "textAlign": {"left", "center", "right"},
    "verticalAlign": {"top", "middle", "bottom"},
}
ARROWHEADS: set[str | None] = {
    None,
    "arrow",
    "bar",
    "dot",
    "circle",
    "circle_outline",
    "triangle",
    "triangle_outline",
    "diamond",
    "diamond_outline",
    "crowfoot_one",
    "crowfoot_many",
    "crowfoot_one_or_many",
}
FONT_FAMILIES: set[int] = {1, 2, 3, 5, 6, 7, 8, 9}

# What the loader fills in for an absent field. Diffing a scene you wrote
# against the fully-populated one Excalidraw wrote back is otherwise all noise:
# every omitted field reads as a change. Same values as the table in SKILL.md.
DEFAULTS: dict[str, Any] = {
    "x": 0,
    "y": 0,
    "width": 0,
    "height": 0,
    "angle": 0,
    "strokeColor": "#1e1e1e",
    "backgroundColor": "transparent",
    "fillStyle": "solid",
    "strokeWidth": 2,
    "strokeStyle": "solid",
    "roughness": 1,
    "roundness": None,
    "opacity": 100,
    "seed": 1,
    "groupIds": [],
    "frameId": None,
    "boundElements": [],
    "isDeleted": False,
    "locked": False,
    "link": None,
}
TEXT_DEFAULTS: dict[str, Any] = {
    "fontSize": 20,
    "fontFamily": 5,
    "textAlign": "left",
    "verticalAlign": "top",
    "containerId": None,
    "autoResize": True,
}
LINEAR_DEFAULTS: dict[str, Any] = {
    "points": [],
    "startBinding": None,
    "endBinding": None,
    "startArrowhead": None,
    "lastCommittedPoint": None,
}
# Bookkeeping Excalidraw bumps on any edit; it says "this changed" without
# saying what, which the real fields already do. `index` is z-order, which
# churns whenever anything is added — reordering is not reported. `lineHeight`
# is derived from the font at load time and lands on a per-size value you never
# wrote (1.2307…, 1.2666…), so comparing it reports every text element as
# changed on the first round trip and buries the real edits.
IGNORED: set[str] = {"version", "versionNonce", "updated", "index", "lineHeight"}

errors: list[str] = []
warnings: list[str] = []


def add_error(message: str) -> None:
    errors.append(message)


def add_warning(message: str) -> None:
    warnings.append(message)


def fail(message: str) -> NoReturn:
    sys.exit(message)


def label(element: Element, position: int) -> str:
    """How an element is named in a report: its index, type and id."""
    return (
        f"elements[{position}] "
        f"({element.get('type', '?')} id={element.get('id', '?')})"
    )


def usable_width(container: Element) -> float:
    """Text width a container of this shape can hold (BOUND_TEXT_PADDING=5)."""
    width: float = container.get("width") or 0
    if container.get("type") == "diamond":
        return width / 2 - 20
    if container.get("type") == "ellipse":
        return width / math.sqrt(2) - 20
    return width - 10


def load(path: str) -> tuple[Scene, list[Element]]:
    """Parse a scene file, or exit with a message."""
    try:
        with open(path, encoding="utf-8") as handle:
            scene: Scene = json.load(handle)
    except OSError as exception:
        fail(f"error: cannot read {path}: {exception}")
    except json.JSONDecodeError as exception:
        fail(f"error: {path} is not valid JSON: {exception}")
    elements = scene.get("elements")
    if not isinstance(elements, list):
        fail('error: "elements" must be an array')
    return scene, [item for item in elements if isinstance(item, dict)]


def describe(elements: Sequence[Element]) -> list[Row]:
    """One short row per element: what it is, where, and what it says."""
    by_id: dict[str, Element] = {
        element["id"]: element for element in elements if element.get("id")
    }
    rows: list[Row] = []
    for element in elements:
        if element.get("isDeleted"):
            continue
        text: str | None = element.get("text")
        if text is None:
            # A shape's words live in its bound text element, not on the shape.
            for entry in element.get("boundElements") or []:
                if isinstance(entry, dict) and entry.get("type") == "text":
                    bound_id = entry.get("id")
                    if isinstance(bound_id, str):
                        text = by_id.get(bound_id, {}).get("text")
                    break
        links: list[str] = []
        for key in ("startBinding", "endBinding"):
            binding = element.get(key)
            if isinstance(binding, dict):
                target = binding.get("elementId")
                if isinstance(target, str):
                    links.append(target)
        rows.append(
            Row(
                id=element.get("id"),
                type=element.get("type"),
                box=(
                    round(element.get("x") or 0),
                    round(element.get("y") or 0),
                    round(element.get("width") or 0),
                    round(element.get("height") or 0),
                ),
                text=text,
                links=links,
                container=element.get("containerId"),
            )
        )
    return rows


def format_row(row: Row) -> str:
    left, top, width, height = row["box"]
    out = (
        f'{row["type"] or "?":<10} {row["id"] or "-":<24} '
        f"@{left},{top} {width}x{height}"
    )
    if row["text"]:
        out += f'  "{row["text"][:60]}"'
    if row["links"]:
        out += f'  →{"/".join(row["links"])}'
    if row["container"]:
        out += f'  in:{row["container"]}'
    return out


def normalize(element: Element) -> Element:
    """Fill in the loader's defaults so sparse and full scenes compare equal."""
    filled: Element = dict(DEFAULTS)
    if element.get("type") == "text":
        filled.update(TEXT_DEFAULTS)
        filled["originalText"] = element.get("text")
    if element.get("type") in ("arrow", "line"):
        filled.update(LINEAR_DEFAULTS)
        filled["endArrowhead"] = "arrow" if element.get("type") == "arrow" else None
    filled.update({key: value for key, value in element.items() if key not in IGNORED})
    return filled


def brief(value: object, width: int = 44) -> str:
    """A value short enough for one line of diff output."""
    if isinstance(value, list) and len(value) > 3:
        return f"[{len(value)} items]"
    shown = repr(value)
    return shown if len(shown) <= width else shown[: width - 1] + "…"


def summary(path: str) -> int:
    rows = describe(load(path)[1])
    print(f"{path}: {len(rows)} elements")
    for row in rows:
        print("  " + format_row(row))
    return 0


def diff(old_path: str, new_path: str) -> int:
    """What changed between the scene you sent and the one you got back.

    Compares EVERY field, not just the summarised ones — so this doubles as the
    check that an edit you made didn't quietly drop the human's styling. Derived
    bookkeeping (IGNORED) is filtered out, so everything reported is a real
    change.
    """
    old_elements = load(old_path)[1]
    new_elements = load(new_path)[1]
    old_by_id: dict[str, Element] = {
        element["id"]: normalize(element)
        for element in old_elements
        if element.get("id")
    }
    new_by_id: dict[str, Element] = {
        element["id"]: normalize(element)
        for element in new_elements
        if element.get("id")
    }
    old_rows: dict[str | None, Row] = {row["id"]: row for row in describe(old_elements)}
    new_rows: dict[str | None, Row] = {row["id"]: row for row in describe(new_elements)}
    blank = Row(
        id=None, type="?", box=(0, 0, 0, 0), text=None, links=[], container=None
    )

    changed = False
    for element_id in new_by_id:
        if element_id not in old_by_id:
            changed = True
            print("+ added   " + format_row(new_rows.get(element_id, blank)))
    for element_id in old_by_id:
        if element_id not in new_by_id:
            changed = True
            print("- removed " + format_row(old_rows.get(element_id, blank)))
    for element_id, element in new_by_id.items():
        before = old_by_id.get(element_id)
        if before is None:
            continue
        deltas = [
            f"{key} {brief(before.get(key))} → {brief(element.get(key))}"
            for key in sorted(set(before) | set(element))
            if before.get(key) != element.get(key)
        ]
        if not deltas:
            continue
        changed = True
        print(f'~ changed {element.get("type")} {element_id}')
        for delta in deltas:
            print(f"    {delta}")
    if not changed:
        print("no changes")
    return 0


def check_element(element: Element, position: int) -> None:
    """Everything checkable about one element on its own."""
    for key, remedy in SKELETON_KEYS.items():
        if key in element:
            add_error(
                f"{label(element, position)} has a .{key} key — that belongs to "
                f"the library's convertToExcalidrawElements() skeleton, not to "
                f"the file format. {remedy}"
            )

    for key in ("x", "y", "width", "height"):
        value = element.get(key)
        if value is not None and not isinstance(value, (int, float)):
            add_error(
                f"{label(element, position)} .{key} must be a number, got {value!r}"
            )
    for key, allowed in ENUMS.items():
        if key in element and element[key] not in allowed:
            add_error(
                f"{label(element, position)} .{key}={element[key]!r} is not one "
                f"of {sorted(allowed)}"
            )
    roundness = element.get("roundness")
    if roundness is not None and (
        not isinstance(roundness, dict) or roundness.get("type") not in (1, 2, 3)
    ):
        add_error(
            f'{label(element, position)} .roundness must be null or {{"type": 1|2|3}}'
        )
    opacity = element.get("opacity")
    if opacity is not None and not (
        isinstance(opacity, (int, float)) and 0 <= opacity <= 100
    ):
        add_error(f"{label(element, position)} .opacity must be 0–100")

    if element.get("type") == "text":
        check_text(element, position)
    if element.get("type") in ("arrow", "line"):
        check_linear(element, position)


def check_text(element: Element, position: int) -> None:
    """A text element: does it say anything, and will it be big enough to see?"""
    if not isinstance(element.get("text"), str) or not element["text"]:
        add_error(f"{label(element, position)} has no .text — empty text is dropped")
    # width/height do not default to fitting the string; they default to 0, and
    # a 0-sized text loads fine and then draws nothing.
    for key in ("width", "height"):
        if not element.get(key):
            add_error(
                f"{label(element, position)} has no .{key} — text is not "
                f"auto-sized, so it will load without complaint and render nothing"
            )
    if element.get("fontSize") is None:
        add_warning(
            f"{label(element, position)} has no .fontSize — defaults to 20; "
            f"set it explicitly"
        )
    if element.get("originalText") not in (None, element.get("text")):
        add_warning(f"{label(element, position)} .originalText differs from .text")
    family = element.get("fontFamily")
    if family is not None and family not in FONT_FAMILIES:
        add_error(
            f"{label(element, position)} .fontFamily must be a number in "
            f"{sorted(FONT_FAMILIES)} (5=Excalifont), got {family!r}"
        )


def check_linear(element: Element, position: int) -> None:
    """An arrow or line: are its points and bounding box consistent?"""
    points = element.get("points")
    if not isinstance(points, list) or len(points) < 2:
        add_error(
            f"{label(element, position)} needs a .points array of at least 2 points"
        )
    elif any(not (isinstance(point, list) and len(point) == 2) for point in points):
        add_error(f"{label(element, position)} .points entries must be [x, y] pairs")
    else:
        if points[0] != [0, 0]:
            add_error(f"{label(element, position)} .points must start at [0, 0]")
        horizontal = [point[0] for point in points]
        vertical = [point[1] for point in points]
        for name, given, expected in (
            ("width", element.get("width"), max(horizontal) - min(horizontal)),
            ("height", element.get("height"), max(vertical) - min(vertical)),
        ):
            if given is not None and abs(given - expected) > 0.5:
                add_error(
                    f"{label(element, position)} .{name}={given} disagrees with "
                    f"its points' bounding box ({expected}) — it will render in "
                    f"the wrong place"
                )
    for key in ("startArrowhead", "endArrowhead"):
        if key in element and element[key] not in ARROWHEADS:
            add_error(
                f"{label(element, position)} .{key}={element[key]!r} is not a "
                f"known arrowhead"
            )


def check_bound_label(
    element: Element, position: int, container: Element, container_id: str
) -> None:
    """A text bound into a shape: does it fit, and is it where it looks?"""
    width: float = element.get("width") or 0
    if width and usable_width(container) < width - 0.5:
        add_warning(
            f"{label(element, position)} is wider ({width}) than its container "
            f"can hold ({usable_width(container):.0f}) — the text wraps"
        )
    if container.get("type") == "arrow":
        return  # an arrow's box is degenerate; midpoint rules differ

    # Bound text is laid out for you while you type or drag in the editor, but
    # NOT when a scene is loaded from a file: it renders at exactly the
    # coordinates written here. So a label is only centred if you centred it.
    height: float = element.get("height") or 0
    center_x = (element.get("x") or 0) + width / 2
    center_y = (element.get("y") or 0) + height / 2
    box_x: float = container.get("x") or 0
    box_y: float = container.get("y") or 0
    box_width: float = container.get("width") or 0
    box_height: float = container.get("height") or 0
    if not (
        box_x <= center_x <= box_x + box_width
        and box_y <= center_y <= box_y + box_height
    ):
        add_error(
            f"{label(element, position)} sits at ({center_x:.0f}, {center_y:.0f}), "
            f"outside its container {container_id!r} ({box_x:.0f}, {box_y:.0f}, "
            f"{box_width:.0f}x{box_height:.0f}) — a scene loaded from a file does "
            f"not reposition bound text, so the label renders stranded there"
        )
        return

    off_centre: list[str] = []
    if element.get("textAlign", "left") == "center":
        offset = center_x - (box_x + box_width / 2)
        if abs(offset) > 2:
            off_centre.append(f"{offset:+.0f}px horizontally")
    if element.get("verticalAlign", "top") == "middle":
        offset = center_y - (box_y + box_height / 2)
        if abs(offset) > 2:
            off_centre.append(f"{offset:+.0f}px vertically")
    if off_centre:
        add_error(
            f"{label(element, position)} is off centre in {container_id!r} by "
            + " and ".join(off_centre)
            + f" — set x={box_x + (box_width - width) / 2:.0f}, "
            f"y={box_y + (box_height - height) / 2:.0f}"
        )


def check_container(
    element: Element,
    position: int,
    container_id: str,
    by_id: dict[str, tuple[int, Element]],
) -> None:
    """The shape a text says it lives in, and whether that shape agrees."""
    element_id = element.get("id")
    if container_id not in by_id:
        add_error(
            f"{label(element, position)} .containerId points at unknown id "
            f"{container_id!r}"
        )
        return
    container = by_id[container_id][1]
    if container.get("type") not in CONTAINERS:
        add_error(
            f"{label(element, position)} is bound into a "
            f"{container.get('type')!r}, which can't hold text"
        )
    bound: Iterable[Any] = container.get("boundElements") or []
    if not any(
        entry.get("id") == element_id for entry in bound if isinstance(entry, dict)
    ):
        add_error(
            f"{label(element, position)} has containerId={container_id!r} but "
            f'that element\'s .boundElements is missing {{"type":"text",'
            f'"id":"{element_id}"}} — the label will not render inside it'
        )
        return
    check_bound_label(element, position, container, container_id)


def check_references(
    element: Element, position: int, by_id: dict[str, tuple[int, Element]]
) -> None:
    """Both halves of every binding, once every id is known."""
    element_id = element.get("id")

    container_id = element.get("containerId")
    if container_id:
        check_container(element, position, container_id, by_id)

    bound_elements = element.get("boundElements")
    if bound_elements is not None and not isinstance(bound_elements, list):
        add_error(f"{label(element, position)} .boundElements must be an array")
        bound_elements = None
    for entry in bound_elements or []:
        if not isinstance(entry, dict) or entry.get("type") not in ("text", "arrow"):
            add_error(
                f"{label(element, position)} .boundElements entries must be "
                f'{{"type":"text"|"arrow","id":…}}'
            )
            continue
        bound_id = entry.get("id")
        if bound_id not in by_id:
            add_error(
                f"{label(element, position)} .boundElements references unknown "
                f"id {bound_id!r}"
            )
            continue
        other = by_id[bound_id][1]
        if entry["type"] == "text" and other.get("containerId") != element_id:
            add_error(
                f"{label(element, position)} binds text {bound_id!r}, but that "
                f"text's .containerId is {other.get('containerId')!r}, not "
                f"{element_id!r}"
            )
        if entry["type"] == "arrow":
            ends = (other.get("startBinding") or {}), (other.get("endBinding") or {})
            if not any(end.get("elementId") == element_id for end in ends):
                add_error(
                    f"{label(element, position)} binds arrow {bound_id!r}, but "
                    f"neither of that arrow's start/endBinding points back at "
                    f"{element_id!r}"
                )

    for key in ("startBinding", "endBinding"):
        binding = element.get(key)
        if binding is None:
            continue
        if not isinstance(binding, dict) or "elementId" not in binding:
            add_error(
                f"{label(element, position)} .{key} must be null or "
                f"{{elementId, focus, gap}}"
            )
            continue
        target = binding["elementId"]
        if target not in by_id:
            add_error(
                f"{label(element, position)} .{key} points at unknown id {target!r}"
            )
            continue
        bound = by_id[target][1].get("boundElements") or []
        if not any(
            entry.get("id") == element_id for entry in bound if isinstance(entry, dict)
        ):
            add_error(
                f"{label(element, position)} .{key} binds to {target!r}, but that "
                f'element\'s .boundElements is missing {{"type":"arrow",'
                f'"id":"{element_id}"}} — moving it will not drag the arrow'
            )


def validate(path: str) -> int:
    scene, _ = load(path)

    if scene.get("type") != "excalidraw":
        add_error('top-level "type" must be the literal "excalidraw"')
    if scene.get("version") != 2:
        add_error('top-level "version" must be 2')
    elements: list[Any] = scene["elements"]
    if not elements:
        add_warning("scene has no elements")

    by_id: dict[str, tuple[int, Element]] = {}
    for position, element in enumerate(elements):
        if not isinstance(element, dict):
            add_error(f"elements[{position}] is not an object")
            continue
        element_id = element.get("id")
        if not isinstance(element_id, str) or not element_id:
            add_error(
                f"{label(element, position)} has no id — bindings and groups need one"
            )
        elif element_id in by_id:
            add_error(
                f"{label(element, position)} duplicates the id of "
                f"elements[{by_id[element_id][0]}]"
            )
        else:
            by_id[element_id] = (position, element)

        element_type = element.get("type")
        if element_type not in TYPES:
            hint = (
                f' — did you mean "{ALIASES[element_type]}"?'
                if element_type in ALIASES
                else ""
            )
            add_error(
                f'{label(element, position)} has unknown type "{element_type}"'
                f"{hint}; Excalidraw drops unknown types silently"
            )
            continue
        check_element(element, position)

    for position, element in enumerate(elements):
        if isinstance(element, dict) and element.get("type") in TYPES:
            check_references(element, position, by_id)

    for line in errors:
        print(f"error: {line}")
    for line in warnings:
        print(f"warn:  {line}")
    if not errors:
        print(
            f"OK — {len(elements)} elements, no structural errors"
            + (f" ({len(warnings)} warning(s))" if warnings else "")
        )
    return 1 if errors else 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="validate.py",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "scene",
        nargs="?",
        metavar="SCENE",
        help="check one scene for the structural mistakes Excalidraw won't report",
    )
    mode.add_argument(
        "--summary",
        metavar="SCENE",
        help="print one line per element instead of the JSON",
    )
    mode.add_argument(
        "--diff",
        nargs=2,
        metavar=("MINE", "THEIRS"),
        help="print what differs between two scenes, field by field",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    arguments = parser.parse_args(argv)
    # The three modes are one mutually exclusive group, so argparse has already
    # rejected any combination of them: at most one of these is ever set.
    if arguments.diff:
        return diff(arguments.diff[0], arguments.diff[1])
    if arguments.summary:
        return summary(arguments.summary)
    if arguments.scene:
        return validate(arguments.scene)
    parser.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
