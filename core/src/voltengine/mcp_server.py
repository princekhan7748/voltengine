"""Minimal MCP-compatible stdio server for VoltEngine.

Implements JSON-RPC 2.0 over newline-delimited stdin/stdout.
Methods: initialize, notifications/initialized, ping, tools/list, tools/call.
Tools: list_packs, run_load_flow, run_short_circuit, generate_bom,
export_compliance_report, check_model, run_contingency, run_time_series,
run_opf, pv_curve, qv_curve, run_dynamics, harmonic_scan, motor_starting,
arc_flash, breaker_duty, size_cables, search_catalog, explain_issues,
compliance_dashboard.
"""

from __future__ import annotations

import json
import sys
from typing import Any

from voltengine.cgm.models import VoltGrid
from voltengine.packs.loader import list_packs as _list_packs, load_pack, DEFAULT_STANDARDS
from voltengine.solvers.studies import run_load_flow, run_short_circuit
from voltengine.reporting import generate_bom, render_compliance_report
from voltengine.checks.model_check import check_model
from voltengine.checks.arc_flash import arc_flash_at_buses
from voltengine.checks.harmonics import harmonic_scan
from voltengine.checks.motor_start import motor_starting_at_bus
from voltengine.reporting.duty import breaker_duty_table
from voltengine.checks.cable_sizing import size_cables
from voltengine.solvers.contingency import run_contingencies
from voltengine.solvers.timeseries import run_time_series
from voltengine.solvers.opf import run_opf
from voltengine.solvers.curves import pv_curve, qv_curve
from voltengine.solvers.dynamics import simulate_transient_stability


PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "voltengine", "version": "0.1.0"}

