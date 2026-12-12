"""Local FastAPI service for VoltGrid validation and electrical studies."""

from __future__ import annotations

import os
import json
import hmac
from functools import lru_cache
from pathlib import Path
from typing import Any

import pandapower as pp
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse
from pydantic import ValidationError

from voltengine import __version__
from voltengine.benchmarks import list_benchmarks, load_benchmark
from voltengine.cgm.models import VoltGrid, json_schema
from voltengine.packs.loader import list_packs as _list_packs, load_pack
from voltengine.packs.loader import DEFAULT_STANDARDS
from voltengine.solvers.studies import run_load_flow, run_short_circuit
from voltengine.reporting import generate_bom, render_compliance_report, render_compliance_pdf
from voltengine.checks.model_check import check_model
from voltengine.checks.arc_flash import arc_flash_at_buses
from voltengine.checks.tcc import coordination_report
from voltengine.checks.cable_sizing import size_cables
from voltengine.checks.harmonics import harmonic_scan
from voltengine.checks.motor_start import motor_starting_at_bus
from voltengine.reporting.duty import breaker_duty_table
from voltengine.reporting.compare import compare_grids
from voltengine.reporting.results_export import export_results_xlsx
from voltengine.solvers.contingency import run_contingencies
from voltengine.solvers.scaling import scale_grid
from voltengine.solvers.areas import area_summary
from voltengine.solvers.timeseries import run_time_series
from voltengine.solvers.opf import run_opf
from voltengine.solvers.curves import pv_curve, qv_curve
from voltengine.solvers.dynamics import simulate_transient_stability
from voltengine.solvers.dc_load_flow import run_dc_load_flow
from voltengine.solvers.sensitivities import flow_sensitivities, voltage_sensitivities
from voltengine.solvers.line_constants import CableRequest, OverheadRequest, line_constants
from voltengine.solvers.raw_import import parse_raw_text
from voltengine.solvers.layout import apply_layout, auto_layout
from voltengine.project.diff import diff_against_ref, diff_grids
from voltengine.project.gitversion import (
    GitUnavailableError,
    NotARepoError,
    checkout_branch,
    commit_snapshot,
    create_branch,
    init_repo,
    list_branches,
    log_entries,
    repo_status,
)
from voltengine.project.project import (
    ProjectError,
    delete_scenario,
    init_project,
    load_scenario,
    pin_pack,
    project_summary,
    save_scenario,
    search_project,
    set_active_scenario,
)
from voltengine.packs.installer import PackInstallError, install_pack, list_backups, rollback_pack

app = FastAPI(title="VoltEngine Solver API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
        "tauri://localhost",
        "http://tauri.localhost",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)


class ApiTokenMiddleware(BaseHTTPMiddleware):
    """Optional shared-token gate (H10).

    Active only when env ``VOLTENGINE_API_TOKEN`` is set to a non-empty
    value: every request except ``GET /health`` must carry header
    ``X-VoltEngine-Token`` matching the token (constant-time compare).
    Default desktop sidecar binds 127.0.0.1 without a token; enabling
    the token is for shared/dev deployments. CORS allow-headers already
    permit the token header from the web origins.
    """

    async def dispatch(self, request: Request, call_next):
        token = os.environ.get("VOLTENGINE_API_TOKEN", "")
        if token and request.url.path != "/health" and request.method != "OPTIONS":
            if not hmac.compare_digest(request.headers.get("x-voltengine-token", ""), token):
                return JSONResponse(status_code=401, content={"detail": "invalid or missing API token"})
        return await call_next(request)


app.add_middleware(ApiTokenMiddleware)


def _grid(data) -> VoltGrid:
    """Accept either an embedded grid object or the object itself."""
    payload = data.get("grid", data) if isinstance(data, dict) else data
    return VoltGrid.model_validate(payload)


@lru_cache(maxsize=32)
def _cached_pack(pack_id: str):
    """Load and retain resolved packs for repeated API studies."""
    try:
        return load_pack(pack_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Unknown standards pack: {pack_id}") from exc


def _study_pack(payload: dict[str, Any], grid: VoltGrid) -> tuple[Any, str | None, str | None]:
    """Resolve study rules and pack metadata according to request precedence."""
    explicit_pack_id = payload.get("pack_id")
    if explicit_pack_id is not None:
        pack = _cached_pack(explicit_pack_id)
    else:
        default_id = grid.standards_pack.id if grid.standards_pack else None
        available_ids = {item["id"] for item in _list_packs()}
        pack = _cached_pack(default_id) if default_id in available_ids else None
    rules = payload.get("rules") if "rules" in payload else (pack.rules if pack else None)
    return rules, (pack.id if pack else None), (pack.version if pack else None)


def _resolve_pack_for_bom(payload: dict[str, Any], grid: VoltGrid):
    """Resolve pack for BOM/report endpoints, using grid's pack or explicit pack_id."""
    explicit_pack_id = payload.get("pack_id")
    if explicit_pack_id is not None:
        return _cached_pack(explicit_pack_id)

    default_id = grid.standards_pack.id if grid.standards_pack else None
    available_ids = {item["id"] for item in _list_packs()}
    if default_id and default_id in available_ids:
        return _cached_pack(default_id)

    # Fallback: first available pack
    if available_ids:
        return _cached_pack(sorted(available_ids)[0])

    raise HTTPException(status_code=404, detail="No standards packs available")


def _default_currency(pack) -> str:
    """Determine default currency for a pack."""
    # Check grid_defaults for default_currency
    default = pack.grid_defaults.get("default_currency")
    if default and default in pack.rates:
        return default
    # Fallback: first available currency
    if pack.rates:
        return sorted(pack.rates.keys())[0]
    raise HTTPException(status_code=400, detail=f"Pack '{pack.id}' has no rate currencies defined")


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "version": __version__, "pandapower": pp.__version__}


