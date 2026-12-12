"""Custom/private pack library import/export (F4).

A "library" is a portable JSON or CSV file of catalog records that a team
can merge into a pack's own catalog file (e.g. ``catalog/cables.json``).
Exports wrap records with provenance; imports validate every record
through :class:`voltengine.packs.models.CatalogRecord` and merge by id
atomically (temp file + replace), never silently overwriting unless
``overwrite`` is set.

Writes are local-filesystem operations on an explicit pack directory —
same trust boundary as the rate-card editor (local sidecar).
"""

from __future__ import annotations

import csv
import json
import os
from pathlib import Path

from voltengine.packs.models import CatalogRecord


class LibraryError(ValueError):
    """Raised for malformed library files or unknown catalog kinds."""


def _manifest(pack_dir: Path) -> dict:
    manifest_path = pack_dir / "pack.volt.json"
    if not manifest_path.is_file():
        raise LibraryError(f"not a pack directory (missing pack.volt.json): {pack_dir}")
    return json.loads(manifest_path.read_text(encoding="utf-8-sig"))


def _catalog_files(pack_dir: Path) -> dict[str, Path]:
    """Map catalog kind (file stem) -> path, from the pack manifest."""
    manifest = _manifest(pack_dir)
    out: dict[str, Path] = {}
    for rel in manifest.get("entry_points", {}).get("catalog", []):
        out[Path(rel).stem] = pack_dir / rel
    return out


def _read_records(path: Path) -> list[dict]:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if isinstance(data, list):
        return data
    if isinstance(data, dict) and isinstance(data.get("items"), list):
        return data["items"]
    raise LibraryError(f"{path}: expected a JSON list of records (or {{'items': [...]}})")


def _atomic_write_json(path: Path, records: list[dict]) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(records, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _flatten(value):
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return value


def export_library(pack_dir: str | Path, out_path: str | Path, *, kind: str | None = None) -> dict:
    """Export records from a pack's catalog file(s) to JSON or CSV.

    ``kind`` is a catalog file stem (e.g. ``"cables"``); ``None`` spreads
    across every catalog file the pack declares. Format follows the
    output suffix (``.csv`` → CSV, otherwise JSON wrapper with records).
    """
    pack_dir = Path(pack_dir)
    manifest = _manifest(pack_dir)
    files = _catalog_files(pack_dir)
    if kind is not None and kind not in files:
        raise LibraryError(f"unknown catalog kind {kind!r}; pack declares: {sorted(files)}")
    selected = {kind: files[kind]} if kind else files

    records: list[dict] = []
    for stem, path in sorted(selected.items()):
        if not path.is_file():
            continue
        for record in _read_records(path):
            records.append({**record, "_library_kind": stem})
    records.sort(key=lambda r: (r.get("_library_kind", ""), str(r.get("id", ""))))

    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if out_path.suffix.lower() == ".csv":
        fields: list[str] = []
        for record in records:
            for key in record:
                if key not in fields:
                    fields.append(key)
        with out_path.open("w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=fields)
            writer.writeheader()
            for record in records:
                writer.writerow({k: _flatten(v) for k, v in record.items()})
        fmt = "csv"
    else:
        payload = {
            "format": "voltengine-library",
            "version": 1,
            "pack_id": manifest.get("id"),
            "kind": kind,
            "records": records,
        }
        tmp = out_path.with_suffix(out_path.suffix + ".tmp")
        tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp, out_path)
        fmt = "json"
    return {"pack_dir": str(pack_dir), "out_path": str(out_path), "format": fmt,
            "kind": kind, "records": len(records)}


def _coerce_csv_value(value: str):
    if value == "":
        return value
    try:
        return int(value)
    except ValueError:
        pass
    try:
        return float(value)
    except ValueError:
        return value


def _read_library_file(in_path: Path) -> list[dict]:
    if in_path.suffix.lower() == ".csv":
        with in_path.open(newline="", encoding="utf-8-sig") as fh:
            rows = list(csv.DictReader(fh))
        records = []
        for row in rows:
            record = {}
            for key, value in row.items():
                if key is None or value is None:
                    continue
                record[key] = _coerce_csv_value(value) if not (isinstance(value, str) and value.startswith(("{", "["))) else json.loads(value)
            records.append(record)
        return records
    data = json.loads(in_path.read_text(encoding="utf-8-sig"))
    if isinstance(data, dict) and isinstance(data.get("records"), list):
        return data["records"]
    if isinstance(data, list):
        return data
    raise LibraryError(f"{in_path}: expected a library JSON envelope {{records: [...]}} or a bare list")


def import_library(
    pack_dir: str | Path,
    in_path: str | Path,
    *,
    kind: str,
    overwrite: bool = False,
) -> dict:
    """Merge library records into ``catalog/<kind>.json`` of a pack.

    Every record is validated via CatalogRecord (type/id/name required);
    invalid records abort the import with no writes. Records whose id
    already exists are skipped unless ``overwrite`` (then replaced).
    """
    pack_dir = Path(pack_dir)
    files = _catalog_files(pack_dir)
    if kind not in files:
        raise LibraryError(f"unknown catalog kind {kind!r}; pack declares: {sorted(files)}")
    target = files[kind]
    if not target.is_file():
        raise LibraryError(f"catalog file missing: {target}")

    raw_records = _read_library_file(Path(in_path))
    cleaned: list[dict] = []
    seen: set[str] = set()
    for index, record in enumerate(raw_records):
        record = {k: v for k, v in dict(record).items() if not k.startswith("_")}
        try:
            CatalogRecord.model_validate(record)
        except Exception as exc:
            raise LibraryError(f"record {index} ({record.get('id', '?')}): invalid catalog record: {exc}") from exc
        if record["id"] in seen:
            raise LibraryError(f"record {index}: duplicate id in library file: {record['id']}")
        seen.add(record["id"])
        cleaned.append(record)

    existing = _read_records(target)
    by_id = {r.get("id"): i for i, r in enumerate(existing)}
    added = updated = skipped = 0
    for record in cleaned:
        rid = record["id"]
        if rid in by_id:
            if overwrite:
                existing[by_id[rid]] = record
                updated += 1
            else:
                skipped += 1
        else:
            by_id[rid] = len(existing)
            existing.append(record)
            added += 1
    _atomic_write_json(target, existing)
    return {"pack_dir": str(pack_dir), "kind": kind, "target": str(target),
            "added": added, "updated": updated, "skipped": skipped, "total": len(existing)}
