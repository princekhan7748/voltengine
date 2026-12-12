"""DXF export (C5): VoltGrid -> DXF (R2010) schematic for CAD tooling.

Export-only scope: this module converts a VoltGrid to a DXF document as
text or file. It deliberately does NOT implement DXF import; import
round-trip is future work.

Optional dependency: ``ezdxf`` (lazy import; missing -> RuntimeError with
install hint). Coordinates are canvas units (pixels-ish); ``scale``
multiplies layout coordinates and symbol sizes, ``units`` must be ``"mm"``
(the only supported unit for the DXF header).
"""

from __future__ import annotations

import io
from typing import Any

_INSTALL_HINT = 'pip install "voltengine[dxf]"'

_LAYER_COLORS = {
    "VE-BUS": 7,
    "VE-LINE": 8,
    "VE-EQUIPMENT": 9,
    "VE-TEXT": 3,
    "VE-ANNOTATION": 5,
}


def _import_ezdxf():
    try:
        import ezdxf
    except ImportError as exc:  # pragma: no cover - exercised only w/o dep
        raise RuntimeError(
            f"ezdxf is required for DXF export: {_INSTALL_HINT} — note the "
            f"packaged desktop sidecar excludes the DXF stack by design "
            f"(installer size), so this export is available in the "
            f"Python/API install only (original error: {exc})"
        ) from exc
    return ezdxf


# --------------------------------------------------------------------------- positions


def _layout_pos(el: Any):
    """Element layout position (x, y) or None when the element has no layout."""
    layout = getattr(el, "layout", None)
    if layout is None:
        return None
    x = getattr(layout, "x", None)
    y = getattr(layout, "y", None)
    if x is None or y is None:
        return None
    return (float(x), float(y))


