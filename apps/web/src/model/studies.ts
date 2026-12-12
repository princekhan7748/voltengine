/** Advanced-study request builders and result summaries for the web UI.
 *
 * Each builder mirrors the FastAPI endpoint contract in
 * core/src/voltengine/api/app.py (Batch 1/2 wiring) so the UI, the REST
 * API and the MCP server all speak the same payload shapes.
 */

import type { Grid } from "./flow";

export type FaultType = "3ph" | "1ph" | "2ph";
export type FaultCase = "max" | "min";

export type StudyActionId =
  | "check_model"
  | "run_contingency"
  | "run_time_series"
  | "run_opf"
  | "dc_load_flow"
  | "flow_sensitivities"
  | "voltage_sensitivities"
  | "pv_curve"
  | "qv_curve"
  | "run_dynamics"
  | "harmonic_scan"
  | "motor_starting"
  | "arc_flash"
  | "breaker_duty"
  | "cable_sizing"
  | "areas"
  | "scale_loads"
  | "line_constants"
  | "opendss_lf"
  | "dynamics_andes"
  | "ieee519"
  | "pypsa_der"
  | "hosting_capacity"
  | "scopf"
  | "explain";

export type StudyAction = { id: StudyActionId; label: string; description: string };

export const STUDY_ACTIONS: StudyAction[] = [
  { id: "check_model", label: "Model check", description: "Islands, dangling refs, bad parameters (PSS/E CHECK)" },
  { id: "run_contingency", label: "Contingency N-1", description: "Single-element outages vs the base case" },
  { id: "run_time_series", label: "Time series", description: "Load flow at 1.0× / 1.5× / 2.0× load snapshots" },
  { id: "run_opf", label: "OPF dispatch", description: "Cost-minimised generation dispatch" },
  { id: "dc_load_flow", label: "DC load flow", description: "Lossless DC angles + branch flows (slack ref)" },
  { id: "flow_sensitivities", label: "Flow sensitivities (PTDF)", description: "Branch-flow PTDF matrix vs bus injections" },
  { id: "voltage_sensitivities", label: "Voltage sensitivities", description: "dV/dP and dV/dQ at injection buses" },
  { id: "pv_curve", label: "PV curve", description: "Load scaling to voltage collapse (nose point)" },
  { id: "qv_curve", label: "QV curve", description: "Bus voltage vs capacitive injection at the target bus" },
  { id: "run_dynamics", label: "Dynamics", description: "Classical swing-equation transient stability (1 s)" },
  { id: "harmonic_scan", label: "Harmonic scan", description: "Illustrative 5th/7th injections at the target bus → THD" },
  { id: "motor_starting", label: "Motor starting", description: "Starting voltage dip for a motor at the target bus" },
  { id: "arc_flash", label: "Arc flash", description: "IEEE 1584-2018 incident energy + boundary per bus" },
  { id: "breaker_duty", label: "Breaker duty", description: "Switch fault duty vs breaker ratings" },
  { id: "cable_sizing", label: "Auto-size cables", description: "Next cable size for ampacity, voltage drop + SC withstand" },
  { id: "areas", label: "Area summary", description: "Load/generation totals for the whole grid as one area" },
  { id: "scale_loads", label: "Scale loads ×1.5", description: "Replace the grid with loads scaled by 1.5 (undoable)" },
  { id: "line_constants", label: "Line constants", description: "Per-km R/X/C from overhead geometry or coaxial cable geometry" },
  { id: "opendss_lf", label: "OpenDSS unbalanced LF", description: "Three-phase unbalanced load flow (OpenDSS)" },
  { id: "dynamics_andes", label: "ANDES stability", description: "ANDES RMS transient stability for a fault at the target bus" },
  { id: "ieee519", label: "IEEE 519 check", description: "Harmonic-current limits at the target bus from Isc/IL (default 5th/7th/11th)" },
  { id: "pypsa_der", label: "DER/BESS dispatch (8760 h)", description: "PyPSA hourly DER + storage dispatch optimisation over a full year (synthesised profiles)" },
  { id: "hosting_capacity", label: "PV hosting capacity", description: "Additional PV (MW) the target bus can host before overload/curtailment (168 h representative week)" },
  { id: "scopf", label: "SCOPF (N-1 secure OPF)", description: "Base OPF + N-1 screening + corrective redispatch until secure (heuristic loop)" },
  { id: "explain", label: "Explain issues", description: "Rule-based explanation of violations and non-convergence (English; Bangla via API)" },
];

