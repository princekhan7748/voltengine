"""DXF export core (C5): VoltGrid -> DXF text/file (export-only)."""

import io
import json
from pathlib import Path

import pytest

ezdxf = pytest.importorskip("ezdxf")

from voltengine.cgm.models import Annotation, Bus, ExternalGrid, Line, VoltGrid
from voltengine.reporting.dxf_export import grid_to_dxf_text, write_dxf_file

EXAMPLE = Path(__file__).resolve().parents[2] / "examples" / "factory_substation.volt.json"

LAYER_NAMES = ("VE-BUS", "VE-LINE", "VE-EQUIPMENT", "VE-TEXT", "VE-ANNOTATION")


def _factory() -> VoltGrid:
    return VoltGrid.model_validate(json.loads(EXAMPLE.read_text(encoding="utf-8")))


def _tiny() -> VoltGrid:
    return VoltGrid(
        id="tiny",
        buses=[Bus(id="b1", name="Bus One", vn_kv=11.0), Bus(id="b2", name="Bus Two", vn_kv=0.4)],
        external_grids=[ExternalGrid(id="eg", bus="b1")],
        lines=[
            Line(
                id="l1",
                from_bus="b1",
                to_bus="b2",
                length_km=0.5,
                r_ohm_per_km=0.1,
                x_ohm_per_km=0.1,
                max_i_ka=0.5,
            )
        ],
        annotations=[Annotation(id="a1", text="Note A")],
    )


def _read_dxf(text: str):
    return ezdxf.read(io.StringIO(text))


def _text_values(msp) -> list[str]:
    return [e.dxf.get("text") for e in msp if e.dxftype() == "TEXT"]


def test_factory_grid_sections_layers_and_counts():
    grid = _factory()
    text, notes = grid_to_dxf_text(grid)
    assert "SECTION" in text
    assert isinstance(notes, list)
    doc = _read_dxf(text)
    layer_names = {layer.dxf.name for layer in doc.layers}
    for name in LAYER_NAMES:
        assert name in layer_names
    msp = doc.modelspace()
    lines = list(msp.query("LINE"))
    circles = list(msp.query("CIRCLE"))
    assert len(lines) >= len(grid.lines)
    assert len(circles) >= (
        len(grid.transformers)
        + len(grid.generators)
        + len(grid.static_generators)
        + len(grid.loads)
        + len(grid.storages)
    )
    texts = _text_values(msp)
    joined = " ".join(texts)
    for bus in grid.buses:
        assert bus.name in joined or bus.id in joined


def test_tiny_grid_text_entities():
    grid = _tiny()
    text, notes = grid_to_dxf_text(grid)
    assert isinstance(notes, list)
    doc = _read_dxf(text)
    msp = doc.modelspace()
    texts = _text_values(msp)
    joined = " ".join(texts)
    assert "Bus One" in joined
    assert "Bus Two" in joined
    assert "Note A" in joined
    assert "0.5 km" in joined


def test_bad_units_raises():
    with pytest.raises(ValueError):
        grid_to_dxf_text(_tiny(), units="inch")


def test_write_dxf_file(tmp_path):
    grid = _factory()
    path = tmp_path / "out.dxf"
    notes = write_dxf_file(grid, path)
    assert path.exists()
    assert isinstance(notes, list)
    data = path.read_text(encoding="utf-8")
    assert "0\nSECTION" in data[:200]
