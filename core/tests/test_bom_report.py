"""Tests for BOM generation and compliance reporting."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from voltengine.cgm.models import VoltGrid
from voltengine.packs.loader import load_pack
from voltengine.reporting import generate_bom, render_compliance_report
from voltengine.api.app import app
from voltengine.mcp_server import handle_message


EXAMPLE_PATH = Path(__file__).parents[2] / "examples" / "factory_substation.volt.json"


def _load_example_grid() -> VoltGrid:
    with EXAMPLE_PATH.open("r", encoding="utf-8") as f:
        return VoltGrid.model_validate(json.load(f))


def _load_example_grid_dict() -> dict:
    with EXAMPLE_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


class TestBOMGeneration:
    """Tests for generate_bom function."""

    def test_bom_usd_totals(self):
        """Test BOM arithmetic with USD currency on factory grid."""
        grid = _load_example_grid()
        pack = load_pack("pack-iec-global")
        bom = generate_bom(grid, pack, "USD")

        # Verify structure
        assert bom["pack_id"] == "pack-iec-global"
        assert bom["currency"] == "USD"
        assert "items" in bom
        assert "totals" in bom
        assert "skipped" in bom

        # cbl-mcc: parallel=2, length_km=0.08 -> 160 meters
        # Rate: material=120, install=28 per meter
        # Material: 160 * 120 = 19200
        # Install: 160 * 28 = 4480
        # Total: 23680
        cbl_item = next(item for item in bom["items"] if item["element_id"] == "cbl-mcc")
        assert cbl_item["catalog_ref"] == "cbl-iec-cu-xlpe-4c-240"
        assert cbl_item["quantity"] == 160.0
        assert cbl_item["unit"] == "meter"
        assert cbl_item["unit_material_cost"] == 120.0
        assert cbl_item["unit_installation_cost"] == 28.0
        assert cbl_item["material_total"] == 19200.0
        assert cbl_item["installation_total"] == 4480.0
        assert cbl_item["line_total"] == 23680.0

        # tr-1: transformer, parallel=1, catalog_ref=tx-iec-11-0415-1000
        # Rate: material=18000, install=3500 per each
        trafo_item = next(item for item in bom["items"] if item["element_id"] == "tr-1")
        assert trafo_item["catalog_ref"] == "tx-iec-11-0415-1000"
        assert trafo_item["quantity"] == 1.0
        assert trafo_item["unit"] == "each"
        assert trafo_item["material_total"] == 18000.0
        assert trafo_item["installation_total"] == 3500.0

        # cb-tr1-lv: switch, catalog_ref=cb-acb-1600
        # Rate: material=900, install=180 per each
        sw1_item = next(item for item in bom["items"] if item["element_id"] == "cb-tr1-lv")
        assert sw1_item["catalog_ref"] == "cb-acb-1600"
        assert sw1_item["quantity"] == 1.0
        assert sw1_item["unit"] == "each"
        assert sw1_item["material_total"] == 900.0
        assert sw1_item["installation_total"] == 180.0

        # cb-mcc: switch, catalog_ref=cb-mccb-630
        # Rate: material=900, install=180 per each
        sw2_item = next(item for item in bom["items"] if item["element_id"] == "cb-mcc")
        assert sw2_item["catalog_ref"] == "cb-mccb-630"
        assert sw2_item["quantity"] == 1.0
        assert sw2_item["material_total"] == 900.0
        assert sw2_item["installation_total"] == 180.0

        # pv-1: static_generator, catalog_ref=inv-pv-150kw
        # Rate: material=18000, install=1200 per each
        pv_item = next(item for item in bom["items"] if item["element_id"] == "pv-1")
        assert pv_item["catalog_ref"] == "inv-pv-150kw"
        assert pv_item["quantity"] == 1.0
        assert pv_item["material_total"] == 18000.0
        assert pv_item["installation_total"] == 1200.0

        # No skipped elements now
        assert bom["skipped"] == []

        # Totals:
        # material = 19200 + 18000 + 900 + 900 + 18000 = 57000
        # installation = 4480 + 3500 + 180 + 180 + 1200 = 9540
        # grand_total = 66540
        assert bom["totals"]["material"] == 57000.0
        assert bom["totals"]["installation"] == 9540.0
        assert bom["totals"]["grand_total"] == 66540.0

    def test_bom_bdt_currency(self):
        """Test BOM with BDT currency via pack-bd-bnbc (122x USD rates)."""
        grid = _load_example_grid()
        pack = load_pack("pack-bd-bnbc")
        bom = generate_bom(grid, pack, "BDT")

        assert bom["currency"] == "BDT"
        assert bom["pack_id"] == "pack-bd-bnbc"

        cbl_item = next(item for item in bom["items"] if item["element_id"] == "cbl-mcc")
        # BDT rates: material=14640, install=3416 per meter (122x USD)
        assert cbl_item["unit_material_cost"] == 14640.0
        assert cbl_item["unit_installation_cost"] == 3416.0
        assert cbl_item["material_total"] == 160 * 14640
        assert cbl_item["installation_total"] == 160 * 3416

        trafo_item = next(item for item in bom["items"] if item["element_id"] == "tr-1")
        # BDT transformer: material=2196000, install=427000
        assert trafo_item["unit_material_cost"] == 2196000.0
        assert trafo_item["unit_installation_cost"] == 427000.0

    def test_bom_skipped_bogus_catalog_ref(self):
        """Test that elements with bogus catalog_ref are skipped."""
        grid = _load_example_grid()
        # Add a line with bogus catalog_ref
        from voltengine.cgm.models import Line
        bogus_line = Line(
            id="bogus-line",
            name="Bogus Line",
            from_bus="bus-04kv",
            to_bus="bus-mcc",
            length_km=0.1,
            r_ohm_per_km=0.1,
            x_ohm_per_km=0.1,
            max_i_ka=0.5,
            catalog_ref="non-existent-catalog-ref",
        )
        grid.lines.append(bogus_line)

        pack = load_pack("pack-iec-global")
        bom = generate_bom(grid, pack, "USD")

        skipped = [s for s in bom["skipped"] if s["element_id"] == "bogus-line"]
        assert len(skipped) == 1
        assert "not found in pack catalog" in skipped[0]["reason"]

    def test_bom_invalid_currency_raises(self):
        """Test that invalid currency raises ValueError with available currencies."""
        grid = _load_example_grid()
        pack = load_pack("pack-iec-global")

        with pytest.raises(ValueError) as exc:
            generate_bom(grid, pack, "INVALID")

        assert "INVALID" in str(exc.value)
        assert "USD" in str(exc.value)
        assert "EUR" in str(exc.value)

    def test_bom_deterministic_order(self):
        """Test that items are in deterministic order: lines, transformers, switches, static_generators."""
        grid = _load_example_grid()
        pack = load_pack("pack-iec-global")
        bom = generate_bom(grid, pack, "USD")

        item_types = [item["element_type"] for item in bom["items"]]
        # Order: Line (cbl-mcc), Transformer2W (tr-1), Switch (cb-tr1-lv), Switch (cb-mcc), StaticGenerator (pv-1)
        assert item_types == ["Line", "Transformer2W", "Switch", "Switch", "StaticGenerator"]


class TestComplianceReport:
    """Tests for render_compliance_report function."""

    def test_compliance_report_contains_expected_content(self):
        """Test that rendered HTML contains pack SHA, bus names, and title."""
        grid = _load_example_grid()
        pack = load_pack("pack-iec-global")

        html = render_compliance_report(grid, pack)

        assert "Compliance report" in html
        assert pack.sha256 in html
        assert "bus-11kv" in html
        assert "bus-04kv" in html
        assert "bus-mcc" in html
        assert "load_flow" in html.lower() or "Load flow" in html
        assert "short_circuit" in html.lower() or "Short circuit" in html

    def test_compliance_report_with_precomputed_results(self):
        """Test compliance report with pre-computed study results."""
        grid = _load_example_grid()
        pack = load_pack("pack-iec-global")

        from voltengine.solvers.studies import run_load_flow, run_short_circuit
        lf = run_load_flow(grid, rules=pack.rules)
        sc = run_short_circuit(grid, rules=pack.rules)

        html = render_compliance_report(grid, pack, load_flow_result=lf, short_circuit_result=sc)

        assert "Compliance report" in html
        assert pack.sha256 in html

    def test_bnbc_filing_template(self):
        """E6: BNBC pack renders its own filing template (not the IEC one)."""
        grid = _load_example_grid()
        pack = load_pack("pack-bd-bnbc")
        assert "pack-bd-bnbc" in str(pack.templates.get("compliance_pdf", ""))
        html = render_compliance_report(grid, pack)
        assert "BNBC 2020 electrical compliance filing" in html
        assert "2.5%" in html and "1.3.18.1" in html
        assert pack.sha256 in html


class TestAPIEndpoints:
    """Tests for new API endpoints."""

    @pytest.fixture
    def client(self):
        return TestClient(app)

    def test_post_bom_usd(self, client):
        """Test POST /bom with USD currency."""
        grid_data = _load_example_grid_dict()
        response = client.post("/bom", json={"grid": grid_data, "currency": "USD"})
        assert response.status_code == 200
        data = response.json()
        assert data["currency"] == "USD"
        assert data["pack_id"] == "pack-iec-global"
        assert data["totals"]["grand_total"] == 66540.0

    def test_post_bom_default_currency(self, client):
        """Test POST /bom with default currency (from pack)."""
        grid_data = _load_example_grid_dict()
        response = client.post("/bom", json={"grid": grid_data})
        assert response.status_code == 200
        data = response.json()
        # pack-iec-global default_currency is USD
        assert data["currency"] == "USD"

    def test_post_bom_invalid_currency(self, client):
        """Test POST /bom with invalid currency returns 400."""
        grid_data = _load_example_grid_dict()
        response = client.post("/bom", json={"grid": grid_data, "currency": "INVALID"})
        assert response.status_code == 400

    def test_post_bom_unknown_pack(self, client):
        """Test POST /bom with unknown pack_id returns 404."""
        grid_data = _load_example_grid_dict()
        response = client.post("/bom", json={"grid": grid_data, "pack_id": "unknown-pack"})
        assert response.status_code == 404

    def test_post_compliance_report(self, client):
        """Test POST /report/compliance returns HTML."""
        grid_data = _load_example_grid_dict()
        response = client.post("/report/compliance", json={"grid": grid_data})
        assert response.status_code == 200
        assert response.headers["content-type"] == "text/html; charset=utf-8"
        html = response.text
        assert "Compliance report" in html
        assert "bus-11kv" in html

    def test_get_packs_includes_sha256_and_currencies(self, client):
        """Test GET /packs includes sha256 and currencies fields."""
        response = client.get("/packs")
        assert response.status_code == 200
        packs = response.json()
        for pack in packs:
            assert "sha256" in pack
            assert "currencies" in pack
            assert isinstance(pack["currencies"], list)
            # pack-iec-global should have USD, EUR
            if pack["id"] == "pack-iec-global":
                assert "USD" in pack["currencies"]
                assert "EUR" in pack["currencies"]
                assert pack["sha256"] is not None


class TestMCPServer:
    """Tests for MCP server message handling."""

    def test_initialize(self):
        """Test MCP initialize method."""
        msg = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}
        response = handle_message(msg)
        assert response is not None
        assert response["jsonrpc"] == "2.0"
        assert response["id"] == 1
        assert "result" in response
        assert response["result"]["protocolVersion"] == "2024-11-05"
        assert response["result"]["serverInfo"]["name"] == "voltengine"

    def test_tools_list(self):
        """Test MCP tools/list method."""
        msg = {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
        response = handle_message(msg)
        assert response is not None
        tools = response["result"]["tools"]
        tool_names = {t["name"] for t in tools}
        assert "list_packs" in tool_names
        assert "run_load_flow" in tool_names
        assert "run_short_circuit" in tool_names
        assert "generate_bom" in tool_names
        assert "export_compliance_report" in tool_names

    def test_generate_bom_tool_call(self):
        """Test MCP tools/call for generate_bom."""
        grid_data = _load_example_grid_dict()
        msg = {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "generate_bom",
                "arguments": {"grid": grid_data, "currency": "USD"},
            },
        }
        response = handle_message(msg)
        assert response is not None
        assert "result" in response
        content = response["result"]["content"]
        assert len(content) == 1
        result_data = json.loads(content[0]["text"])
        assert result_data["currency"] == "USD"
        assert result_data["totals"]["grand_total"] == 66540.0

    def test_unknown_tool_returns_error(self):
        """Test that unknown tool returns JSON-RPC error."""
        msg = {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "unknown_tool", "arguments": {}},
        }
        response = handle_message(msg)
        assert response is not None
        assert "error" in response
        assert response["error"]["code"] == -32601

    def test_notifications_initialized_no_response(self):
        """Test that notifications/initialized produces no response."""
        msg = {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}}
        response = handle_message(msg)
        assert response is None

    def test_search_catalog_explain_dashboard_tools(self):
        grid_data = _load_example_grid_dict()
        for tool, arguments, check in [
            (
                "search_catalog",
                {"query": "cb-mccb-250", "pack_id": "pack-iec-global"},
                lambda d: d["total"] >= 1 and d["hits"][0]["id"] == "cb-mccb-250",
            ),
            (
                "explain_issues",
                {"grid": grid_data, "pack_id": "pack-iec-global", "lang": "bn"},
                lambda d: d["lang"] == "bn" and "headline" in d,
            ),
            (
                "compliance_dashboard",
                {"grid": grid_data, "pack_id": "pack-iec-global"},
                lambda d: d["pack_id"] == "pack-iec-global" and d["counts"]["total"] > 0,
            ),
        ]:
            msg = {
                "jsonrpc": "2.0",
                "id": 90,
                "method": "tools/call",
                "params": {"name": tool, "arguments": arguments},
            }
            response = handle_message(msg)
            assert "result" in response, (tool, response)
            data = json.loads(response["result"]["content"][0]["text"])
            assert check(data), tool


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