export type LineConstantsForm = {
  kind: "overhead" | "cable";
  frequency_hz: number;
  positions: number[][];
  conductor_radius_m: number | null;
  gmr_m: number | null;
  resistance_ohm_per_km: number | null;
  conductor_area_mm2: number | null;
  insulation_thickness_m: number | null;
  relative_permittivity: number;
  resistance_ohm_per_km_at_reference: number | null;
  temperature_c: number;
  reference_temperature_c: number;
  temp_coefficient_per_c: number;
  earth_resistivity_ohm_m: number | null;
};

export const LINE_CONSTANT_PRESETS: Record<"overhead" | "cable", LineConstantsForm> = {
  overhead: {
    kind: "overhead",
    frequency_hz: 50,
    positions: [[-20, 0], [0, 20], [20, 0]],
    conductor_radius_m: 0.014,
    gmr_m: 0.0056,
    resistance_ohm_per_km: 0.19,
    conductor_area_mm2: null,
    insulation_thickness_m: null,
    relative_permittivity: 2.3,
    resistance_ohm_per_km_at_reference: null,
    temperature_c: 20,
    reference_temperature_c: 20,
    temp_coefficient_per_c: 0.00393,
    earth_resistivity_ohm_m: 100,
  },
  cable: {
    kind: "cable",
    frequency_hz: 50,
    positions: [],
    conductor_radius_m: null,
    gmr_m: null,
    resistance_ohm_per_km: null,
    conductor_area_mm2: 95,
    insulation_thickness_m: 0.0034,
    relative_permittivity: 2.3,
    resistance_ohm_per_km_at_reference: 0.25,
    temperature_c: 20,
    reference_temperature_c: 20,
    temp_coefficient_per_c: 0.00393,
    earth_resistivity_ohm_m: null,
  },
};

export function buildLineConstantsPayload(form: LineConstantsForm): Record<string, unknown> {
  if (form.kind === "overhead") {
    const body: Record<string, unknown> = {
      kind: "overhead",
      frequency_hz: form.frequency_hz,
      positions: form.positions,
      conductor_radius_m: form.conductor_radius_m,
      resistance_ohm_per_km: form.resistance_ohm_per_km,
      temperature_c: form.temperature_c,
      reference_temperature_c: form.reference_temperature_c,
      temp_coefficient_per_c: form.temp_coefficient_per_c,
    };
    if (form.gmr_m != null) body.gmr_m = form.gmr_m;
    if (form.earth_resistivity_ohm_m != null) body.earth_resistivity_ohm_m = form.earth_resistivity_ohm_m;
    return body;
  }
  return {
    kind: "cable",
    frequency_hz: form.frequency_hz,
    conductor_area_mm2: form.conductor_area_mm2,
    insulation_thickness_m: form.insulation_thickness_m,
    relative_permittivity: form.relative_permittivity,
    resistance_ohm_per_km_at_reference: form.resistance_ohm_per_km_at_reference,
    temperature_c: form.temperature_c,
    reference_temperature_c: form.reference_temperature_c,
    temp_coefficient_per_c: form.temp_coefficient_per_c,
  };
}

export type StudyOptions = {
  fault: FaultType;
  faultCase: FaultCase;
  targetBusId?: string;
  motorKva?: number;
  loadFactor?: number;
  lineConstants?: LineConstantsForm;
};

export type StudyRequest = { endpoint: string; body: Record<string, unknown> };

