from pathlib import Path
from types import SimpleNamespace

import pytest

from voltengine.cgm.models import Bus, ExternalGrid, Violation, VoltGrid
from voltengine.checks.explainer import explain_grid
from voltengine.packs.loader import load_pack

REPO = Path(__file__).resolve().parents[2]
EXAMPLES = REPO / "examples"

_SEVERITY_RANK = {"critical": 0, "warning": 1, "info": 2}


@pytest.fixture(scope="module")
def pack_rules():
    return load_pack("pack-iec-global", REPO / "standards").rules


@pytest.fixture()
def factory_grid() -> VoltGrid:
    return VoltGrid.model_validate_json(
        (EXAMPLES / "factory_substation.volt.json").read_text(encoding="utf-8")
    )


@pytest.fixture()
def overloaded_grid() -> VoltGrid:
    return VoltGrid.model_validate_json(
        (EXAMPLES / "overloaded_feeder.volt.json").read_text(encoding="utf-8")
    )


def _has_bengali(text: str) -> bool:
    return any("\u0980" <= ch <= "\u09ff" for ch in text)


def _all_text(result: dict) -> str:
    parts = [result["headline"], *result["notes"]]
    for explanation in result["explanations"]:
        parts.append(explanation["title"])
        parts.append(explanation["detail"])
        parts.extend(explanation["likely_causes"])
        parts.extend(explanation["suggested_actions"])
    return "\n".join(parts)


def test_factory_grid_en_is_clean(factory_grid, pack_rules):
    result = explain_grid(factory_grid, rules=pack_rules, lang="en")

    assert result["lang"] == "en"
    assert result["converged"] is True
    assert result["counts"] == {"critical": 0, "warning": 0, "info": 0, "total": 0}
    assert result["explanations"] == []
    assert result["headline"]
    assert any("short-circuit" in note for note in result["notes"])


def test_overloaded_feeder_en_kinds_and_sorting(overloaded_grid, pack_rules):
    result = explain_grid(overloaded_grid, rules=pack_rules, lang="en")

    assert result["converged"] is True
    assert result["explanations"]
    kinds = {explanation["kind"] for explanation in result["explanations"]}
    assert {"low_voltage", "thermal_overload", "voltage_drop"} <= kinds
    assert result["counts"] == {"critical": 3, "warning": 3, "info": 0, "total": 6}
    assert result["counts"]["total"] == len(result["explanations"])

    ranks = [
        _SEVERITY_RANK[explanation["severity"]]
        for explanation in result["explanations"]
    ]
    assert ranks == sorted(ranks)

    pairs = [
        (explanation["kind"], explanation["element"])
        for explanation in result["explanations"]
    ]
    assert len(pairs) == len(set(pairs))

    for explanation in result["explanations"]:
        assert set(explanation) == {
            "element",
            "kind",
            "severity",
            "title",
            "detail",
            "likely_causes",
            "suggested_actions",
            "value",
            "limit",
        }
        assert explanation["likely_causes"]
        assert explanation["suggested_actions"]
        assert "{" not in explanation["title"]
        assert "{" not in explanation["detail"]


def test_overloaded_feeder_bn_has_bengali(overloaded_grid, pack_rules):
    result = explain_grid(overloaded_grid, rules=pack_rules, lang="bn")

    assert result["lang"] == "bn"
    assert result["converged"] is True
    assert result["counts"]["total"] == 6
    assert _has_bengali(result["headline"])
    assert any(
        _has_bengali(explanation["title"])
        for explanation in result["explanations"]
    )
    assert "???" not in _all_text(result)


def test_unsupported_language_raises(factory_grid):
    with pytest.raises(ValueError):
        explain_grid(factory_grid, lang="xx")


def test_non_converged_stub_lf(factory_grid, pack_rules):
    stub_lf = SimpleNamespace(
        converged=False, buses={}, lines={}, transformers={}, short_circuit={}
    )

    result = explain_grid(factory_grid, lf=stub_lf, rules=pack_rules, lang="en")

    assert result["converged"] is False
    kinds = {explanation["kind"] for explanation in result["explanations"]}
    assert "non_convergence" in kinds
    non_convergence = next(
        item for item in result["explanations"] if item["kind"] == "non_convergence"
    )
    assert non_convergence["severity"] == "critical"
    assert non_convergence["likely_causes"]
    assert non_convergence["suggested_actions"]


def test_short_circuit_breaker_duty(factory_grid, pack_rules):
    stub_lf = SimpleNamespace(
        converged=True, buses={}, lines={}, transformers={}
    )
    stub_sc = SimpleNamespace(
        short_circuit={
            "bus-04kv": SimpleNamespace(ikss_ka=60.0, ip_ka=130.0),
        }
    )

    result = explain_grid(
        factory_grid, lf=stub_lf, sc=stub_sc, rules=pack_rules, lang="en"
    )

    kinds = {explanation["kind"] for explanation in result["explanations"]}
    assert "breaker_duty" in kinds
    assert "peak_making" in kinds
    breaker = next(
        item for item in result["explanations"] if item["kind"] == "breaker_duty"
    )
    assert breaker["element"] in ("cb-tr1-lv", "cb-mcc")
    assert breaker["value"] == 60.0
    assert not any("short-circuit run" in note for note in result["notes"])


def test_topology_dangling_bus(factory_grid, pack_rules):
    grid = VoltGrid.model_validate(factory_grid.model_dump())
    grid.buses.append(Bus(id="bus-dead", vn_kv=0.4))
    grid.external_grids.append(
        ExternalGrid(
            id="grid-dead",
            bus="bus-dead",
            s_sc_max_mva=10.0,
            s_sc_min_mva=5.0,
        )
    )
    stub_lf = SimpleNamespace(
        converged=True, buses={}, lines={}, transformers={}
    )

    result = explain_grid(grid, lf=stub_lf, rules=pack_rules, lang="en")

    topology = [
        item for item in result["explanations"] if item["kind"] == "topology"
    ]
    assert topology
    dangling = next(
        item for item in topology if item["element"] == "bus-dead"
    )
    assert "Dangling bus" in dangling["title"]
    assert dangling["suggested_actions"]


def test_precomputed_lf_violations_used_without_rules(factory_grid):
    stub_lf = SimpleNamespace(
        converged=True,
        buses={},
        lines={},
        transformers={},
        violations=[
            Violation(
                rule="load_flow.thermal_loading_percent",
                element="cbl-mcc",
                severity="warning",
                value=90.0,
                limit=80.0,
                message="Equipment thermal loading exceeds its limit.",
            )
        ],
    )

    result = explain_grid(factory_grid, lf=stub_lf, lang="en")

    kinds = {explanation["kind"] for explanation in result["explanations"]}
    assert "thermal_overload" in kinds