TOOLS = [
    {
        "name": "list_packs",
        "description": "List available standards packs with metadata",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "run_load_flow",
        "description": "Run load flow study on a grid",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string", "description": "Standards pack ID (optional)"},
                "options": {"type": "object", "description": "Solver options (optional)"},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "run_short_circuit",
        "description": "Run short circuit study on a grid",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string", "description": "Standards pack ID (optional)"},
                "fault": {"type": "string", "enum": ["3ph", "1ph", "2ph"], "default": "3ph"},
                "case": {"type": "string", "enum": ["max", "min"], "default": "max"},
                "standard": {"type": "string", "description": "e.g. IEC/ANSI (optional)"},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "generate_bom",
        "description": "Generate Bill of Materials for a grid",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string", "description": "Standards pack ID (optional)"},
                "currency": {"type": "string", "description": "Currency code (optional, defaults to pack default)"},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "export_compliance_report",
        "description": "Generate HTML compliance report for a grid",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string", "description": "Standards pack ID (optional)"},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "check_model",
        "description": "PSS/E-style model data check (islands, dangling refs, bad params)",
        "inputSchema": {
            "type": "object",
            "properties": {"grid": {"type": "object", "description": "VoltGrid object"}},
            "required": ["grid"],
        },
    },
    {
        "name": "run_contingency",
        "description": "N-1 contingency analysis (element outages vs base case)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string", "description": "Standards pack ID (optional)"},
                "element_ids": {"type": "array", "items": {"type": "string"}},
                "max_cases": {"type": "integer", "default": 100},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "run_time_series",
        "description": "Load flow over a list of scaling snapshots (profiles)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "snapshots": {"type": "array", "items": {"type": "object"}},
                "pack_id": {"type": "string", "description": "Standards pack ID (optional)"},
            },
            "required": ["grid", "snapshots"],
        },
    },
    {
        "name": "run_opf",
        "description": "Optimal power flow (cost-minimised dispatch)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "costs": {"type": "object", "description": "Per-generator costs (optional)"},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "pv_curve",
        "description": "PV curve: load scaling to voltage collapse (nose factor)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string", "description": "Standards pack ID (optional)"},
                "step": {"type": "number", "default": 0.1},
                "max_factor": {"type": "number", "default": 3.0},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "qv_curve",
        "description": "QV curve: bus voltage vs capacitive injection (Mvar)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "bus_id": {"type": "string"},
                "q_mvar_points": {"type": "array", "items": {"type": "number"}},
            },
            "required": ["grid", "bus_id", "q_mvar_points"],
        },
    },
    {
        "name": "run_dynamics",
        "description": "Classical-model transient stability (swing equations, fault events)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "machine_params": {"type": "object"},
                "events": {"type": "array", "items": {"type": "object"}},
                "t_end_s": {"type": "number", "default": 3.0},
                "dt_s": {"type": "number", "default": 0.005},
                "fault_impedance_pu": {"type": "number", "default": 0.05},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "harmonic_scan",
        "description": "Harmonic frequency scan: {bus: {order: current_A}} -> THD",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "injections": {"type": "object"},
                "case": {"type": "string", "default": "max"},
            },
            "required": ["grid", "injections"],
        },
    },
    {
        "name": "motor_starting",
        "description": "Motor starting voltage dip at a bus",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "bus_id": {"type": "string"},
                "motor_kva": {"type": "number"},
                "fault": {"type": "string", "default": "3ph"},
                "case": {"type": "string", "default": "max"},
                "standard": {"type": "string"},
            },
            "required": ["grid", "bus_id", "motor_kva"],
        },
    },
    {
        "name": "arc_flash",
        "description": "IEEE 1584 incident-energy estimate per bus (edition 2002 screening or 2018 empirical model)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "case": {"type": "string", "default": "max"},
                "standard": {"type": "string"},
                "default_time_s": {"type": "number", "default": 0.2},
                "edition": {"type": "string", "default": "2002", "enum": ["2002", "2018"]},
                "electrode_configuration": {"type": "string", "default": "VCB"},
                "gap_mm": {"type": "number"},
                "working_distance_mm": {"type": "number"},
                "enclosure_mm": {"type": "array", "items": {"type": "number"}, "minItems": 3, "maxItems": 3},
                "clearing_times": {"type": "object"},
                "clearing_times_min": {"type": "object"},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "breaker_duty",
        "description": "Breaker duty table from a short-circuit run",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "fault": {"type": "string", "default": "3ph"},
                "case": {"type": "string", "default": "max"},
                "standard": {"type": "string"},
                "margin_percent": {"type": "number", "default": 10.0},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "size_cables",
        "description": "Auto-size cables: next catalogue size satisfying ampacity, voltage drop and SC withstand per line",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string"},
                "max_drop_percent": {"type": "number", "default": 2.5},
                "fault_clearing_s": {"type": "number", "default": 1.0},
                "case": {"type": "string", "default": "max"},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "search_catalog",
        "description": "Search a standards pack catalog (cables, transformers, breakers...) by substring query",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "pack_id": {"type": "string"},
                "kind": {"type": "string", "description": "Catalog kind filter e.g. cables (optional)"},
                "limit": {"type": "integer", "default": 50},
            },
            "required": ["query"],
        },
    },
    {
        "name": "explain_issues",
        "description": "Rule-based explanation of violations/non-convergence (English or Bangla)",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string"},
                "lang": {"type": "string", "enum": ["en", "bn"], "default": "en"},
            },
            "required": ["grid"],
        },
    },
    {
        "name": "compliance_dashboard",
        "description": "Pass/fail/warning compliance checks from the active pack rules",
        "inputSchema": {
            "type": "object",
            "properties": {
                "grid": {"type": "object", "description": "VoltGrid object"},
                "pack_id": {"type": "string"},
            },
            "required": ["grid"],
        },
    },
]


def _resolve_pack(pack_id: str | None, grid: VoltGrid | None = None):
    """Resolve pack by ID, or use grid's standards_pack, or first available."""
    if pack_id:
        return load_pack(pack_id)
    if grid and grid.standards_pack and grid.standards_pack.id:
        try:
            return load_pack(grid.standards_pack.id)
        except FileNotFoundError:
            pass
    available = _list_packs()
    if not available:
        raise ValueError("No standards packs available")
    return load_pack(available[0]["id"])