export function buildStudyRequest(
  action: StudyActionId,
  grid: Grid,
  packId: string,
  options: StudyOptions,
): StudyRequest {
  const targetBusId = options.targetBusId ?? grid.buses?.[grid.buses.length - 1]?.id ?? "";
  const motorKva = options.motorKva ?? 100;
  switch (action) {
    case "check_model":
      return { endpoint: "/checks/model", body: { grid } };
    case "run_contingency":
      return { endpoint: "/studies/contingency", body: { grid, pack_id: packId } };
    case "run_time_series":
      return {
        endpoint: "/studies/time-series",
        body: {
          grid,
          pack_id: packId,
          snapshots: [
            { label: "Base ×1.0", load_scale: 1.0 },
            { label: "Peak ×1.5", load_scale: 1.5 },
            { label: "Stress ×2.0", load_scale: 2.0 },
          ],
        },
      };
    case "run_opf":
      return { endpoint: "/studies/opf", body: { grid } };
    case "dc_load_flow":
      return { endpoint: "/studies/dc-load-flow", body: { grid } };
    case "flow_sensitivities":
      return { endpoint: "/studies/sensitivities/flow", body: { grid } };
    case "voltage_sensitivities":
      return { endpoint: "/studies/sensitivities/voltage", body: { grid } };
    case "pv_curve":
      return { endpoint: "/studies/pv-curve", body: { grid, pack_id: packId, step: 0.25, max_factor: 2.5 } };
    case "qv_curve":
      return {
        endpoint: "/studies/qv-curve",
        body: { grid, bus_id: targetBusId, q_mvar_points: [0, 0.1, 0.2, 0.3] },
      };
    case "run_dynamics":
      return { endpoint: "/studies/dynamics", body: { grid, t_end_s: 1.0 } };
    case "harmonic_scan":
      return {
        endpoint: "/checks/harmonics",
        body: { grid, injections: { [targetBusId]: { "5": 50, "7": 30 } } },
      };
    case "motor_starting":
      return {
        endpoint: "/checks/motor-start",
        body: {
          grid,
          bus_id: targetBusId,
          motor_kva: motorKva,
          fault: options.fault,
          case: options.faultCase,
        },
      };
    case "arc_flash":
      return { endpoint: "/checks/arc-flash", body: { grid, case: options.faultCase, edition: "2018", electrode_configuration: "VCB" } };
    case "breaker_duty":
      return {
        endpoint: "/report/duty",
        body: { grid, fault: options.fault, case: options.faultCase },
      };
    case "cable_sizing":
      return {
        endpoint: "/checks/cable-sizing",
        body: { grid, pack_id: packId, max_drop_percent: 2.5, fault_clearing_s: 1.0 },
      };
    case "areas":
      return {
        endpoint: "/grid/areas",
        body: { grid, pack_id: packId, areas: { "All buses": (grid.buses ?? []).map((bus) => bus.id) } },
      };
    case "scale_loads":
      return {
        endpoint: "/grid/scale",
        body: { grid, load_factor: options.loadFactor ?? 1.5 },
      };
    case "line_constants":
      return {
        endpoint: "/studies/line-constants",
        body: buildLineConstantsPayload(options.lineConstants ?? LINE_CONSTANT_PRESETS.overhead),
      };
    case "opendss_lf":
      return { endpoint: "/studies/opendss", body: { grid, phases: "ABC" } };
    case "dynamics_andes":
      return {
        endpoint: "/studies/dynamics-andes",
        body: {
          grid,
          events: [{ type: "fault", bus: targetBusId, t_on: 1.0, t_off: 1.15, z: 0.05 }],
          tf: 10.0,
          dt: 0.01,
        },
      };
    case "ieee519": {
      const results = rec(grid.results);
      const scStudy = rec(results.short_circuit);
      const scMap = rec(scStudy.short_circuit);
      const ikss = num(rec(scMap[targetBusId]).ikss_ka) ?? num(rec(scStudy[targetBusId]).ikss_ka);
      const iscKa = ikss != null && ikss > 0 ? ikss : 25;
      const busById = new Map((grid.buses ?? []).map((bus) => [bus.id, bus]));
      const targetBus = busById.get(targetBusId);
      const loadMwAt = (busId: string) =>
        (grid.loads ?? [])
          .filter((load) => load.bus === busId && (load as { in_service?: boolean }).in_service !== false)
          .reduce((sum, load) => sum + (num(load.p_mw) ?? 0) * (num(load.scaling) ?? 1), 0);
      const targetLoadMw = loadMwAt(targetBusId);
      const totalLoadMw = (grid.loads ?? [])
        .filter((load) => (load as { in_service?: boolean }).in_service !== false)
        .reduce((sum, load) => sum + (num(load.p_mw) ?? 0) * (num(load.scaling) ?? 1), 0);
      const vnKv = num(targetBus?.vn_kv) ?? num((grid.buses ?? [])[0]?.vn_kv);
      const ilSourceMw = targetLoadMw > 0 ? targetLoadMw : totalLoadMw;
      const ilKa =
        vnKv != null && vnKv > 0 && ilSourceMw > 0
          ? Math.max(ilSourceMw / (Math.sqrt(3) * vnKv * 0.9), 0.05)
          : 0.05;
      return {
        endpoint: "/studies/ieee519",
        body: {
          isc_ka: iscKa,
          il_ka: ilKa,
          harmonic_currents_pct: { "5": 4.0, "7": 2.5, "11": 1.5 },
        },
      };
    }
    case "pypsa_der":
      return { endpoint: "/studies/pypsa-der", body: { grid, hours: 8760 } };
    case "hosting_capacity":
      return { endpoint: "/studies/hosting-capacity", body: { grid, bus_id: targetBusId, hours: 168 } };
    case "scopf":
      return { endpoint: "/studies/scop-f", body: { grid, pack_id: packId } };
    case "explain":
      return { endpoint: "/checks/explain", body: { grid, pack_id: packId, lang: "en" } };
  }
}

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fmt(value: unknown, digits = 2): string {
  const n = num(value);
  return n == null ? "—" : n.toFixed(digits);
}