@app.get("/schema/voltgrid")
def schema() -> dict:
    return json_schema()


@app.post("/validate")
def validate(payload: dict) -> dict:
    try:
        if not isinstance(payload, dict) or "buses" not in payload.get("grid", {}):
            raise ValueError("Grid must explicitly include its buses collection.")
        _grid(payload)
        return {"valid": True, "errors": []}
    except (ValidationError, TypeError, ValueError) as exc:
        errors = exc.errors() if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
        return {"valid": False, "errors": errors}


@app.post("/studies/load-flow")
def load_flow(payload: dict) -> dict:
    try:
        grid = _grid(payload)
    except (ValidationError, TypeError, ValueError) as exc:
        errors = exc.errors() if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
        return {"study": "load_flow", "converged": False, "messages": [str(errors)]}
    rules, pack_id, pack_version = _study_pack(payload, grid)
    options = payload.get("options", {})
    result = run_load_flow(
        grid,
        rules=rules,
        algorithm=options.get("algorithm", "nr"),
        enforce_q_lims=options.get("enforce_q_lims", False),
    )
    result.pack_id = pack_id
    result.pack_version = pack_version
    return result.model_dump()


@app.post("/studies/short-circuit")
def short_circuit(payload: dict) -> dict:
    try:
        grid = _grid(payload)
    except (ValidationError, TypeError, ValueError) as exc:
        errors = exc.errors() if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
        return {"study": "short_circuit", "converged": False, "messages": [str(errors)]}
    rules, pack_id, pack_version = _study_pack(payload, grid)
    result = run_short_circuit(
        grid,
        rules=rules,
        fault=payload.get("fault", "3ph"),
        case=payload.get("case", "max"),
        standard=payload.get("standard"),
        contact_parting_cycles=float(payload.get("contact_parting_cycles", 3.0)),
        thermal_time_s=float(payload.get("thermal_time_s", 1.0)),
    )
    result.pack_id = pack_id
    result.pack_version = pack_version
    return result.model_dump()


@app.get("/benchmarks")
def benchmarks() -> list[str]:
    return list_benchmarks()


@app.get("/packs")
def packs() -> list[dict[str, Any]]:
    """List available standards packs and their user-facing metadata."""
    result = []
    for item in _list_packs():
        root = Path(os.getenv("VOLTENGINE_STANDARDS", str(DEFAULT_STANDARDS)))
        packs_root = root if root.name == "packs" else root / "packs"
        manifest_path = packs_root / item["id"] / "pack.volt.json"
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        except (OSError, json.JSONDecodeError):
            manifest = {}
        summary: dict[str, Any] = {
            "id": item["id"],
            "version": item["version"],
            "name": manifest.get("name", item["id"]),
        }
        frequency = manifest.get("frequency_hz", manifest.get("grid_defaults", {}).get("frequency_hz"))
        if frequency is not None:
            summary["frequency_hz"] = frequency

        # Load resolved pack for sha256 and currencies
        try:
            pack = load_pack(item["id"], root)
            summary["sha256"] = pack.sha256
            summary["currencies"] = sorted(pack.rates.keys())
        except Exception:
            summary["sha256"] = None
            summary["currencies"] = []

        result.append(summary)
    return result


@app.post("/bom")
def bom(payload: dict) -> dict:
    """Generate a Bill of Materials for the given grid and pack."""
    try:
        grid = _grid(payload)
    except (ValidationError, TypeError, ValueError) as exc:
        errors = exc.errors() if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
        raise HTTPException(status_code=400, detail={"errors": errors})

    pack = _resolve_pack_for_bom(payload, grid)

    currency = payload.get("currency") or _default_currency(pack)

    try:
        result = generate_bom(grid, pack, currency)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    return result


@app.post("/bom/export")
def bom_export(payload: dict) -> Response:
    """BOM as .xlsx (grouped cable schedule + switchgear quantities) or .csv."""
    from voltengine.reporting.bom_export import bom_csv_text, bom_workbook_bytes

    try:
        grid = _grid(payload)
    except (ValidationError, TypeError, ValueError) as exc:
        errors = exc.errors() if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
        raise HTTPException(status_code=400, detail={"errors": errors})

    pack = _resolve_pack_for_bom(payload, grid)
    currency = payload.get("currency") or _default_currency(pack)
    try:
        result = generate_bom(grid, pack, currency)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    fmt = str(payload.get("format", "xlsx")).lower()
    stem = f"voltengine-bom-{currency.lower()}"
    if fmt == "csv":
        return Response(
            content=bom_csv_text(result),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{stem}.csv"'},
        )
    if fmt != "xlsx":
        raise HTTPException(status_code=400, detail={"errors": [{"msg": f"Unknown BOM export format: {fmt}"}]})
    return Response(
        content=bom_workbook_bytes(result),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{stem}.xlsx"'},
    )


@app.post("/report/compliance")
def compliance_report(payload: dict) -> Response:
    """Generate an HTML compliance report for the given grid and pack."""
    try:
        grid = _grid(payload)
    except (ValidationError, TypeError, ValueError) as exc:
        errors = exc.errors() if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
        raise HTTPException(status_code=400, detail={"errors": errors})

    pack = _resolve_pack_for_bom(payload, grid)

    try:
        html = render_compliance_report(grid, pack)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Report generation failed: {exc}")

    return Response(content=html, media_type="text/html")