def _default_currency(pack):
    default = pack.grid_defaults.get("default_currency")
    if default and default in pack.rates:
        return default
    if pack.rates:
        return sorted(pack.rates.keys())[0]
    raise ValueError(f"Pack '{pack.id}' has no rate currencies defined")


def handle_list_packs(_args: dict[str, Any]) -> dict[str, Any]:
    packs = _list_packs()
    result = []
    for item in packs:
        try:
            pack = load_pack(item["id"])
            result.append({
                "id": pack.id,
                "version": pack.version,
                "sha256": pack.sha256,
                "currencies": sorted(pack.rates.keys()),
            })
        except Exception as e:
            result.append({"id": item["id"], "version": item["version"], "error": str(e)})
    return {"packs": result}


def handle_run_load_flow(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    options = args.get("options", {})
    result = run_load_flow(grid, rules=pack.rules, **options)
    return result.model_dump()


def handle_run_short_circuit(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    fault = args.get("fault", "3ph")
    case = args.get("case", "max")
    result = run_short_circuit(grid, rules=pack.rules, fault=fault, case=case, standard=args.get("standard"))
    return result.model_dump()


def handle_generate_bom(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    currency = args.get("currency") or _default_currency(pack)
    return generate_bom(grid, pack, currency)


def handle_export_compliance_report(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    html = render_compliance_report(grid, pack)
    return {"html": html}


def handle_check_model(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    return {"violations": [v.model_dump(mode="json") for v in check_model(grid)]}


def handle_run_contingency(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    return run_contingencies(
        grid, rules=pack.rules,
        element_ids=args.get("element_ids"),
        max_cases=int(args.get("max_cases", 100)),
    )


def handle_run_time_series(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    return run_time_series(grid, args["snapshots"], rules=pack.rules)


def handle_run_opf(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    result = run_opf(grid, costs=args.get("costs"))
    load_flow = result.get("load_flow")
    if load_flow is not None:
        result = {**result, "load_flow": load_flow.model_dump(mode="json")}
    return result


def handle_pv_curve(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    return pv_curve(
        grid, rules=pack.rules,
        step=float(args.get("step", 0.1)),
        max_factor=float(args.get("max_factor", 3.0)),
    )


def handle_qv_curve(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    return qv_curve(grid, args["bus_id"], args["q_mvar_points"])


def handle_run_dynamics(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    return simulate_transient_stability(
        grid,
        machine_params=args.get("machine_params"),
        events=args.get("events"),
        t_end_s=float(args.get("t_end_s", 3.0)),
        dt_s=float(args.get("dt_s", 0.005)),
        fault_impedance_pu=float(args.get("fault_impedance_pu", 0.05)),
    )


def handle_harmonic_scan(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    injections = {
        bus: {int(order): float(amps) for order, amps in per_bus.items()}
        for bus, per_bus in (args.get("injections") or {}).items()
    }
    return harmonic_scan(grid, injections, case=args.get("case", "max"))


def _run_sc_for_check(grid: VoltGrid, args: dict[str, Any]):
    sc = run_short_circuit(
        grid,
        fault=args.get("fault", "3ph"),
        case=args.get("case", "max"),
        standard=args.get("standard"),
    )
    if not sc.converged:
        raise ValueError(f"Short circuit did not converge: {sc.messages}")
    return sc


def handle_motor_starting(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    sc = _run_sc_for_check(grid, args)
    return motor_starting_at_bus(
        grid, sc, args["bus_id"], float(args["motor_kva"]),
        start_multiple=float(args.get("start_multiple", 6.0)),
        start_pf=float(args.get("start_pf", 0.3)),
        source_xr=float(args.get("source_xr", 7.0)),
    )


def handle_arc_flash(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    sc = _run_sc_for_check(grid, {**args, "fault": "3ph"})
    if str(args.get("edition", "2002")).lower() == "2018":
        from voltengine.checks.arc_flash_2018 import arc_flash_2018, typical_geometry

        config = str(args.get("electrode_configuration", "VCB")).upper()
        enclosure = args.get("enclosure_mm")
        clearing = args.get("clearing_times") or {}
        clearing_min = args.get("clearing_times_min") or {}
        buses = {bus.id: bus for bus in grid.buses}
        rows = []
        for bus_id, sc_row in sorted((sc.short_circuit or {}).items()):
            bus = buses.get(bus_id)
            voc_kv = float(getattr(bus, "vn_kv", 0.0) or 0.0)
            if voc_kv <= 0 or not sc_row.ikss_ka:
                rows.append({"bus_id": bus_id, "edition": "2018", "error": "no bus voltage or fault current"})
                continue
            typical = typical_geometry(voc_kv)
            result = arc_flash_2018(
                voc_kv=voc_kv,
                bolted_fault_ka=float(sc_row.ikss_ka),
                gap_mm=float(args.get("gap_mm") or typical["gap_mm"]),
                working_distance_mm=float(args.get("working_distance_mm") or typical["working_distance_mm"]),
                electrode_configuration=config,
                enclosure_mm=tuple(float(v) for v in enclosure) if enclosure else typical["enclosure_mm"],
                clearing_time_s=float(clearing.get(bus_id, args.get("default_time_s", 0.2))),
                clearing_time_min_s=float(clearing_min[bus_id]) if bus_id in clearing_min else None,
            )
            rows.append({"bus_id": bus_id, **result})
        return {"rows": rows, "edition": "2018", "solver": sc.solver}
    rows = arc_flash_at_buses(
        grid, sc,
        clearing_times=args.get("clearing_times"),
        default_time_s=float(args.get("default_time_s", 0.2)),
    )
    return {"rows": rows, "edition": "2002", "solver": sc.solver}


def handle_breaker_duty(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    sc = _run_sc_for_check(grid, args)
    rows = breaker_duty_table(
        grid, sc, margin_percent=float(args.get("margin_percent", 10.0))
    )
    return {"rows": rows, "solver": sc.solver}


def handle_size_cables(args: dict[str, Any]) -> dict[str, Any]:
    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    lf = run_load_flow(grid, rules=getattr(pack, "rules", None))
    if not lf.converged:
        raise ValueError(f"Load flow did not converge: {lf.messages}")
    branch_currents: dict[str, dict[str, float]] = {}
    for line_id, row in (lf.model_dump().get("lines") or {}).items():
        p = abs(row.get("p_from_mw") or 0.0)
        q = abs(row.get("q_from_mvar") or 0.0)
        denom = (p * p + q * q) ** 0.5
        branch_currents[line_id] = {
            "current_a": (row.get("i_ka") or 0.0) * 1000.0,
            "cos_phi": p / denom if denom > 0 else 0.95,
        }
    if args.get("fault_currents_a"):
        fault_currents_a = {str(k): float(v) for k, v in dict(args["fault_currents_a"]).items()}
    else:
        sc = _run_sc_for_check(grid, {**args, "fault": "3ph"})
        fault_currents_a = {
            bus_id: r.ikss_ka * 1000.0 for bus_id, r in (sc.short_circuit or {}).items()
        }
    report = size_cables(
        grid,
        pack.catalog,
        branch_currents,
        fault_currents_a,
        max_drop_percent=float(args.get("max_drop_percent", 2.5)),
        clearing_s=float(args.get("fault_clearing_s", args.get("clearing_s", 1.0))),
    )
    report["pack_id"] = pack.id
    return report


def handle_search_catalog(args: dict[str, Any]) -> dict[str, Any]:
    from voltengine.packs.cli import search_catalog
    from voltengine.packs.loader import _root

    pack_id = str(args.get("pack_id") or "pack-iec-global")
    root = _root(None)
    pack_dir = root / pack_id
    if not (pack_dir / "pack.volt.json").is_file():
        match = None
        for candidate in sorted(root.iterdir()) if root.is_dir() else []:
            manifest = candidate / "pack.volt.json"
            if manifest.is_file():
                try:
                    if json.loads(manifest.read_text(encoding="utf-8-sig")).get("id") == pack_id:
                        match = candidate
                        break
                except Exception:
                    continue
        if match is None:
            raise ValueError(f"pack not found: {pack_id}")
        pack_dir = match
    hits = search_catalog(
        pack_dir,
        str(args.get("query", "")),
        kind=str(args["kind"]) if args.get("kind") else None,
        limit=int(args.get("limit", 50)),
    )
    return {"pack_id": pack_id, "total": len(hits), "hits": hits}


def handle_explain_issues(args: dict[str, Any]) -> dict[str, Any]:
    from voltengine.checks.explainer import explain_grid

    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    return explain_grid(grid, rules=getattr(pack, "rules", None), lang=str(args.get("lang", "en")))


def handle_compliance_dashboard(args: dict[str, Any]) -> dict[str, Any]:
    from voltengine.reporting.dashboard import build_dashboard

    grid = VoltGrid.model_validate(args["grid"])
    pack = _resolve_pack(args.get("pack_id"), grid)
    return build_dashboard(grid, pack)


TOOL_HANDLERS = {
    "list_packs": handle_list_packs,
    "run_load_flow": handle_run_load_flow,
    "run_short_circuit": handle_run_short_circuit,
    "generate_bom": handle_generate_bom,
    "export_compliance_report": handle_export_compliance_report,
    "check_model": handle_check_model,
    "run_contingency": handle_run_contingency,
    "run_time_series": handle_run_time_series,
    "run_opf": handle_run_opf,
    "pv_curve": handle_pv_curve,
    "qv_curve": handle_qv_curve,
    "run_dynamics": handle_run_dynamics,
    "harmonic_scan": handle_harmonic_scan,
    "motor_starting": handle_motor_starting,
    "arc_flash": handle_arc_flash,
    "breaker_duty": handle_breaker_duty,
    "size_cables": handle_size_cables,
    "search_catalog": handle_search_catalog,
    "explain_issues": handle_explain_issues,
    "compliance_dashboard": handle_compliance_dashboard,
}


def _make_error_response(id_: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    err = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": id_, "error": err}


def _make_success_response(id_: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": id_, "result": result}


def handle_message(msg: dict[str, Any]) -> dict[str, Any] | None:
    """Handle a single JSON-RPC message. Returns response dict or None for notifications."""
    method = msg.get("method")
    params = msg.get("params", {})
    id_ = msg.get("id")

    # Notifications have no id
    is_notification = id_ is None

    try:
        if method == "initialize":
            return _make_success_response(id_, {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": SERVER_INFO,
            })

        elif method == "notifications/initialized":
            # Notification, no response
            return None

        elif method == "ping":
            return _make_success_response(id_, {})

        elif method == "tools/list":
            return _make_success_response(id_, {"tools": TOOLS})

        elif method == "tools/call":
            tool_name = params.get("name")
            tool_args = params.get("arguments", {})
            handler = TOOL_HANDLERS.get(tool_name)
            if not handler:
                return _make_error_response(id_, -32601, f"Unknown tool: {tool_name}")
            try:
                result = handler(tool_args)
                return _make_success_response(id_, {
                    "content": [{"type": "text", "text": json.dumps(result)}]
                })
            except Exception as e:
                return _make_error_response(id_, -32603, f"Tool execution failed: {e}")

        else:
            return _make_error_response(id_, -32601, f"Method not found: {method}")

    except Exception as e:
        return _make_error_response(id_, -32603, f"Internal error: {e}")


def main(stdin_grid_loader=None) -> None:
    """Main loop reading JSON-RPC from stdin, writing responses to stdout."""
    # stdin_grid_loader is a hook for tests to inject a grid loader
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as e:
            err = _make_error_response(None, -32700, f"Parse error: {e}")
            print(json.dumps(err), flush=True)
            continue

        response = handle_message(msg)
        if response is not None:
            print(json.dumps(response), flush=True)


if __name__ == "__main__":
    main()
