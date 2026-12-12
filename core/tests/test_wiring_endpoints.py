"""Endpoint wiring for D2/D4-adjacent batches: OpenDSS, IEEE 519, RAW
export, DOCX report, rate-card update."""

import json
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from voltengine.api.app import app

EXAMPLE = Path(__file__).resolve().parents[2] / "examples" / "factory_substation.volt.json"
SOURCE_PACK = Path(__file__).resolve().parents[2] / "standards" / "packs" / "pack-iec-global"


def _factory() -> dict:
    return json.loads(EXAMPLE.read_text(encoding="utf-8"))


@pytest.fixture()
def client():
    return TestClient(app)


def test_export_raw_endpoint(client):
    response = client.post("/export/raw", json={"grid": _factory()})
    assert response.status_code == 200
    assert response.headers["content-disposition"] == 'attachment; filename="voltengine.raw"'
    assert "BEGIN BUS DATA" in response.text
    assert response.text.rstrip().endswith("Q")


def test_report_docx_endpoint(client):
    response = client.post("/report/docx", json={"grid": _factory()})
    assert response.status_code == 200
    assert response.content[:2] == b"PK"
    assert "docx" in response.headers["content-disposition"]


def test_ieee519_endpoint(client):
    response = client.post(
        "/studies/ieee519",
        json={
            "isc_ka": 5.0,
            "il_ka": 0.5,
            "harmonic_currents_pct": {"5": 30.0, "7": 1.0},
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["overall_pass"] is False  # 30% at h5 blows any 519 row
    assert body["per_order"]["5"]["pass"] is False


def test_ieee519_endpoint_bad_payload(client):
    response = client.post("/studies/ieee519", json={"isc_ka": 5.0})
    assert response.status_code == 400


def test_opendss_endpoint(client):
    response = client.post("/studies/opendss", json={"grid": _factory()})
    assert response.status_code == 200
    body = response.json()
    assert body["converged"] is True
    assert "bus-11kv" in body["bus_voltages"]


def test_rates_update_endpoint(tmp_path, client):
    pack_dir = tmp_path / "packs" / "pack-iec-global"
    shutil.copytree(SOURCE_PACK, pack_dir)
    response = client.post(
        "/packs/rates/update",
        json={
            "pack_dir": str(pack_dir),
            "currency": "USD",
            "item_id": "cb-mccb-100",
            "material_cost": 42.0,
        },
    )
    assert response.status_code == 200
    assert response.json()["entry"]["material_cost"] == 42.0

    bad = client.post(
        "/packs/rates/update",
        json={"pack_dir": str(pack_dir), "currency": "USD", "item_id": "nope",
              "material_cost": 1.0},
    )
    assert bad.status_code == 400


def test_pypsa_der_endpoint(client):
    response = client.post(
        "/studies/pypsa-der", json={"grid": _factory(), "hours": 24}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["optimal"] is True
    assert body["hours"] == 24


def test_hosting_capacity_endpoint(client):
    response = client.post(
        "/studies/hosting-capacity",
        json={"grid": _factory(), "bus_id": "bus-04kv", "hours": 24},
    )
    assert response.status_code == 200
    assert response.json()["hosting_mw"] >= 0

    bad = client.post(
        "/studies/hosting-capacity",
        json={"grid": _factory(), "bus_id": "nope", "hours": 24},
    )
    assert bad.status_code == 400


def test_dashboard_endpoint(client):
    response = client.post(
        "/report/dashboard",
        json={"grid": _factory(), "pack_id": "pack-iec-global"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["pack_id"] == "pack-iec-global"
    ids = {c["id"] for c in body["checks"]}
    assert "model.topology" in ids
    assert "load_flow.bus_voltage" in ids
    assert body["counts"]["total"] == len(body["checks"])


def test_catalog_search_endpoint(client):
    response = client.post(
        "/packs/catalog-search",
        json={"pack_id": "pack-iec-global", "query": "95", "kind": "cables", "limit": 5},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["total"] >= 1
    assert all(h["kind"] == "cables" for h in body["hits"])

    missing = client.post(
        "/packs/catalog-search", json={"pack_id": "pack-nope", "query": "x"}
    )
    assert missing.status_code == 404


def test_api_token_gate(monkeypatch):
    gated = TestClient(app, raise_server_exceptions=False)
    monkeypatch.setenv("VOLTENGINE_API_TOKEN", "s3cret")
    # health stays open
    assert gated.get("/health").status_code == 200
    # no token -> 401
    blocked = gated.post("/studies/ieee519", json={"isc_ka": 5.0, "il_ka": 0.5, "harmonic_currents_pct": {"5": 3.0}})
    assert blocked.status_code == 401
    # wrong token -> 401
    wrong = gated.post(
        "/studies/ieee519",
        json={"isc_ka": 5.0, "il_ka": 0.5, "harmonic_currents_pct": {"5": 3.0}},
        headers={"X-VoltEngine-Token": "nope"},
    )
    assert wrong.status_code == 401
    # correct token -> passes gate (400 for bad payload proves routing)
    ok = gated.post(
        "/studies/ieee519",
        json={"isc_ka": 5, "il_ka": 1, "harmonic_currents_pct": {"5": 3.0}},
        headers={"X-VoltEngine-Token": "s3cret"},
    )
    assert ok.status_code == 200


def test_export_dxf_endpoint(client):
    pytest.importorskip("ezdxf")
    response = client.post("/export/dxf", json={"grid": _factory()})
    assert response.status_code == 200
    assert "SECTION" in response.text
    assert "voltengine.dxf" in response.headers["content-disposition"]


def test_explain_endpoint_en_and_bn(client):
    en = client.post("/checks/explain", json={"grid": _factory(), "pack_id": "pack-iec-global"})
    assert en.status_code == 200
    assert en.json()["lang"] == "en"
    bn = client.post(
        "/checks/explain",
        json={"grid": _factory(), "pack_id": "pack-bd-bnbc", "lang": "bn"},
    )
    assert bn.status_code == 200
    assert bn.json()["lang"] == "bn"
    bad = client.post("/checks/explain", json={"grid": _factory(), "lang": "fr"})
    assert bad.status_code == 400


def test_library_endpoints(tmp_path, client):
    pack_dir = tmp_path / "packs" / "pack-iec-global"
    shutil.copytree(SOURCE_PACK, pack_dir)
    out_file = tmp_path / "lib" / "breakers.json"
    exported = client.post(
        "/packs/library/export",
        json={"pack_dir": str(pack_dir), "out_path": str(out_file), "kind": "breakers"},
    )
    assert exported.status_code == 200
    assert exported.json()["records"] >= 9

    merged = client.post(
        "/packs/library/import",
        json={"pack_dir": str(pack_dir), "in_path": str(out_file), "kind": "breakers"},
    )
    assert merged.status_code == 200
    assert merged.json()["skipped"] == exported.json()["records"]

    bad = client.post(
        "/packs/library/import",
        json={"pack_dir": str(pack_dir), "in_path": str(out_file), "kind": "nope"},
    )
    assert bad.status_code == 400