@app.post("/report/dashboard")
def compliance_dashboard(payload: dict) -> dict:
    """Compliance dashboard: pass/fail/warning checks from the active pack (E4).

    Runs load flow (+ short circuit unless ``run_sc`` is false) with the
    pack rules and aggregates model, voltage, thermal, breaker-duty and
    conditional-trigger checks. Body: {grid, pack_id?, run_sc?}.
    """
    from voltengine.reporting.dashboard import build_dashboard

    grid = _parse_grid(payload)
    pack = _resolve_pack_for_bom(payload, grid)
    try:
        return build_dashboard(
            grid, pack, run_sc=bool(payload.get("run_sc", True))
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.post("/checks/explain")
def explain_grid_endpoint(payload: dict) -> dict:
    """Rule-based explanation of violations/non-convergence (G2, no LLM).

    Body: {grid, pack_id?, lang?: "en"|"bn"}. Runs load flow + model
    check server-side; breaker-duty explanations appear only when a
    short-circuit result is embedded in the payload grid results.
    """
    from voltengine.checks.explainer import explain_grid

    grid = _parse_grid(payload)
    lang = str(payload.get("lang", "en"))
    if lang not in ("en", "bn"):
        raise HTTPException(status_code=400, detail=f"unsupported lang {lang!r}; use 'en' or 'bn'")
    rules = _rules_for(payload, grid) if payload.get("pack_id") else None
    return explain_grid(grid, rules=rules, lang=lang)


@app.post("/packs/library/export")
def packs_library_export(payload: dict) -> dict:
    """Export pack catalog records to a library JSON/CSV file (F4).

    Local-sidecar trust boundary: ``pack_dir``/``out_path`` are paths on
    this machine, mirroring the rate-card editor.
    """
    from voltengine.packs.library import LibraryError, export_library

    try:
        return export_library(
            payload["pack_dir"], payload["out_path"],
            kind=str(payload["kind"]) if payload.get("kind") else None,
        )
    except (KeyError, TypeError, LibraryError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/packs/library/import")
def packs_library_import(payload: dict) -> dict:
    """Merge a library JSON/CSV file into a pack catalog (F4)."""
    from voltengine.packs.library import LibraryError, import_library

    try:
        return import_library(
            payload["pack_dir"], payload["in_path"],
            kind=str(payload["kind"]),
            overwrite=bool(payload.get("overwrite", False)),
        )
    except (KeyError, TypeError, LibraryError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/packs/catalog-search")
def packs_catalog_search(payload: dict) -> dict:
    """Search a standards pack's catalog records (F1 web browse/search).

    Body: {pack_id?, query?, kind?, limit?}. Resolves the pack directory
    server-side from the standards root; returns {hits, pack_id, total}.
    """
    from voltengine.packs.cli import search_catalog
    from voltengine.packs.loader import _root

    pack_id = str(payload.get("pack_id") or "pack-iec-global")
    root = _root(None)
    pack_dir = root / pack_id
    if not (pack_dir / "pack.volt.json").is_file():
        # Fall back to any pack dir whose manifest id matches.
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
            raise HTTPException(status_code=404, detail=f"pack not found: {pack_id}")
        pack_dir = match
    try:
        hits = search_catalog(
            pack_dir,
            str(payload.get("query", "")),
            kind=str(payload["kind"]) if payload.get("kind") else None,
            limit=int(payload.get("limit", 50)),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"pack_id": pack_id, "total": len(hits), "hits": hits}


@app.post("/report/compliance-pdf")
def compliance_report_pdf(payload: dict) -> Response:
    """Generate a PDF compliance report for the given grid and pack."""
    try:
        grid = _grid(payload)
    except (ValidationError, TypeError, ValueError) as exc:
        errors = exc.errors() if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
        raise HTTPException(status_code=400, detail={"errors": errors})

    pack = _resolve_pack_for_bom(payload, grid)

    try:
        pdf_bytes = render_compliance_pdf(grid, pack)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"PDF report generation failed: {exc}") from exc

    return Response(content=pdf_bytes, media_type="application/pdf")


def _rules_for(payload: dict, grid: VoltGrid):
    rules, _pack_id, _version = _study_pack(payload, grid)
    return rules


def _parse_grid(payload: dict) -> VoltGrid:
    try:
        return _grid(payload)
    except (ValidationError, TypeError, ValueError) as exc:
        errors = exc.errors() if isinstance(exc, ValidationError) else [{"msg": str(exc)}]
        raise HTTPException(status_code=400, detail={"errors": errors}) from exc


@app.post("/checks/model")
def model_check(payload: dict) -> dict:
    """PSS/E-style data checking: islands, dangling refs, bad parameters."""
    grid = _parse_grid(payload)
    violations = check_model(grid)
    return {"violations": [v.model_dump(mode="json") for v in violations]}


@app.post("/studies/contingency")
def contingency(payload: dict) -> dict:
    """N-1 contingency analysis (element outages vs base case)."""
    grid = _parse_grid(payload)
    try:
        return run_contingencies(
            grid,
            rules=_rules_for(payload, grid),
            element_ids=payload.get("element_ids"),
            kinds=tuple(payload.get("kinds") or ("line", "transformer", "generator", "static_generator")),
            max_cases=int(payload.get("max_cases", 100)),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/time-series")
def time_series(payload: dict) -> dict:
    """Load flow over a list of scaling snapshots (profiles)."""
    grid = _parse_grid(payload)
    snapshots = payload.get("snapshots")
    if not snapshots:
        raise HTTPException(status_code=400, detail="snapshots is required")
    try:
        return run_time_series(grid, snapshots, rules=_rules_for(payload, grid))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/opf")
def opf(payload: dict) -> dict:
    """Optimal power flow (cost-minimised dispatch)."""
    grid = _parse_grid(payload)
    result = run_opf(grid, costs=payload.get("costs"))
    load_flow = result.get("load_flow")
    if load_flow is not None:
        result = {**result, "load_flow": load_flow.model_dump(mode="json")}
    return result


@app.post("/studies/pv-curve")
def pv_curve_endpoint(payload: dict) -> dict:
    """PV curve: load scaling to voltage collapse (nose factor)."""
    grid = _parse_grid(payload)
    return pv_curve(
        grid,
        rules=_rules_for(payload, grid),
        start=float(payload.get("start", 1.0)),
        step=float(payload.get("step", 0.1)),
        max_factor=float(payload.get("max_factor", 3.0)),
    )


@app.post("/studies/qv-curve")
def qv_curve_endpoint(payload: dict) -> dict:
    """QV curve: bus voltage vs capacitive injection (Mvar)."""
    grid = _parse_grid(payload)
    try:
        return qv_curve(grid, payload["bus_id"], payload["q_mvar_points"])
    except (KeyError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/dynamics")
def dynamics(payload: dict) -> dict:
    grid = _parse_grid(payload)
    return simulate_transient_stability(
        grid,
        machine_params=payload.get("machine_params"),
        events=payload.get("events"),
        t_end_s=float(payload.get("t_end_s", 3.0)),
        dt_s=float(payload.get("dt_s", 0.005)),
        fault_impedance_pu=float(payload.get("fault_impedance_pu", 0.05)),
    )


@app.post("/studies/dynamics-andes")
def dynamics_andes(payload: dict) -> dict:
    """ANDES RMS transient stability (optional GPL dependency, extra ``dynamics``)."""
    from voltengine.solvers.dynamics_andes import run_andes

    grid = _parse_grid(payload)
    try:
        return run_andes(
            grid,
            payload.get("events"),
            tf=float(payload.get("tf", payload.get("t_end_s", 10.0))),
            dt=float(payload.get("dt", payload.get("dt_s", 0.01))),
            base_mva=float(payload.get("base_mva", 100.0)),
            machine_params=payload.get("machine_params"),
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/pypsa-der")
def pypsa_der_optimization(payload: dict) -> dict:
    """PyPSA DER/BESS techno-economic optimisation over hourly snapshots (D3).

    Optional dependency (extra ``pypsa``); 501 when PyPSA is not installed.
    Body: {grid, hours?, load_profile?, pv_profile?, wind_profile?,
    marginal_costs?, expandable_storage?, curtailment_cost?}.
    """
    from voltengine.solvers.pypsa_opt import run_der_optimization

    grid = _parse_grid(payload)
    try:
        return run_der_optimization(
            grid,
            hours=int(payload.get("hours", 8760)),
            load_profile=payload.get("load_profile"),
            pv_profile=payload.get("pv_profile"),
            wind_profile=payload.get("wind_profile"),
            marginal_costs=payload.get("marginal_costs"),
            expandable_storage=bool(payload.get("expandable_storage", False)),
            curtailment_cost=float(payload.get("curtailment_cost", 10.0)),
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/hosting-capacity")
def hosting_capacity_study(payload: dict) -> dict:
    """Hosting capacity (additional PV MW) at a bus before overloads (D3)."""
    from voltengine.solvers.pypsa_opt import hosting_capacity

    grid = _parse_grid(payload)
    try:
        return hosting_capacity(
            grid,
            str(payload["bus_id"]),
            hours=int(payload.get("hours", 168)),
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except (KeyError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/opendss")
def opendss_load_flow(payload: dict) -> dict:
    """OpenDSS 3-phase unbalanced load flow (optional dependency, extra ``opendss``)."""
    from voltengine.solvers.opendss_lf import run_opendss_load_flow

    grid = _parse_grid(payload)
    try:
        return run_opendss_load_flow(grid, phases=str(payload.get("phases", "ABC")))
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/ieee519")
def ieee519(payload: dict) -> dict:
    """IEEE 519 harmonic-current compliance at a point of common coupling."""
    from voltengine.solvers.ieee519 import ieee519_compliance

    try:
        harmonics = {
            int(order): float(pct)
            for order, pct in dict(payload.get("harmonic_currents_pct") or {}).items()
        }
        return ieee519_compliance(
            float(payload["isc_ka"]),
            float(payload["il_ka"]),
            harmonics,
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/export/raw")
def export_raw(payload: dict) -> Response:
    """VoltGrid as PSS(R)E RAW v36 text download (exporter notes as @! comments)."""
    from voltengine.solvers.raw_export import grid_to_raw_text

    grid = _parse_grid(payload)
    text, notes = grid_to_raw_text(grid)
    if notes:
        header = "".join(f"@! VoltEngine export note: {note}\n" for note in notes)
        text = header + text
    return Response(
        content=text,
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="voltengine.raw"'},
    )


@app.post("/export/dxf")
def export_dxf(payload: dict) -> Response:
    """VoltGrid SLD layout as DXF (C5, export only; optional extra ``dxf``)."""
    from voltengine.reporting.dxf_export import grid_to_dxf_text

    grid = _parse_grid(payload)
    try:
        text, _notes = grid_to_dxf_text(grid)
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=text,
        media_type="application/dxf; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="voltengine.dxf"'},
    )


@app.post("/report/docx")
def report_docx(payload: dict) -> Response:
    """DOCX engineering report (SLD schematic, LF, SC, cables, arc flash, violations)."""
    from voltengine.reporting.docx_report import build_docx_report

    grid = _parse_grid(payload)
    pack = None
    bom_result = None
    if payload.get("pack_id") or payload.get("currency"):
        pack = _resolve_pack_for_bom(payload, grid)
        currency = payload.get("currency") or _default_currency(pack)
        bom_result = generate_bom(grid, pack, currency)
    try:
        data = build_docx_report(grid, pack=pack, bom=bom_result)
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": 'attachment; filename="voltengine-report.docx"'},
    )


@app.post("/packs/rates/update")
def packs_rates_update(payload: dict) -> dict:
    """Update one rate-card item in a pack directory on disk (E2).

    Local-sidecar trust boundary: ``pack_dir`` must be an existing pack
    directory on this machine (project-pinned copy or standards pack).
    """
    from voltengine.packs.rates_editor import update_rate

    try:
        entry = update_rate(
            payload["pack_dir"],
            str(payload["currency"]),
            str(payload["item_id"]),
            material_cost=payload.get("material_cost"),
            installation_cost=payload.get("installation_cost"),
            unit=payload.get("unit"),
            source_note=payload.get("source_note"),
        )
    except (KeyError, TypeError, ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"pack_dir": payload["pack_dir"], "currency": payload["currency"],
            "item_id": payload["item_id"], "entry": entry}


@app.post("/studies/scop-f")
def scopf_endpoint(payload: dict) -> dict:
    """Security-constrained OPF: base OPF + N-1 screening + corrective redispatch (D6)."""
    from voltengine.solvers.scopf import run_scopf

    grid = _parse_grid(payload)
    try:
        result = run_scopf(
            grid,
            costs=payload.get("costs"),
            rules=_rules_for(payload, grid),
            max_iterations=int(payload.get("max_iterations", 10)),
            check_n_minus_1_1=bool(payload.get("check_n_minus_1_1")),
            max_pairs=int(payload.get("max_pairs", 50)),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    # StudyResults payloads are not JSON-serialisable dicts; summarise the base.
    result = dict(result)
    base_opf = result.get("base_opf") or {}
    if hasattr(base_opf.get("load_flow"), "model_dump"):
        base_opf = {**base_opf, "load_flow_converged": bool(base_opf["load_flow"].converged)}
        result["base_opf"] = base_opf
    screen = result.get("screening_after") or {}
    result["screening_after"] = {
        "base": screen.get("base"),
        "contingencies": [
            {k: v for k, v in case.items() if k != "violations"}
            for case in screen.get("contingencies", [])
        ],
    }
    return result


@app.post("/studies/dc-load-flow")
def dc_load_flow_endpoint(payload: dict) -> dict:
    """DC (linearised) load flow: bus angles and branch MW flows."""
    grid = _parse_grid(payload)
    try:
        return run_dc_load_flow(grid)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/sensitivities/flow")
def flow_sensitivities_endpoint(payload: dict) -> dict:
    """PTDF branch-flow sensitivities from the DC model."""
    grid = _parse_grid(payload)
    try:
        return flow_sensitivities(grid)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/sensitivities/voltage")
def voltage_sensitivities_endpoint(payload: dict) -> dict:
    """Finite-difference dV/dP and dV/dQ around the AC load flow."""
    grid = _parse_grid(payload)
    try:
        return voltage_sensitivities(
            grid,
            max_injection_buses=int(payload.get("max_injection_buses", 20)),
            bus_ids=payload.get("bus_ids"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/studies/line-constants")
def line_constants_endpoint(payload: dict) -> dict:
    """Line constants from conductor geometry (overhead or cable)."""
    try:
        if payload.get("kind") == "cable":
            request = CableRequest.model_validate(payload)
        else:
            request = OverheadRequest.model_validate(payload)
        return line_constants(request)
    except (ValidationError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/checks/harmonics")
def harmonics(payload: dict) -> dict:
    """Harmonic frequency scan: {bus: {order: current_A}} injections -> THD."""
    grid = _parse_grid(payload)
    raw = payload.get("injections") or {}
    injections = {
        bus: {int(order): float(amps) for order, amps in per_bus.items()}
        for bus, per_bus in raw.items()
    }
    try:
        return harmonic_scan(grid, injections, case=payload.get("case", "max"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/checks/motor-start")
def motor_start(payload: dict) -> dict:
    """Motor starting voltage dip at a bus (short-circuit duty computed here)."""
    grid = _parse_grid(payload)
    sc = run_short_circuit(
        grid,
        fault=payload.get("fault", "3ph"),
        case=payload.get("case", "max"),
        standard=payload.get("standard"),
    )
    if not sc.converged:
        raise HTTPException(status_code=400, detail={"errors": sc.messages})
    try:
        return motor_starting_at_bus(
            grid, sc, payload["bus_id"], float(payload["motor_kva"]),
            start_multiple=float(payload.get("start_multiple", 6.0)),
            start_pf=float(payload.get("start_pf", 0.3)),
            source_xr=float(payload.get("source_xr", 7.0)),
        )
    except (KeyError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/checks/arc-flash")
def arc_flash(payload: dict) -> dict:
    """IEEE 1584 incident-energy estimate per bus.

    ``edition`` selects the model: ``"2002"`` (default, screening closed-form)
    or ``"2018"`` (electrode configuration, enclosure correction, average +
    reduced arcing-current cases; see checks/arc_flash_2018.py). 2018 options:
    ``electrode_configuration`` (VCB/VCBB/HCB/VOA/HOA, default VCB),
    ``gap_mm``, ``working_distance_mm``, ``enclosure_mm`` [h, w, d] (defaults
    from IEEE 1584-2018 Table 8 by voltage class), ``clearing_times`` and
    ``clearing_times_min`` ({bus_id: seconds}; reduced case reuses the average
    clearing time when not given).
    """
    grid = _parse_grid(payload)
    sc = run_short_circuit(
        grid,
        fault="3ph",
        case=payload.get("case", "max"),
        standard=payload.get("standard"),
    )
    if not sc.converged:
        raise HTTPException(status_code=400, detail={"errors": sc.messages})
    if str(payload.get("edition", "2002")).lower() == "2018":
        from voltengine.checks.arc_flash_2018 import arc_flash_2018, typical_geometry

        config = str(payload.get("electrode_configuration", "VCB")).upper()
        enclosure = payload.get("enclosure_mm")
        clearing = payload.get("clearing_times") or {}
        clearing_min = payload.get("clearing_times_min") or {}
        # Optional (A3 remainder): derive clearing times from the grid's TCC
        # relay curves at each bus fault current (+ breaker time).
        derived_clearing: dict[str, dict] = {}
        if payload.get("clearing_from_tcc"):
            from voltengine.checks.tcc import clearing_times_from_relays

            derived_clearing = clearing_times_from_relays(
                grid,
                {
                    bus_id: float(row.ikss_ka) * 1000.0
                    for bus_id, row in (sc.short_circuit or {}).items()
                    if row.ikss_ka
                },
                breaker_time_s=float(payload.get("tcc_breaker_time_s", 0.05)),
            )
        buses = {bus.id: bus for bus in grid.buses}
        rows = []
        for bus_id, sc_row in sorted((sc.short_circuit or {}).items()):
            bus = buses.get(bus_id)
            voc_kv = float(getattr(bus, "vn_kv", 0.0) or 0.0)
            if voc_kv <= 0 or not sc_row.ikss_ka:
                rows.append({"bus_id": bus_id, "edition": "2018", "error": "no bus voltage or fault current"})
                continue
            typical = typical_geometry(voc_kv)
            derived = derived_clearing.get(bus_id)
            clearing_s = (
                float(derived["time_s"])
                if derived
                else float(clearing.get(bus_id, payload.get("default_time_s", 0.2)))
            )
            try:
                result = arc_flash_2018(
                    voc_kv=voc_kv,
                    bolted_fault_ka=float(sc_row.ikss_ka),
                    gap_mm=float(payload.get("gap_mm") or typical["gap_mm"]),
                    working_distance_mm=float(payload.get("working_distance_mm") or typical["working_distance_mm"]),
                    electrode_configuration=config,
                    enclosure_mm=tuple(float(v) for v in enclosure) if enclosure else typical["enclosure_mm"],
                    clearing_time_s=clearing_s,
                    clearing_time_min_s=float(clearing_min[bus_id]) if bus_id in clearing_min else None,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            row_out = {"bus_id": bus_id, **result}
            if derived:
                row_out["clearing_source"] = "tcc"
                row_out["protecting_relay"] = derived["relay_id"]
                row_out["relay_operating_time_s"] = derived["relay_time_s"]
            rows.append(row_out)
        return {"rows": rows, "edition": "2018", "solver": sc.solver}
    rows = arc_flash_at_buses(
        grid, sc,
        clearing_times=payload.get("clearing_times"),
        default_time_s=float(payload.get("default_time_s", 0.2)),
    )
    return {"rows": rows, "edition": "2002", "solver": sc.solver}


@app.post("/checks/arc-flash/labels")
def arc_flash_labels(payload: dict) -> Response:
    """NFPA 70E equipment label sheet (PDF) from an IEEE 1584-2018 study."""
    from voltengine.reporting.labels import render_arc_flash_labels_pdf

    grid = _parse_grid(payload)
    body = arc_flash({**payload, "edition": "2018"})
    names = {bus.id: bus.name or bus.id for bus in grid.buses}
    rows = []
    for row in body.get("rows", []):
        enriched = dict(row)
        enriched["bus_name"] = names.get(row.get("bus_id"), row.get("bus_id"))
        rows.append(enriched)
    try:
        pdf_bytes = render_arc_flash_labels_pdf(rows, grid_name=grid.name or grid.id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="voltengine-arc-flash-labels.pdf"'},
    )


@app.post("/checks/tcc")
def tcc_coordination(payload: dict) -> dict:
    """TCC coordination report: relay operating times, CTI pair margins, curves.

    Fault currents come from `fault_currents_a` ({bus_id: amps}) when supplied;
    otherwise a 3-phase short-circuit run provides Ik'' per bus.
    """
    grid = _parse_grid(payload)
    fault_currents_a = payload.get("fault_currents_a")
    if not fault_currents_a:
        sc = run_short_circuit(
            grid,
            fault="3ph",
            case=payload.get("case", "max"),
            standard=payload.get("standard"),
        )
        if not sc.converged:
            raise HTTPException(status_code=400, detail={"errors": sc.messages})
        fault_currents_a = {
            bus_id: row.ikss_ka * 1000.0 for bus_id, row in (sc.short_circuit or {}).items()
        }
    fault_currents_a = {str(k): float(v) for k, v in dict(fault_currents_a).items()}
    return coordination_report(grid, fault_currents_a)


@app.post("/checks/earthing")
def earthing_check(payload: dict) -> dict:
    """Earthing/ground-grid screening estimate (resistance vs target, A7)."""
    from voltengine.checks.earthing import EarthingRequest, earthing_screening

    try:
        request = EarthingRequest.model_validate(payload)
        return earthing_screening(request)
    except (ValidationError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/checks/cable-sizing")
def cable_sizing(payload: dict) -> dict:
    """Auto-size cables: next catalogue size satisfying ampacity, voltage drop
    and adiabatic SC withstand, per line (load flow + short circuit run here).
    """
    grid = _parse_grid(payload)
    pack = _resolve_pack_for_bom(payload, grid)
    lf = run_load_flow(grid, rules=_rules_for(payload, grid))
    if not lf.converged:
        raise HTTPException(status_code=400, detail={"errors": lf.messages})
    branch_currents: dict[str, dict[str, float]] = {}
    for line_id, row in (lf.model_dump().get("lines") or {}).items():
        p = abs(row.get("p_from_mw") or 0.0)
        q = abs(row.get("q_from_mvar") or 0.0)
        denom = (p * p + q * q) ** 0.5
        branch_currents[line_id] = {
            "current_a": (row.get("i_ka") or 0.0) * 1000.0,
            "cos_phi": p / denom if denom > 0 else 0.95,
        }
    fault_currents_a = payload.get("fault_currents_a")
    if not fault_currents_a:
        sc = run_short_circuit(
            grid,
            fault="3ph",
            case=payload.get("case", "max"),
            standard=payload.get("standard"),
        )
        if not sc.converged:
            raise HTTPException(status_code=400, detail={"errors": sc.messages})
        fault_currents_a = {
            bus_id: row.ikss_ka * 1000.0 for bus_id, row in (sc.short_circuit or {}).items()
        }
    report = size_cables(
        grid,
        pack.catalog,
        branch_currents,
        {str(k): float(v) for k, v in dict(fault_currents_a).items()},
        max_drop_percent=float(payload.get("max_drop_percent", 2.5)),
        clearing_s=float(payload.get("fault_clearing_s", payload.get("clearing_s", 1.0))),
    )
    report["pack_id"] = pack.id
    return report


@app.post("/report/duty")
def duty_table(payload: dict) -> dict:
    """Breaker duty table from a short-circuit run."""
    grid = _parse_grid(payload)
    sc = run_short_circuit(
        grid,
        fault=payload.get("fault", "3ph"),
        case=payload.get("case", "max"),
        standard=payload.get("standard"),
    )
    if not sc.converged:
        raise HTTPException(status_code=400, detail={"errors": sc.messages})
    rows = breaker_duty_table(
        grid, sc, margin_percent=float(payload.get("margin_percent", 10.0))
    )
    return {"rows": rows, "solver": sc.solver}


@app.post("/grid/scale")
def scale(payload: dict) -> dict:
    """Return a scaled copy of the grid (load/generation factors)."""
    grid = _parse_grid(payload)
    try:
        scaled = scale_grid(
            grid,
            load_factor=float(payload.get("load_factor", 1.0)),
            generation_factor=(
                float(payload["generation_factor"])
                if payload.get("generation_factor") is not None else None
            ),
            bus_ids=payload.get("bus_ids"),
            element_ids=payload.get("element_ids"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return scaled.model_dump(mode="json")


@app.post("/grid/areas")
def areas(payload: dict) -> dict:
    """Per-area load/generation/element totals (area = explicit bus list)."""
    grid = _parse_grid(payload)
    lf = run_load_flow(grid, rules=_rules_for(payload, grid))
    try:
        return area_summary(grid, lf, payload.get("areas") or {})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/grid/compare")
def compare(payload: dict) -> dict:
    """Element-by-element diff of two grids (layout excluded by default)."""
    grid_a = _parse_grid(payload)
    other = payload.get("other_grid")
    if other is None:
        raise HTTPException(status_code=400, detail="other_grid is required")
    try:
        grid_b = VoltGrid.model_validate(other)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail={"errors": exc.errors()}) from exc
    return compare_grids(
        grid_a, grid_b,
        ignore_layout=bool(payload.get("ignore_layout", True)),
    )


@app.post("/import/raw")
def import_raw(payload: dict) -> dict:
    """Import a PSS/E RAW case (subset) and auto-layout the diagram."""
    text = payload.get("text")
    if not text:
        raise HTTPException(status_code=400, detail="text (RAW content) is required")
    grid, report = parse_raw_text(text)
    apply_layout(grid, auto_layout(grid))
    return {
        "grid": grid.model_dump(mode="json"),
        "warnings": report.get("warnings", []),
        "skipped_sections": {str(k): v for k, v in report.get("skipped_sections", {}).items()},
    }


@app.post("/sld/export-pdf")
def export_sld_pdf(payload: dict) -> Response:
    """Vector SLD export as PDF (theme-aware; optional load-flow overlays, C4)."""
    from voltengine.reporting.sld_pdf import render_sld_pdf

    grid = _parse_grid(payload)
    try:
        data = render_sld_pdf(
            grid,
            theme=str(payload.get("theme", "light")),
            overlay=bool(payload.get("overlay")),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="voltengine-sld.pdf"'},
    )


@app.post("/results/export-xlsx")
def export_xlsx(payload: dict) -> Response:
    """Run studies and return results as an .xlsx workbook download."""
    import tempfile
    from pathlib import Path as _Path

    grid = _parse_grid(payload)
    rules = _rules_for(payload, grid)
    wanted = payload.get("studies") or ["load_flow", "short_circuit"]
    results: dict[str, Any] = {}
    if "load_flow" in wanted:
        results["load_flow"] = run_load_flow(grid, rules=rules)
    if "short_circuit" in wanted:
        results["short_circuit"] = run_short_circuit(
            grid, rules=rules,
            fault=payload.get("fault", "3ph"),
            case=payload.get("case", "max"),
            standard=payload.get("standard"),
        )
    tmp = tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False)
    tmp.close()
    try:
        export_results_xlsx(grid, results, tmp.name)
        data = _Path(tmp.name).read_bytes()
    finally:
        _Path(tmp.name).unlink(missing_ok=True)
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="voltengine-results.xlsx"'},
    )


@app.get("/benchmarks/{name}")
def benchmark(name: str) -> dict:
    return load_benchmark(name).model_dump(mode="json")


# --- Project-folder Git versioning ---------------------------------------
# The sidecar is a local-only tool (127.0.0.1); ``folder`` is the directory
# of the project file the user opened/saved from the desktop dialog, i.e.
# the same trust boundary as the file Open/Save flow. Nothing here runs on
# a schedule or touches the network.


def _git_error(exc: Exception) -> HTTPException:
    if isinstance(exc, (GitUnavailableError, NotARepoError)):
        status = 409
    elif isinstance(exc, NotADirectoryError):
        status = 404
    else:
        status = 400
    return HTTPException(status_code=status, detail=str(exc))


@app.post("/project/git-init")
def git_init(payload: dict) -> dict:
    folder = payload.get("folder")
    if not folder:
        raise HTTPException(status_code=400, detail="folder is required")
    try:
        return init_repo(folder)
    except (RuntimeError, NotADirectoryError) as exc:
        raise _git_error(exc) from exc


@app.get("/project/git-status")
def git_status(folder: str) -> dict:
    try:
        return repo_status(folder)
    except (RuntimeError, NotADirectoryError) as exc:
        raise _git_error(exc) from exc


@app.post("/project/git-commit")
def git_commit(payload: dict) -> dict:
    folder = payload.get("folder")
    if not folder:
        raise HTTPException(status_code=400, detail="folder is required")
    try:
        return commit_snapshot(folder, payload.get("message") or "VoltEngine snapshot")
    except (RuntimeError, NotADirectoryError) as exc:
        raise _git_error(exc) from exc


@app.get("/project/git-log")
def git_log(folder: str, limit: int = 20) -> list[dict]:
    try:
        return log_entries(folder, limit)
    except (RuntimeError, NotADirectoryError) as exc:
        raise _git_error(exc) from exc


@app.get("/project/git-branches")
def git_branches(folder: str) -> dict:
    try:
        return list_branches(folder)
    except (RuntimeError, NotADirectoryError) as exc:
        raise _git_error(exc) from exc


@app.post("/project/git-branch/create")
def git_branch_create(payload: dict) -> dict:
    folder = payload.get("folder")
    if not folder or not payload.get("name"):
        raise HTTPException(status_code=400, detail="folder and name are required")
    try:
        return create_branch(folder, payload["name"])
    except (RuntimeError, NotADirectoryError) as exc:
        raise _git_error(exc) from exc


@app.post("/project/git-branch/checkout")
def git_branch_checkout(payload: dict) -> dict:
    folder = payload.get("folder")
    if not folder or not payload.get("branch"):
        raise HTTPException(status_code=400, detail="folder and branch are required")
    try:
        return checkout_branch(folder, payload["branch"], force=bool(payload.get("force")))
    except (RuntimeError, NotADirectoryError) as exc:
        raise _git_error(exc) from exc


@app.post("/project/grid-diff")
def grid_diff(payload: dict) -> dict:
    old = payload.get("old")
    new = payload.get("new")
    if not isinstance(old, dict) or not isinstance(new, dict):
        raise HTTPException(status_code=400, detail="old and new grid objects are required")
    return diff_grids(old, new)


@app.get("/project/git-diff")
def project_git_diff(folder: str, ref: str = "HEAD") -> dict:
    try:
        return diff_against_ref(folder, ref)
    except (RuntimeError, NotADirectoryError, ValueError) as exc:
        raise _git_error(exc) from exc


# --- .volt project directory + pack lifecycle (B1/B2/B4) -------------------


def _project_error(exc: Exception) -> HTTPException:
    if isinstance(exc, ProjectError):
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, PackInstallError):
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, ValidationError):
        return HTTPException(status_code=422, detail=str(exc))
    if isinstance(exc, FileNotFoundError):
        return HTTPException(status_code=404, detail=str(exc))
    return HTTPException(status_code=400, detail=str(exc))


@app.post("/project/init")
def project_init(payload: dict) -> dict:
    folder = payload.get("folder")
    if not folder:
        raise HTTPException(status_code=400, detail="folder is required")
    try:
        return init_project(folder, name=payload.get("name"), pack_id=payload.get("pack_id"))
    except (ProjectError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.get("/project/summary")
def project_summary_endpoint(folder: str) -> dict:
    try:
        return project_summary(folder)
    except (ProjectError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.get("/project/search")
def project_search_endpoint(folder: str, query: str, limit: int = 50) -> dict:
    try:
        return search_project(folder, query, limit)
    except (ProjectError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.post("/project/scenario/save")
def project_scenario_save(payload: dict) -> dict:
    folder = payload.get("folder")
    scenario_id = payload.get("scenario_id")
    grid = payload.get("grid")
    if not folder or not scenario_id or grid is None:
        raise HTTPException(status_code=400, detail="folder, scenario_id and grid are required")
    try:
        return save_scenario(folder, scenario_id, grid, name=payload.get("name"))
    except (ProjectError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.get("/project/scenario")
def project_scenario_get(folder: str, scenario_id: str) -> dict:
    try:
        return load_scenario(folder, scenario_id)
    except (ProjectError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.post("/project/scenario/active")
def project_scenario_active(payload: dict) -> dict:
    folder = payload.get("folder")
    scenario_id = payload.get("scenario_id")
    if not folder or not scenario_id:
        raise HTTPException(status_code=400, detail="folder and scenario_id are required")
    try:
        return set_active_scenario(folder, scenario_id)
    except (ProjectError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.post("/project/scenario/delete")
def project_scenario_delete(payload: dict) -> dict:
    folder = payload.get("folder")
    scenario_id = payload.get("scenario_id")
    if not folder or not scenario_id:
        raise HTTPException(status_code=400, detail="folder and scenario_id are required")
    try:
        return delete_scenario(folder, scenario_id)
    except (ProjectError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.post("/project/pack/pin")
def project_pack_pin(payload: dict) -> dict:
    folder = payload.get("folder")
    pack_id = payload.get("pack_id")
    if not folder or not pack_id:
        raise HTTPException(status_code=400, detail="folder and pack_id are required")
    try:
        return pin_pack(folder, pack_id, version=payload.get("version"), sha256=payload.get("sha256"))
    except (ProjectError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.post("/packs/install")
def packs_install(payload: dict) -> list[dict]:
    source = payload.get("source")
    if not source:
        raise HTTPException(status_code=400, detail="source is required")
    try:
        return install_pack(source, root=payload.get("root"), force=bool(payload.get("force")))
    except (PackInstallError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.post("/packs/rollback")
def packs_rollback(payload: dict) -> dict:
    pack_id = payload.get("pack_id")
    if not pack_id:
        raise HTTPException(status_code=400, detail="pack_id is required")
    try:
        return rollback_pack(pack_id, root=payload.get("root"))
    except (PackInstallError, OSError, ValidationError) as exc:
        raise _project_error(exc) from exc


@app.get("/packs/backups")
def packs_backups(pack_id: str, root: str | None = None) -> list[dict]:
    try:
        return list_backups(pack_id, root=root)
    except (PackInstallError, OSError) as exc:
        raise _project_error(exc) from exc


def main() -> None:
    """Launch the local API used by the desktop application."""
    import uvicorn

    uvicorn.run(
        "voltengine.api.app:app",
        host="127.0.0.1",
        port=int(os.environ.get("VOLTENGINE_PORT", "8765")),
    )


if __name__ == "__main__":
    main()