export function summarizeAnalysis(action: string, payload: unknown): string[] {
  const body = rec(payload);
  switch (action) {
    case "check_model": {
      const violations = Array.isArray(body.violations) ? body.violations : [];
      const lines = [`Model check: ${violations.length} violation(s).`];
      for (const v of violations.slice(0, 8)) {
        const item = rec(v);
        lines.push(`${String(item.severity ?? "info")} · ${String(item.element ?? "")} — ${String(item.message ?? "")}`);
      }
      return lines;
    }
    case "run_contingency": {
      const cases = Array.isArray(body.contingencies) ? body.contingencies : [];
      let worst = "";
      let isolated = 0;
      for (const c of cases) {
        const item = rec(c);
        const loading = num(item.max_loading_percent);
        if (loading != null && (worst === "" || loading > Number(worst.split(" ")[0]))) {
          worst = `${loading.toFixed(1)}% (${String(item.element_id ?? "?")})`;
        }
        if (Array.isArray(item.isolated_buses)) isolated += item.isolated_buses.length;
      }
      return [
        `${cases.length} outage case(s) evaluated.`,
        worst ? `Worst post-contingency loading: ${worst}.` : "No loading data returned.",
        `${isolated} isolated-bus instance(s) across cases.`,
      ];
    }
    case "run_time_series": {
      const steps = Array.isArray(body.steps) ? body.steps : [];
      return [
        `${steps.length} snapshot(s) solved; worst step index ${String(body.worst_step ?? "—")}.`,
        ...steps.map((s) => {
          const step = rec(s);
          return `${String(step.label ?? `step-${String(step.index ?? "?")}`)}: max loading ${fmt(step.max_loading_percent, 1)}%, min V ${fmt(step.min_vm_pu, 3)} p.u., ${String(step.violation_count ?? 0)} violation(s)`;
        }),
      ];
    }
    case "run_opf": {
      const dispatch = rec(body.dispatch_mw);
      const entries = Object.entries(dispatch).map(([id, mw]) => `${id} ${fmt(mw)} MW`);
      return [
        `OPF ${body.optimal ? "optimal" : "not optimal"} (converged: ${String(body.converged ?? "—")}).`,
        entries.length ? `Dispatch — ${entries.join(" · ")}` : "No dispatch returned.",
      ];
    }
    case "dc_load_flow": {
      const flows = Array.isArray(body.branch_flows) ? body.branch_flows : [];
      const notes = Array.isArray(body.notes) ? body.notes.map(String) : [];
      return [
        `DC load flow converged · slack ${String(body.slack_bus ?? "—")} · ${flows.length} branches`,
        ...notes.slice(0, 3),
      ];
    }
    case "flow_sensitivities": {
      const ptdf = rec(body.ptdf);
      const notes = Array.isArray(body.notes) ? body.notes.map(String) : [];
      return [
        `PTDF computed for ${Object.keys(ptdf).length} branches (slack ref ${String(body.slack_bus ?? "—")})`,
        ...notes.slice(0, 3),
      ];
    }
    case "voltage_sensitivities": {
      const dq = rec(body.dv_dq_pu_per_pu);
      const entries: string[] = [];
      for (const [bus, value] of Object.entries(dq)) {
        const inner = rec(value);
        const innerEntries = Object.entries(inner);
        if (innerEntries.length) {
          for (const [inj, v] of innerEntries.slice(0, 2)) entries.push(`${bus}/${inj} ${fmt(v, 4)}`);
        } else {
          entries.push(`${bus} ${fmt(value, 4)}`);
        }
        if (entries.length >= 3) break;
      }
      const injBuses = Array.isArray(body.injection_buses) ? body.injection_buses.map(String) : [];
      const notes = Array.isArray(body.notes) ? body.notes.map(String) : [];
      return [
        entries.length
          ? `dV/dQ at injection buses: ${entries.slice(0, 3).join(" · ")}${injBuses.length ? ` (injection buses: ${injBuses.join(", ")})` : ""}`
          : "dV/dQ at injection buses: no sensitivities returned.",
        ...notes.slice(0, 3),
      ];
    }
    case "pv_curve": {
      const points = Array.isArray(body.points) ? body.points.map(rec) : [];
      const converged = points.filter((p) => p.converged);
      const last = converged[converged.length - 1];
      return [
        `${points.length} point(s); last converged factor ${last ? fmt(last.factor) : "—"}.`,
        last ? `At nose approach: min V ${fmt(last.min_vm_pu, 3)} p.u., max loading ${fmt(last.max_loading_percent, 1)}%.` : "No converged points.",
      ];
    }
    case "qv_curve": {
      const points = Array.isArray(body.points) ? body.points.map(rec) : [];
      const first = points[0];
      const last = points[points.length - 1];
      return [
        `QV at ${String(body.bus ?? "target bus")}: ${points.length} point(s).`,
        first && last ? `V ${fmt(first.vm_pu, 3)} → ${fmt(last.vm_pu, 3)} p.u. as capacitive injection rises.` : "No points returned.",
      ];
    }
    case "run_dynamics": {
      const messages = Array.isArray(body.messages) ? body.messages.map(String) : [];
      return [
        `Transient stability: ${body.stable ? "STABLE" : "UNSTABLE / no machines"}.`,
        `Max rotor separation ${fmt(body.max_delta_separation_deg, 1)}°.`,
        ...messages.slice(0, 4),
      ];
    }
    case "harmonic_scan": {
      const buses = rec(body.buses);
      const entries = Object.entries(buses)
        .map(([id, v]) => ({ id, thd: num(rec(v).thd_voltage_percent) ?? -1 }))
        .sort((a, b) => b.thd - a.thd);
      const worst = entries[0];
      return [
        `${entries.length} bus(es) scanned for orders ${Array.isArray(body.orders) ? body.orders.join(", ") : "?"}.`,
        worst ? `Worst THD: ${worst.id} at ${fmt(worst.thd)}%.` : "No harmonic results.",
      ];
    }
    case "motor_starting":
      return [
        `Motor start dip ${fmt(body.dip_percent)}% at the target bus.`,
        `Voltage during start ${fmt(body.voltage_during_start_pu, 3)} p.u. · starting current ${fmt(body.motor_start_current_a, 0)} A.`,
      ];
    case "arc_flash": {
      const rows = Array.isArray(body.rows) ? body.rows.map(rec) : [];
      const worst = rows.reduce<Record<string, unknown> | null>((best, row) => {
        const energy = num(row.incident_energy_cal_cm2) ?? -1;
        const bestEnergy = best ? (num(best.incident_energy_cal_cm2) ?? -1) : -1;
        return energy > bestEnergy ? row : best;
      }, null);
      const is2018 = body.edition === "2018";
      return [
        is2018
          ? `${rows.length} bus(es) estimated (IEEE 1584-2018 model, VCB electrodes, Table 8 geometry defaults; average + reduced arcing-current cases).`
          : `${rows.length} bus(es) estimated (IEEE 1584-2002 screening model).`,
        worst
          ? `Highest incident energy: ${String(worst.bus_id ?? "?")} ${fmt(worst.incident_energy_cal_cm2)} cal/cm²${is2018 ? ` · boundary ${fmt(worst.arc_flash_boundary_mm, 0)} mm · PPE category ${String(worst.ppe_category ?? "—")} (governing: ${String(worst.governing_case ?? "average")})` : ""}.`
          : "No arc-flash rows.",
      ];
    }
    case "breaker_duty": {
      const rows = Array.isArray(body.rows) ? body.rows.map(rec) : [];
      const over = rows.filter((r) => r.ok === false || r.within_rating === false);
      return [
        `${rows.length} switch(es) checked (solver: ${String(body.solver ?? "—")}).`,
        over.length ? `${over.length} switch(es) exceed rating incl. margin — see table.` : "All switches within rating incl. margin.",
      ];
    }
    case "cable_sizing": {
      const rows = Array.isArray(body.rows) ? body.rows.map(rec) : [];
      const undersized = rows.filter((r) => r.status === "undersized");
      const lines = [
        `Cable sizing: ${rows.length} line(s) checked against ampacity, ${fmt(body.max_drop_percent)}% voltage drop and SC withstand (${fmt(body.clearing_s)} s clearing).`,
        undersized.length
          ? `${undersized.length} undersized — review proposals below and Apply (undo with Ctrl Z).`
          : "All lines satisfy ampacity, voltage-drop and SC-withstand criteria.",
      ];
      for (const row of undersized.slice(0, 6)) {
        const proposed = rec(row.proposed_cable);
        lines.push(
          `${String(row.line_id ?? "?")}: ${fmt(rec(row.current_cable).size_mm2, 0)} mm² → ${fmt(proposed.size_mm2, 0)} mm² (${String(proposed.catalog_ref ?? "custom")}) — ${(Array.isArray(row.reasons) ? row.reasons : []).join(" ")}`,
        );
      }
      return lines;
    }
    case "areas": {
      return Object.entries(body).map(([name, v]) => {
        const area = rec(v);
        return `${name}: load ${fmt(area.load_mw)} MW · generation ${fmt(area.generation_mw)} MW`;
      });
    }
    case "compare": {
      const summary = rec(body.summary);
      return [
        `Compare complete: ${fmt(summary.total_changed, 0)} changed element(s).`,
        `Added ${fmt(summary.total_added, 0)} · removed ${fmt(summary.total_removed, 0)} · modified ${fmt(summary.total_modified, 0)} (other vs current).`,
      ];
    }
    case "line_constants": {
      const kind = String(body.kind ?? "overhead");
      const lines: string[] = [];
      if (kind === "overhead") {
        lines.push(`Overhead line constants: R1 ${fmt(body.r_ohm_per_km)} Ω/km · X1 ${fmt(body.x1_ohm_per_km)} Ω/km · C1 ${fmt(body.c1_nf_per_km)} nF/km · Z0 R0 ${fmt(body.r0_ohm_per_km)} Ω/km · X0 ${fmt(body.x0_ohm_per_km)} Ω/km · C0 ${fmt(body.c0_nf_per_km)} nF/km`);
      } else {
        lines.push(`Cable line constants: R1 ${fmt(body.r_ohm_per_km)} Ω/km · X1 ${fmt(body.x1_ohm_per_km)} Ω/km · C1 ${fmt(body.c1_nf_per_km)} nF/km · Z0 not modelled (coaxial cable)`);
      }
      const notes = Array.isArray(body.notes) ? body.notes.map(String) : [];
      return [...lines, ...notes.slice(0, 3)];
    }
    case "opendss_lf": {
      const busVoltages = rec(body.bus_voltages);
      const busEntries = Object.entries(busVoltages);
      const phaseRanges: string[] = [];
      for (const phase of ["A", "B", "C"]) {
        const values = busEntries
          .map(([, v]) => num(rec(rec(v).vm_pu)[phase]))
          .filter((v): v is number => v != null);
        if (values.length) {
          phaseRanges.push(
            `Phase ${phase} V min ${fmt(Math.min(...values), 3)} · max ${fmt(Math.max(...values), 3)} p.u.`,
          );
        }
      }
      const iterations = num(body.iterations);
      return [
        `OpenDSS unbalanced LF ${body.converged ? "converged" : "did not converge"} · slack ${String(body.slack_bus ?? "—")} · solver ${String(body.solver ?? "opendss")}${iterations != null ? ` · ${iterations} iteration(s)` : ""}.`,
        `Losses ${fmt(body.losses_kw)} kW · ${busEntries.length} bus(es) reported.`,
        ...(phaseRanges.length ? phaseRanges : ["No per-phase bus voltages returned."]),
      ];
    }
    case "dynamics_andes": {
      const known =
        body.stable != null || body.converged != null || body.max_angle_separation_deg != null;
      const messages = Array.isArray(body.messages) ? body.messages.map(String) : [];
      const loss = Array.isArray(body.loss_of_synchronism) ? body.loss_of_synchronism.map(String) : [];
      if (!known) {
        return [
          "ANDES stability completed — see table / JSON below.",
          ...messages.slice(0, 4),
        ];
      }
      return [
        `ANDES stability: ${body.stable ? "STABLE" : "UNSTABLE"} (converged: ${String(body.converged ?? "—")} · TDS: ${String(body.tds_converged ?? "—")} · solver ${String(body.solver ?? "andes")}).`,
        `Max angle separation ${fmt(body.max_angle_separation_deg, 1)}°.`,
        loss.length ? `Loss of synchronism: ${loss.join(", ")}.` : "No loss of synchronism.",
        ...messages.slice(0, 4),
      ];
    }
    case "ieee519": {
      const perOrder = rec(body.per_order);
      const orderLines = Object.entries(perOrder)
        .sort(([a], [b]) => Number(a) - Number(b))
        .slice(0, 5)
        .map(([order, v]) => {
          const entry = rec(v);
          return `Order ${order}: ${fmt(entry.actual_pct)}% (limit ${fmt(entry.limit_pct)}%) — ${entry.pass === false ? "FAIL" : "PASS"}`;
        });
      return [
        `IEEE 519: ${body.overall_pass ? "PASS" : "FAIL"} · Isc/IL ${fmt(body.isc_il_ratio, 1)} · TDD ${fmt(body.tdd_actual_pct)}% (limit ${fmt(body.tdd_limit_pct)}%).`,
        ...(orderLines.length ? orderLines : ["No per-order harmonic results returned."]),
      ];
    }
    case "pypsa_der": {
      const storage = rec(body.storage);
      const storageLines = Object.entries(storage).slice(0, 4).map(([id, v]) => {
        const entry = rec(v);
        return `${id}: charge ${fmt(entry.charge_mwh, 1)} MWh · discharge ${fmt(entry.discharge_mwh, 1)} MWh`;
      });
      const notes = Array.isArray(body.notes) ? body.notes.map(String) : [];
      return [
        `PyPSA DER dispatch ${body.optimal ? "optimal" : "not optimal"} over ${fmt(body.hours, 0)} h · objective ${fmt(body.objective_currency, 0)}.`,
        `Load ${fmt(body.load_mwh, 1)} MWh · renewable ${fmt(body.renewable_mwh, 1)} MWh · curtailed ${fmt(body.curtailed_mwh, 1)} MWh · peak loading ${fmt(body.peak_line_loading_percent, 1)}%.`,
        ...storageLines,
        ...notes.slice(0, 3),
      ];
    }
    case "hosting_capacity": {
      const notes = Array.isArray(body.notes) ? body.notes.map(String) : [];
      return [
        `Hosting capacity at ${String(body.bus_id ?? "target bus")}: ${fmt(body.hosting_mw, 3)} MW additional PV (existing ${fmt(body.existing_pv_mw, 3)} MW · ${fmt(body.hours, 0)} h horizon).`,
        body.binding_element ? `Binding element: ${String(body.binding_element)}.` : "No element at its limit in the final feasible solve.",
        ...notes.slice(0, 3),
      ];
    }
    case "scopf": {
      const dispatch = rec(body.dispatch_mw);
      const dispatchEntries = Object.entries(dispatch).map(([id, mw]) => `${id} ${fmt(mw)} MW`);
      const iterations = Array.isArray(body.iterations) ? body.iterations : [];
      const messages = Array.isArray(body.messages) ? body.messages.map(String) : [];
      return [
        `SCOPF: ${body.secure ? "SECURE" : "not secure"} after ${iterations.length} corrective iteration(s).`,
        dispatchEntries.length ? `Dispatch — ${dispatchEntries.join(" · ")}` : "No dispatch returned.",
        ...messages.slice(0, 3),
      ];
    }
    case "explain": {
      const explanations = Array.isArray(body.explanations) ? body.explanations.map(rec) : [];
      const lines = explanations.slice(0, 6).map((entry) =>
        `${String(entry.severity ?? "info").toUpperCase()} · ${String(entry.title ?? entry.kind ?? "issue")}${entry.element ? ` (${String(entry.element)})` : ""}`);
      return [
        String(body.headline ?? "Explanation complete."),
        ...(lines.length ? lines : ["No issues found — the grid looks healthy."]),
      ];
    }
    case "dashboard": {
      const summary = Array.isArray(body.summary) ? body.summary.map(String) : [];
      if (summary.length) return summary;
      const counts = rec(body.counts);
      return [
        `Compliance dashboard: ${String(body.overall ?? "—").toUpperCase()} — ${fmt(counts.pass, 0)} pass · ${fmt(counts.fail, 0)} fail · ${fmt(counts.warning, 0)} warning · ${fmt(counts.not_evaluated, 0)} not evaluated.`,
      ];
    }
    default:
      return ["Completed — see table / JSON below."];
  }
}