def _fallback_pos(index: int) -> tuple[float, float]:
    """Deterministic fallback placement, mirroring the SLD docx helper."""
    return ((index % 6) * 300.0, (index // 6) * 220.0)


# --------------------------------------------------------------------------- dxf helpers


def _add_text(msp, text: str, point: tuple[float, float], *, layer: str, height: float):
    ent = msp.add_text(text, dxfattribs={"layer": layer, "height": height})
    ent.dxf.insert = (point[0], point[1])
    return ent


def _add_rect(msp, center: tuple[float, float], half_w: float, half_h: float, layer: str):
    pts = [
        (center[0] - half_w, center[1] - half_h),
        (center[0] + half_w, center[1] - half_h),
        (center[0] + half_w, center[1] + half_h),
        (center[0] - half_w, center[1] + half_h),
    ]
    return msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": layer})


# --------------------------------------------------------------------------- export


def grid_to_dxf_text(grid: Any, *, scale: float = 1.0, units: str = "mm") -> tuple[str, list[str]]:
    """Build a DXF R2010 document for ``grid`` and return (text, notes).

    ``units`` supports ``"mm"`` only; anything else raises ValueError.
    """
    if units != "mm":
        raise ValueError(f"unsupported units {units!r}: only 'mm' is supported")
    ezdxf = _import_ezdxf()

    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = 4
    try:
        doc.units = 4
    except Exception:
        pass

    msp = doc.modelspace()
    for name, color in _LAYER_COLORS.items():
        layer = doc.layers.add(name)
        layer.dxf.color = color

    notes: list[str] = []

    # Bus positions (layout or deterministic fallback).
    bus_pos: dict[str, tuple[float, float]] = {}
    for index, bus in enumerate(grid.buses):
        pos = _layout_pos(bus)
        if pos is None:
            pos = _fallback_pos(index)
            notes.append(
                f"bus {bus.id}: missing layout, used fallback position "
                f"({pos[0]:g}, {pos[1]:g})"
            )
        bus_pos[bus.id] = pos

    def elem_pos(el: Any, index: int) -> tuple[float, float]:
        pos = _layout_pos(el)
        if pos is not None:
            return pos
        bus_id = getattr(el, "bus", None)
        if bus_id is not None and bus_id in bus_pos:
            base = bus_pos[bus_id]
            return (base[0] + 40.0 * (index % 4), base[1] + 40.0 * ((index // 4) % 4))
        pos = _fallback_pos(index)
        notes.append(
            f"element {el.id}: missing layout, used fallback position "
            f"({pos[0]:g}, {pos[1]:g})"
        )
        return pos

    # Buses: horizontal bar (LWPOLYLINE, VE-BUS) + label above (VE-TEXT).
    for bus in grid.buses:
        pos = bus_pos[bus.id]
        _add_rect(msp, pos, 60.0 * scale, 4.0 * scale, "VE-BUS")
        label = f"{bus.name or bus.id} ({bus.vn_kv:g} kV)"
        _add_text(msp, label, (pos[0], pos[1] - 25.0 * scale), layer="VE-TEXT", height=12.0 * scale)

    # Lines: endpoints at bus centres (VE-LINE) + length label at midpoint.
    for line in grid.lines:
        p1 = bus_pos.get(line.from_bus)
        p2 = bus_pos.get(line.to_bus)
        if p1 is None or p2 is None:
            continue
        msp.add_line(start=p1, end=p2, dxfattribs={"layer": "VE-LINE"})
        mx = (p1[0] + p2[0]) / 2.0
        my = (p1[1] + p2[1]) / 2.0
        _add_text(msp, f"{line.length_km:g} km", (mx, my - 12.0 * scale), layer="VE-TEXT", height=6.0 * scale)

    # Transformers: connection line (VE-EQUIPMENT) + circle at midpoint + TR label.
    for tr in grid.transformers:
        p1 = bus_pos.get(tr.hv_bus)
        p2 = bus_pos.get(tr.lv_bus)
        if p1 is None or p2 is None:
            continue
        msp.add_line(start=p1, end=p2, dxfattribs={"layer": "VE-EQUIPMENT"})
        mid = ((p1[0] + p2[0]) / 2.0, (p1[1] + p2[1]) / 2.0)
        msp.add_circle(center=mid, radius=28.0 * scale, dxfattribs={"layer": "VE-EQUIPMENT"})
        _add_text(
            msp,
            f"TR {tr.id} {tr.sn_mva:g} MVA",
            (mid[0], mid[1] - 28.0 * scale - 12.0 * scale),
            layer="VE-TEXT",
            height=6.0 * scale,
        )

    # Loads: small circle at element position + "L {p_mw} MW" label.
    for index, load in enumerate(grid.loads):
        pos = elem_pos(load, index)
        msp.add_circle(center=pos, radius=14.0 * scale, dxfattribs={"layer": "VE-EQUIPMENT"})
        _add_text(
            msp,
            f"L {load.p_mw:g} MW",
            (pos[0], pos[1] - 14.0 * scale - 12.0 * scale),
            layer="VE-TEXT",
            height=6.0 * scale,
        )

    # Generators / static generators / storage: circle + G/SG/BESS label.
    for index, el in enumerate(grid.generators):
        pos = elem_pos(el, index)
        msp.add_circle(center=pos, radius=20.0 * scale, dxfattribs={"layer": "VE-EQUIPMENT"})
        _add_text(
            msp,
            f"G {el.id} ({el.p_mw:g} MW)",
            (pos[0], pos[1] - 20.0 * scale - 12.0 * scale),
            layer="VE-TEXT",
            height=6.0 * scale,
        )
    for index, el in enumerate(grid.static_generators):
        pos = elem_pos(el, index)
        msp.add_circle(center=pos, radius=20.0 * scale, dxfattribs={"layer": "VE-EQUIPMENT"})
        _add_text(
            msp,
            f"SG {el.id} ({el.p_mw:g} MW)",
            (pos[0], pos[1] - 20.0 * scale - 12.0 * scale),
            layer="VE-TEXT",
            height=6.0 * scale,
        )
    for index, el in enumerate(grid.storages):
        pos = elem_pos(el, index)
        msp.add_circle(center=pos, radius=20.0 * scale, dxfattribs={"layer": "VE-EQUIPMENT"})
        _add_text(
            msp,
            f"BESS {el.id}",
            (pos[0], pos[1] - 20.0 * scale - 12.0 * scale),
            layer="VE-TEXT",
            height=6.0 * scale,
        )

    # Shunts / switches: text marker at element position.
    for index, sh in enumerate(grid.shunts):
        pos = elem_pos(sh, index)
        _add_text(msp, f"SH {sh.id}", (pos[0], pos[1] - 12.0 * scale), layer="VE-TEXT", height=6.0 * scale)
    for index, sw in enumerate(grid.switches):
        pos = elem_pos(sw, index)
        _add_text(msp, f"SW {sw.id}", (pos[0], pos[1] - 12.0 * scale), layer="VE-TEXT", height=6.0 * scale)

    # External grids: square (LWPOLYLINE) + EXT label.
    for index, eg in enumerate(grid.external_grids):
        pos = elem_pos(eg, index)
        side = 30.0 * scale
        _add_rect(msp, pos, side / 2.0, side / 2.0, "VE-EQUIPMENT")
        _add_text(msp, f"EXT {eg.id}", (pos[0], pos[1] - side - 12.0 * scale), layer="VE-TEXT", height=6.0 * scale)

    # Annotations: text at (x, y) on VE-ANNOTATION.
    for ann in grid.annotations:
        _add_text(msp, ann.text, (float(ann.x), float(ann.y)), layer="VE-ANNOTATION", height=6.0 * scale)

    buffer = io.StringIO()
    doc.write(buffer)
    return buffer.getvalue(), notes


def write_dxf_file(grid: Any, path: Any, *, scale: float = 1.0) -> list[str]:
    """Write the DXF text for ``grid`` to ``path`` (utf-8); return notes."""
    text, notes = grid_to_dxf_text(grid, scale=scale)
    from pathlib import Path

    Path(path).write_text(text, encoding="utf-8")
    return notes


__all__ = ["grid_to_dxf_text", "write_dxf_file"]
