"""F4: pack library import/export endpoints are wired in test_wiring_endpoints;
these tests cover the core round-trips."""

import csv
import json
import shutil
from pathlib import Path

import pytest

from voltengine.packs.library import LibraryError, export_library, import_library

SOURCE_PACK = Path(__file__).resolve().parents[2] / "standards" / "packs" / "pack-iec-global"


@pytest.fixture()
def pack_copy(tmp_path):
    target = tmp_path / "packs" / "pack-iec-global"
    shutil.copytree(SOURCE_PACK, target)
    return target


def test_export_import_round_trip(pack_copy, tmp_path):
    out = tmp_path / "my-cables.json"
    result = export_library(pack_copy, out, kind="cables")
    assert result["records"] >= 50
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert payload["format"] == "voltengine-library"
    assert payload["records"][0]["_library_kind"] == "cables"

    # Remove one cable from the copy, then import it back.
    cables_path = pack_copy / "catalog" / "cables.json"
    cables = json.loads(cables_path.read_text(encoding="utf-8-sig"))
    removed = cables.pop(0)
    cables_path.write_text(json.dumps(cables), encoding="utf-8")

    lib = tmp_path / "one.json"
    lib.write_text(json.dumps([removed]), encoding="utf-8")
    merged = import_library(pack_copy, lib, kind="cables")
    assert merged["added"] == 1 and merged["skipped"] == 0
    again = import_library(pack_copy, lib, kind="cables")
    assert again["added"] == 0 and again["skipped"] == 1
    replaced = import_library(pack_copy, lib, kind="cables", overwrite=True)
    assert replaced["updated"] == 1


def test_csv_export_import(pack_copy, tmp_path):
    out = tmp_path / "breakers.csv"
    result = export_library(pack_copy, out, kind="breakers")
    assert result["format"] == "csv"
    with out.open(newline="", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    assert rows and all(r["id"] for r in rows)
    # Re-import into a fresh copy (all skipped: ids already present).
    merged = import_library(pack_copy, out, kind="breakers")
    assert merged["added"] == 0 and merged["skipped"] == len(rows)


def test_import_rejects_invalid_and_unknown_kind(pack_copy, tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps([{"type": "cable"}]), encoding="utf-8")  # missing id/name
    with pytest.raises(LibraryError):
        import_library(pack_copy, bad, kind="cables")

    good = tmp_path / "good.json"
    good.write_text(json.dumps([{"type": "cable", "id": "x-1", "name": "X"}]), encoding="utf-8")
    with pytest.raises(LibraryError):
        import_library(pack_copy, good, kind="nope")
    with pytest.raises(LibraryError):
        export_library(pack_copy, tmp_path / "x.json", kind="nope")