export type AnalysisTable = { columns: string[]; rows: Record<string, unknown>[] };

function toRows(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value) && value.length > 0 && value.every((v) => rec(v) && typeof v === "object")) {
    return value.map(rec);
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 0 && entries.every(([, v]) => v && typeof v === "object")) {
      return entries.map(([id, v]) => ({ id, ...rec(v) }));
    }
  }
  return null;
}

/** Pick the first tabular array in a study payload for display. */
export function extractTable(payload: unknown): AnalysisTable | null {
  const body = rec(payload);
  for (const key of ["explanations", "checks", "rows", "contingencies", "steps", "points", "violations", "buses", "branch_flows", "ptdf", "dv_dq_pu_per_pu", "dv_dp_pu_per_pu", "per_order"]) {
    const rows = toRows(body[key]);
    if (!rows) continue;
    const columns: string[] = [];
    for (const row of rows.slice(0, 10)) {
      for (const col of Object.keys(row)) {
        if (!columns.includes(col) && columns.length < 8) columns.push(col);
      }
    }
    if (columns.length) return { columns, rows };
  }
  if (body.r_ohm_per_km != null || body.x1_ohm_per_km != null || body.c1_nf_per_km != null) {
    return {
      columns: ["kind", "r_ohm_per_km", "x1_ohm_per_km", "c1_nf_per_km", "r0_ohm_per_km", "x0_ohm_per_km", "c0_nf_per_km"],
      rows: [{
        kind: String(body.kind ?? ""),
        r_ohm_per_km: body.r_ohm_per_km,
        x1_ohm_per_km: body.x1_ohm_per_km,
        c1_nf_per_km: body.c1_nf_per_km,
        r0_ohm_per_km: body.r0_ohm_per_km,
        x0_ohm_per_km: body.x0_ohm_per_km,
        c0_nf_per_km: body.c0_nf_per_km,
      }],
    };
  }
  return null;
}
