import { ReactFlowProvider } from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  addAnnotation,
  addLine,
  deleteElement,
  nextId,
  setAnnotationText,
  type ElementKind,
  type Grid,
} from "./model/flow";
import { applyElkLayout, elkLayoutPositions } from "./model/elkLayout";
import type {
  Bus,
  CoordinationPair,
  ExternalGrid,
  Generator,
  Line,
  Load,
  Relay,
  Shunt,
  StaticGenerator,
  Storage,
  StudyResults,
  Switch,
  Transformer2W,
} from "./model/voltgrid";
import { SymbolIcon, SldCanvas } from "./diagram";
import {
  FALLBACK_PACKS,
  gitStatusLine,
  mergePackInfos,
  projectFolderOf,
  type PackInfo,
} from "./model/packs";
import {
  checkoutGitBranch,
  createGitBranch,
  deleteProjectScenario,
  fetchGitBranches,
  fetchGitDiff,
  fetchProjectSummary,
  initProject,
  installPack,
  loadProjectScenario,
  projectDirOf,
  rollbackPack,
  saveProjectScenario,
  scenarioSlug,
  searchProject,
  setActiveScenario,
  type GitBranches,
  type GitDiff,
  type ProjectSearchMatch,
  type ProjectSearchResult,
  type ProjectSummary,
} from "./model/project";
import { MCP_TOOLS, type McpToolAction } from "./model/tools";
import {
  curveDomains,
  curvePath,
  RELAY_CURVES,
  TCC_PLOT_COLORS,
  type TccReport,
} from "./model/tcc";
import { applyCableProposal, type CableSizingReport } from "./model/cable";
import { buildSldSvg, svgToPngBlob } from "./model/sldExport";
import {
  buildStudyRequest,
  extractTable,
  LINE_CONSTANT_PRESETS,
  STUDY_ACTIONS,
  summarizeAnalysis,
  type FaultCase,
  type FaultType,
  type LineConstantsForm,
  type StudyActionId,
} from "./model/studies";
import {
  formatWindowTitle,
  getApiBase,
  getSidecarError,
  isTauri,
  onSidecarTerminated,
  onWindowMaximized,
  openGridFile,
  saveGridFile,
  setWindowTitle,
  windowClose,
  windowMinimize,
  windowToggleMaximize,
} from "./platform";
import { ErrorBoundary } from "./ErrorBoundary";
import { useEditor } from "./store";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/latin-800.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "@fontsource/jetbrains-mono/latin-700.css";
import "@xyflow/react/dist/style.css";
import "./style.css";

type GitStatus = {
  is_repo?: boolean;
  path?: string;
  branch?: string;
  commit_count?: number;
  dirty_files?: string[];
};

function formatDiffValue(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

// Optional API token (H10): when the solver runs with VOLTENGINE_API_TOKEN
// set, attach it to every fetch. Token lives in localStorage only.
const API_TOKEN_KEY = "voltengine-api-token";
const nativeFetch = window.fetch.bind(window);
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const token = window.localStorage.getItem(API_TOKEN_KEY);
  if (!token) return nativeFetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set("X-VoltEngine-Token", token);
  return nativeFetch(input, { ...init, headers });
};

function downloadTextFile(fileName: string, text: string, mime: string) {
  downloadBlob(new Blob([text], { type: mime }), fileName);
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

const palette: Array<{ kind: ElementKind; label: string }> = [
  { kind: "bus", label: "Busbar" },
  { kind: "external_grid", label: "External Grid" },
  { kind: "transformer", label: "Transformer" },
  { kind: "line", label: "Cable / Line" },
  { kind: "load", label: "Load" },
  { kind: "pv", label: "Solar PV" },
  { kind: "generator", label: "Generator" },
  { kind: "storage", label: "Battery BESS" },
  { kind: "shunt", label: "Capacitor bank" },
  { kind: "switch", label: "Circuit breaker" },
];
const benchmarks = ["ieee9", "ieee14", "ieee30", "ieee33bw"] as const;

type Element =
  | Bus
  | ExternalGrid
  | Transformer2W
  | Line
  | Load
  | StaticGenerator
  | Generator
  | Storage
  | Shunt
  | Switch;
type PropertySpec = { key: string; label: string; value: unknown; unit?: string };
type ResultRow = { id: string; type: string; values: string[] };
type AnalysisResult = { title: string; action: string; payload: unknown; summary: string[] };

function formatCell(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(3);
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function errorDetail(payload: unknown, fallback: string): string {
  const detail = (payload as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (detail != null) return JSON.stringify(detail);
  return fallback;
}

function lineConstantNumberField(label: string, value: number | null, onChange: (next: number | null) => void) {
  return (
    <label className="study-field">
      <span>{label}</span>
      <input type="number" step="any" value={value ?? ""} onChange={(event) => {
        const raw = event.target.value;
        onChange(raw === "" ? null : Number(raw));
      }} />
    </label>
  );
}

function records(grid: Grid, kind: ElementKind): Element[] {
  switch (kind) {
    case "bus": return grid.buses ?? [];
    case "external_grid": return grid.external_grids ?? [];
    case "transformer": return grid.transformers ?? [];
    case "line": return grid.lines ?? [];
    case "load": return grid.loads ?? [];
    case "pv": return grid.static_generators ?? [];
    case "generator": return grid.generators ?? [];
    case "storage": return grid.storages ?? [];
    case "shunt": return grid.shunts ?? [];
    case "switch": return grid.switches ?? [];
  }
}

function elementName(element: Element): string {
  return ("name" in element && element.name) || element.id;
}

function objectRecord(element: Element): Record<string, unknown> {
  return element as unknown as Record<string, unknown>;
}

function specsFor(kind: ElementKind, element: Element): PropertySpec[] {
  const value = objectRecord(element);
  const fields: Record<ElementKind, Array<[string, string, string?]>> = {
    bus: [["name", "Name"], ["vn_kv", "Nominal voltage", "kV"]],
    external_grid: [["name", "Name"], ["bus", "Connected bus"], ["vm_pu", "Voltage", "p.u."], ["s_sc_max_mva", "Short-circuit power", "MVA"], ["rx_max", "R/X ratio"]],
    transformer: [["name", "Name"], ["hv_bus", "HV bus"], ["lv_bus", "LV bus"], ["sn_mva", "Rated power", "MVA"], ["vk_percent", "Short-circuit voltage", "%"], ["vkr_percent", "Resistive voltage", "%"]],
    line: [["name", "Name"], ["from_bus", "From bus"], ["to_bus", "To bus"], ["length_km", "Length", "km"], ["r_ohm_per_km", "Resistance", "Ω/km"], ["x_ohm_per_km", "Reactance", "Ω/km"], ["max_i_ka", "Rated current", "kA"]],
    load: [["name", "Name"], ["bus", "Connected bus"], ["p_mw", "Active power", "MW"], ["q_mvar", "Reactive power", "Mvar"]],
    pv: [["name", "Name"], ["bus", "Connected bus"], ["p_mw", "Active power", "MW"], ["q_mvar", "Reactive power", "Mvar"], ["sn_mva", "Rated power", "MVA"]],
    generator: [["name", "Name"], ["bus", "Connected bus"], ["p_mw", "Active power", "MW"], ["sn_mva", "Rated power", "MVA"], ["vm_pu", "Voltage setpoint", "p.u."]],
    storage: [["name", "Name"], ["bus", "Connected bus"], ["p_mw", "Active power", "MW"], ["max_e_mwh", "Energy capacity", "MWh"], ["soc_percent", "State of charge", "%"]],
    shunt: [["name", "Name"], ["bus", "Connected bus"], ["q_mvar", "Reactive power", "Mvar"], ["p_mw", "Active power", "MW"]],
    switch: [["name", "Name"], ["bus", "Connected bus"], ["element", "Element"], ["closed", "Closed"], ["rated_breaking_ka", "Breaking rating", "kA"], ["rated_making_ka", "Making rating", "kA"]],
  };
  return fields[kind].map(([key, label, unit]) => ({
    key,
    label,
    value: value[key] ?? "",
    unit,
  }));
}

function patchItem<T extends { id: string }>(items: T[] | undefined, id: string, patch: Partial<T>): T[] {
  return (items ?? []).map((item) => item.id === id ? { ...item, ...patch } : item);
}

function updateProperty(grid: Grid, kind: ElementKind, id: string, field: string, rawValue: string): Grid {
  const numberValue = rawValue === "" ? undefined : Number(rawValue);
  switch (kind) {
    case "bus":
      if (field === "name") return { ...grid, buses: patchItem(grid.buses, id, { name: rawValue }) };
      if (field === "vn_kv" && numberValue !== undefined) return { ...grid, buses: patchItem(grid.buses, id, { vn_kv: numberValue }) };
      break;
    case "external_grid":
      if (field === "name") return { ...grid, external_grids: patchItem(grid.external_grids, id, { name: rawValue }) };
      if (field === "bus") return { ...grid, external_grids: patchItem(grid.external_grids, id, { bus: rawValue }) };
      if (field === "vm_pu" && numberValue !== undefined) return { ...grid, external_grids: patchItem(grid.external_grids, id, { vm_pu: numberValue }) };
      if (field === "s_sc_max_mva" && numberValue !== undefined) return { ...grid, external_grids: patchItem(grid.external_grids, id, { s_sc_max_mva: numberValue }) };
      if (field === "rx_max" && numberValue !== undefined) return { ...grid, external_grids: patchItem(grid.external_grids, id, { rx_max: numberValue }) };
      break;
    case "transformer":
      if (field === "name") return { ...grid, transformers: patchItem(grid.transformers, id, { name: rawValue }) };
      if (field === "hv_bus") return { ...grid, transformers: patchItem(grid.transformers, id, { hv_bus: rawValue }) };
      if (field === "lv_bus") return { ...grid, transformers: patchItem(grid.transformers, id, { lv_bus: rawValue }) };
      if (field === "sn_mva" && numberValue !== undefined) return { ...grid, transformers: patchItem(grid.transformers, id, { sn_mva: numberValue }) };
      if (field === "vk_percent" && numberValue !== undefined) return { ...grid, transformers: patchItem(grid.transformers, id, { vk_percent: numberValue }) };
      if (field === "vkr_percent" && numberValue !== undefined) return { ...grid, transformers: patchItem(grid.transformers, id, { vkr_percent: numberValue }) };
      break;
    case "line":
      if (field === "name") return { ...grid, lines: patchItem(grid.lines, id, { name: rawValue }) };
      if (field === "from_bus") return { ...grid, lines: patchItem(grid.lines, id, { from_bus: rawValue }) };
      if (field === "to_bus") return { ...grid, lines: patchItem(grid.lines, id, { to_bus: rawValue }) };
      if (numberValue !== undefined) {
        if (field === "length_km") return { ...grid, lines: patchItem(grid.lines, id, { length_km: numberValue }) };
        if (field === "r_ohm_per_km") return { ...grid, lines: patchItem(grid.lines, id, { r_ohm_per_km: numberValue }) };
        if (field === "x_ohm_per_km") return { ...grid, lines: patchItem(grid.lines, id, { x_ohm_per_km: numberValue }) };
        if (field === "max_i_ka") return { ...grid, lines: patchItem(grid.lines, id, { max_i_ka: numberValue }) };
      }
      break;
    case "load":
      if (field === "name") return { ...grid, loads: patchItem(grid.loads, id, { name: rawValue }) };
      if (field === "bus") return { ...grid, loads: patchItem(grid.loads, id, { bus: rawValue }) };
      if (numberValue !== undefined) {
        if (field === "p_mw") return { ...grid, loads: patchItem(grid.loads, id, { p_mw: numberValue }) };
        if (field === "q_mvar") return { ...grid, loads: patchItem(grid.loads, id, { q_mvar: numberValue }) };
      }
      break;
    case "pv":
      if (field === "name") return { ...grid, static_generators: patchItem(grid.static_generators, id, { name: rawValue }) };
      if (field === "bus") return { ...grid, static_generators: patchItem(grid.static_generators, id, { bus: rawValue }) };
      if (numberValue !== undefined) {
        if (field === "p_mw") return { ...grid, static_generators: patchItem(grid.static_generators, id, { p_mw: numberValue }) };
        if (field === "q_mvar") return { ...grid, static_generators: patchItem(grid.static_generators, id, { q_mvar: numberValue }) };
        if (field === "sn_mva") return { ...grid, static_generators: patchItem(grid.static_generators, id, { sn_mva: numberValue }) };
      }
      break;
    case "generator":
      if (field === "name") return { ...grid, generators: patchItem(grid.generators, id, { name: rawValue }) };
      if (field === "bus") return { ...grid, generators: patchItem(grid.generators, id, { bus: rawValue }) };
      if (numberValue !== undefined) {
        if (field === "p_mw") return { ...grid, generators: patchItem(grid.generators, id, { p_mw: numberValue }) };
        if (field === "sn_mva") return { ...grid, generators: patchItem(grid.generators, id, { sn_mva: numberValue }) };
        if (field === "vm_pu") return { ...grid, generators: patchItem(grid.generators, id, { vm_pu: numberValue }) };
      }
      break;
    case "storage":
      if (field === "name") return { ...grid, storages: patchItem(grid.storages, id, { name: rawValue }) };
      if (field === "bus") return { ...grid, storages: patchItem(grid.storages, id, { bus: rawValue }) };
      if (numberValue !== undefined) {
        if (field === "p_mw") return { ...grid, storages: patchItem(grid.storages, id, { p_mw: numberValue }) };
        if (field === "max_e_mwh") return { ...grid, storages: patchItem(grid.storages, id, { max_e_mwh: numberValue }) };
        if (field === "soc_percent") return { ...grid, storages: patchItem(grid.storages, id, { soc_percent: numberValue }) };
      }
      break;
    case "shunt":
      if (field === "name") return { ...grid, shunts: patchItem(grid.shunts, id, { name: rawValue }) };
      if (field === "bus") return { ...grid, shunts: patchItem(grid.shunts, id, { bus: rawValue }) };
      if (numberValue !== undefined) {
        if (field === "q_mvar") return { ...grid, shunts: patchItem(grid.shunts, id, { q_mvar: numberValue }) };
        if (field === "p_mw") return { ...grid, shunts: patchItem(grid.shunts, id, { p_mw: numberValue }) };
      }
      break;
    case "switch":
      if (field === "name") return { ...grid, switches: patchItem(grid.switches, id, { name: rawValue }) };
      if (field === "bus") return { ...grid, switches: patchItem(grid.switches, id, { bus: rawValue }) };
      if (field === "element") return { ...grid, switches: patchItem(grid.switches, id, { element: rawValue }) };
      if (field === "closed") return { ...grid, switches: patchItem(grid.switches, id, { closed: rawValue === "true" }) };
      if (numberValue !== undefined) {
        if (field === "rated_breaking_ka") return { ...grid, switches: patchItem(grid.switches, id, { rated_breaking_ka: numberValue }) };
        if (field === "rated_making_ka") return { ...grid, switches: patchItem(grid.switches, id, { rated_making_ka: numberValue }) };
      }
      break;
  }
  return grid;
}

function App() {
  const grid = useEditor((state) => state.grid);
  const results = useEditor((state) => state.results);
  const resultKind = useEditor((state) => state.resultKind);
  const selectedId = useEditor((state) => state.selectedId);
  const logs = useEditor((state) => state.logs);
  const updateGrid = useEditor((state) => state.updateGrid);
  const replaceGrid = useEditor((state) => state.replaceGrid);
  const markSaved = useEditor((state) => state.markSaved);
  const currentFilePath = useEditor((state) => state.currentFilePath);
  const currentFileName = useEditor((state) => state.currentFileName);
  const dirty = useEditor((state) => state.dirty);
  const setResult = useEditor((state) => state.setResult);
  const select = useEditor((state) => state.select);
  const log = useEditor((state) => state.log);
  const undo = useEditor((state) => state.undo);
  const redo = useEditor((state) => state.redo);
  const theme = useEditor((state) => state.theme);
  const setTheme = useEditor((state) => state.setTheme);
  const symbolStyle = useEditor((state) => state.symbolStyle);
  const setSymbolStyle = useEditor((state) => state.setSymbolStyle);
  const tabs = useEditor((state) => state.tabs);
  const activeTabId = useEditor((state) => state.activeTabId);
  const openTab = useEditor((state) => state.openTab);
  const switchTab = useEditor((state) => state.switchTab);
  const closeTab = useEditor((state) => state.closeTab);
  const [apiBase, setApiBase] = useState<string | null>(null);
  const [solverStatus, setSolverStatus] = useState<"starting" | "ready" | "offline">("starting");
  const [busy, setBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<"Results" | "Problems" | "Console" | "Studies" | "TCC" | "Data">("Results");
  const [commandOpen, setCommandOpen] = useState(false);
  const [sortKey, setSortKey] = useState("id");
  const [sortAscending, setSortAscending] = useState(true);
  const [packInfos, setPackInfos] = useState<PackInfo[]>(FALLBACK_PACKS);
  const [packsFromSolver, setPacksFromSolver] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  const [gitBranches, setGitBranches] = useState<GitBranches | null>(null);
  const [gitDiff, setGitDiff] = useState<GitDiff | null>(null);
  const [newBranchName, setNewBranchName] = useState("");
  const [selectedGitBranch, setSelectedGitBranch] = useState("");
  const [projectQuery, setProjectQuery] = useState("");
  const [projectSearch, setProjectSearch] = useState<ProjectSearchResult | null>(null);
  const [projectSummary, setProjectSummary] = useState<ProjectSummary | null>(null);
  const [projectBusy, setProjectBusy] = useState(false);
  const [newScenarioName, setNewScenarioName] = useState("");
  const [packSource, setPackSource] = useState("");
  const [packForce, setPackForce] = useState(false);
  const [faultType, setFaultType] = useState<FaultType>("3ph");
  const [faultCase, setFaultCase] = useState<FaultCase>("max");
  const [targetBusId, setTargetBusId] = useState("");
  const [motorKva, setMotorKva] = useState("100");
  const [lineConstants, setLineConstants] = useState<LineConstantsForm>(LINE_CONSTANT_PRESETS.overhead);
  const [bomCurrency, setBomCurrency] = useState("");
  const [ratePackDir, setRatePackDir] = useState("");
  const [rateItemId, setRateItemId] = useState("");
  const [rateMaterialCost, setRateMaterialCost] = useState("");
  const [rateInstallationCost, setRateInstallationCost] = useState("");
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogKind, setCatalogKind] = useState("");
  const [catalogHits, setCatalogHits] = useState<Record<string, unknown>[]>([]);
  const [libraryPath, setLibraryPath] = useState("");
  const [libraryKind, setLibraryKind] = useState("cables");
  const [tccReport, setTccReport] = useState<TccReport | null>(null);
  const [tccBusy, setTccBusy] = useState(false);
  const [relayBus, setRelayBus] = useState("");
  const [relayPickup, setRelayPickup] = useState("200");
  const [relayCt, setRelayCt] = useState("400");
  const [relayCurve, setRelayCurve] = useState("iec_standard_inverse");
  const [relayTms, setRelayTms] = useState("0.5");
  const [pairUpstream, setPairUpstream] = useState("");
  const [pairDownstream, setPairDownstream] = useState("");
  const [pairCti, setPairCti] = useState("0.3");
  const [modeTab, setModeTab] = useState<"home" | "sld" | "annotations">("sld");
  const [windowMaximized, setWindowMaximized] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const rawInput = useRef<HTMLInputElement>(null);
  const compareInput = useRef<HTMLInputElement>(null);
  const terminatedRef = useRef(false);

  const selected = useMemo(() => {
    if (!selectedId) return null;
    for (const kind of palette.map((item) => item.kind)) {
      const element = records(grid, kind).find((item) => item.id === selectedId);
      if (element) return { kind, element };
    }
    return null;
  }, [grid, selectedId]);
  const properties = selected ? specsFor(selected.kind, selected.element) : [];
  const busChoices = (grid.buses ?? []).map((bus) => bus.id);
  const selectedAnnotation = selectedId
    ? (grid.annotations ?? []).find((item) => item.id === selectedId) ?? null
    : null;
  const elapsedLabel = results?.elapsed_ms != null ? `${Math.round(results.elapsed_ms)} ms` : "—";
  const tccDomains = tccReport ? curveDomains(tccReport) : null;
  const annotationsMode = modeTab === "annotations";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void onWindowMaximized((maximized) => {
      if (!cancelled) setWindowMaximized(maximized);
    }).then((unsub) => {
      if (cancelled) unsub();
      else unlisten = unsub;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const closeDetails = useCallback((target: HTMLElement) => {
    target.closest("details")?.removeAttribute("open");
  }, []);

  const scrollToId = useCallback((id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const addNote = useCallback(() => {
    const id = nextId(grid, "note");
    updateGrid((model) => addAnnotation(model, undefined, "New note", id));
    setModeTab("annotations");
    select(id);
    log("info", `Annotation ${id} added — double-click it on the canvas to edit.`);
  }, [grid, log, select, updateGrid]);

  const resolveApiBase = useCallback(async () => {
    if (apiBase) return apiBase;
    const resolved = await getApiBase();
    setApiBase(resolved);
    return resolved;
  }, [apiBase]);

  const handleOpenedFile = useCallback(async (browserFile?: File) => {
    try {
      const opened = await openGridFile(browserFile);
      if (!opened) return;
      replaceGrid(opened.grid, { filePath: opened.filePath, fileName: opened.fileName });
      select(null);
      log("success", `${opened.fileName} opened.`);
    } catch (error) {
      log("error", `Could not open file: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [log, replaceGrid, select]);

  const triggerOpen = useCallback(() => {
    if (isTauri()) {
      void handleOpenedFile();
    } else {
      fileInput.current?.click();
    }
  }, [handleOpenedFile]);

  const save = useCallback(async (saveAs = false) => {
    try {
      const saved = await saveGridFile(grid, saveAs ? null : currentFilePath);
      if (!saved) return;
      markSaved(saved);
      log("success", `${saved.fileName} saved.`);
    } catch (error) {
      log("error", `Could not save file: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [currentFilePath, grid, log, markSaved]);

  const runStudy = useCallback(async (study: "load-flow" | "short-circuit") => {
    setBusy(true);
    log("info", `${study === "load-flow" ? "Load flow" : "Short circuit"} started.`);
    try {
      const base = await resolveApiBase();
      const body: Record<string, unknown> = { grid, pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id };
      if (study === "short-circuit") {
        body.fault = faultType;
        body.case = faultCase;
      }
      const response = await fetch(`${base}/studies/${study}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`Solver API returned HTTP ${response.status}`);
      const result = await response.json() as StudyResults;
      setSolverStatus("ready");
      setResult(result);
      log(result.converged ? "success" : "error", result.messages?.join(" ") || `${study} finished${result.converged ? "" : " without convergence"}.`);
      setActiveTab(result.violations?.length ? "Problems" : "Results");
    } catch (error) {
      setSolverStatus("offline");
      log("error", `Solver offline: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [faultCase, faultType, grid, log, resolveApiBase, setResult]);

  const refreshPacks = useCallback(async () => {
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/packs`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setPackInfos(mergePackInfos(await response.json()));
      setPacksFromSolver(true);
    } catch {
      setPackInfos(FALLBACK_PACKS);
      setPacksFromSolver(false);
    }
  }, [resolveApiBase]);

  useEffect(() => {
    if (solverStatus === "ready") void refreshPacks();
  }, [solverStatus, refreshPacks]);

  const applyPack = useCallback((pack: PackInfo) => {
    updateGrid((model) => ({
      ...model,
      standards_pack: { id: pack.id, version: pack.version ?? "1.0.0" },
      frequency_hz: (pack.frequency_hz as 50 | 60 | undefined) ?? model.frequency_hz,
    }));
    log("info", `Standards pack: ${pack.id}${pack.version ? ` v${pack.version}` : ""}.`);
  }, [log, updateGrid]);

  const projectFolder = useMemo(() => projectFolderOf(currentFilePath), [currentFilePath]);

  const refreshGitBranches = useCallback(async () => {
    if (!projectFolder) {
      setGitBranches(null);
      return;
    }
    try {
      const base = await resolveApiBase();
      const branches = await fetchGitBranches(base, projectFolder);
      setGitBranches(branches);
      setSelectedGitBranch(branches.current || branches.branches[0]?.name || "");
    } catch {
      setGitBranches(null);
    }
  }, [projectFolder, resolveApiBase]);

  const refreshGitStatus = useCallback(async () => {
    if (!projectFolder) {
      setGitStatus(null);
      setGitBranches(null);
      return;
    }
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/project/git-status?folder=${encodeURIComponent(projectFolder)}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setGitStatus(await response.json() as GitStatus);
    } catch {
      setGitStatus(null);
    }
    await refreshGitBranches();
  }, [projectFolder, refreshGitBranches, resolveApiBase]);

  useEffect(() => {
    void refreshGitStatus();
  }, [refreshGitStatus]);

  const gitInit = useCallback(async () => {
    if (!projectFolder) return;
    setGitBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/project/git-init`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder: projectFolder }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail ?? `HTTP ${response.status}`);
      setGitStatus(payload as GitStatus);
      log("success", `Git versioning initialised in ${projectFolder}.`);
      void refreshGitBranches();
    } catch (error) {
      log("error", `Git init failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setGitBusy(false);
    }
  }, [log, projectFolder, refreshGitBranches, resolveApiBase]);

  const gitCommit = useCallback(async () => {
    if (!projectFolder) return;
    setGitBusy(true);
    try {
      if (dirty) await save(false);
      const base = await resolveApiBase();
      const response = await fetch(`${base}/project/git-commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder: projectFolder, message: `VoltEngine snapshot — ${grid.name || grid.id}` }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail ?? `HTTP ${response.status}`);
      setGitStatus(payload as GitStatus);
      log("success", `Git snapshot committed (${String(payload.commit ?? "").slice(0, 8)}).`);
      void refreshGitBranches();
    } catch (error) {
      log("error", `Git commit failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setGitBusy(false);
    }
  }, [dirty, grid.id, grid.name, log, projectFolder, refreshGitBranches, resolveApiBase, save]);

  const gitBranchToSwitch =
    selectedGitBranch || gitBranches?.current || gitBranches?.branches?.[0]?.name || "";

  const switchGitBranch = useCallback(async () => {
    if (!projectFolder || !gitBranchToSwitch) return;
    setGitBusy(true);
    try {
      const base = await resolveApiBase();
      const result = await checkoutGitBranch(base, projectFolder, gitBranchToSwitch);
      setGitBranches(result);
      setSelectedGitBranch(result.current || result.branches[0]?.name || "");
      setGitDiff(null);
      log("success", `Switched to branch ${result.current || gitBranchToSwitch}.`);
      void refreshGitStatus();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("uncommitted")) {
        log("error", `${message} — commit your changes first before switching branches.`);
      } else {
        log("error", `Git branch switch failed: ${message}`);
      }
    } finally {
      setGitBusy(false);
    }
  }, [gitBranchToSwitch, log, projectFolder, refreshGitStatus, resolveApiBase]);

  const createBranch = useCallback(async () => {
    const name = newBranchName.trim();
    if (!projectFolder || !name) return;
    setGitBusy(true);
    try {
      const base = await resolveApiBase();
      const result = await createGitBranch(base, projectFolder, name);
      setGitBranches(result);
      setSelectedGitBranch(result.current || result.branches[0]?.name || "");
      setNewBranchName("");
      log("success", `Branch ${name} created.`);
      void refreshGitStatus();
    } catch (error) {
      log("error", `Git branch create failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setGitBusy(false);
    }
  }, [log, newBranchName, projectFolder, refreshGitStatus, resolveApiBase]);

  const showGitDiff = useCallback(async () => {
    if (!projectFolder) return;
    setGitBusy(true);
    try {
      const base = await resolveApiBase();
      setGitDiff(await fetchGitDiff(base, projectFolder));
    } catch (error) {
      log("error", `Git diff failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setGitBusy(false);
    }
  }, [log, projectFolder, resolveApiBase]);

  const duplicateCurrentIntoTab = useCallback(() => {
    const copy = JSON.parse(JSON.stringify(grid)) as Grid;
    openTab(copy, { filePath: currentFilePath, fileName: currentFileName });
    log("info", "Duplicated current grid into a new workspace tab.");
  }, [currentFileName, currentFilePath, grid, log, openTab]);

  const voltProjectDir = useMemo(() => projectDirOf(currentFilePath), [currentFilePath]);

  const refreshProjectSummary = useCallback(async () => {
    if (!voltProjectDir) {
      setProjectSummary(null);
      return;
    }
    try {
      const base = await resolveApiBase();
      setProjectSummary(await fetchProjectSummary(base, voltProjectDir));
    } catch {
      setProjectSummary(null);
    }
  }, [resolveApiBase, voltProjectDir]);

  useEffect(() => {
    void refreshProjectSummary();
  }, [refreshProjectSummary]);

  const createProject = useCallback(async () => {
    if (!voltProjectDir) return;
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      setProjectSummary(await initProject(base, voltProjectDir, undefined, grid.standards_pack?.id));
      log("success", `VoltEngine project initialised in ${voltProjectDir}.`);
    } catch (error) {
      log("error", `Project create failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [grid.standards_pack?.id, log, resolveApiBase, voltProjectDir]);

  const openProjectScenario = useCallback(async (scenarioId: string) => {
    if (!voltProjectDir) return;
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      const loaded = await loadProjectScenario(base, voltProjectDir, scenarioId);
      replaceGrid(loaded, {
        filePath: `${voltProjectDir}/scenarios/${scenarioId}.volt.json`,
        fileName: `${scenarioId}.volt.json`,
      });
      select(null);
      log("success", `Scenario ${scenarioId} opened.`);
    } catch (error) {
      log("error", `Could not open scenario ${scenarioId}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [log, replaceGrid, resolveApiBase, select, voltProjectDir]);

  const saveToActiveScenario = useCallback(async () => {
    const activeId = projectSummary?.active_scenario;
    if (!voltProjectDir || !activeId) return;
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      const entry = await saveProjectScenario(base, voltProjectDir, activeId, grid);
      await refreshProjectSummary();
      log("success", `Saved grid to scenario ${entry.id}.`);
    } catch (error) {
      log("error", `Saving to active scenario failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [grid, log, projectSummary?.active_scenario, refreshProjectSummary, resolveApiBase, voltProjectDir]);

  const createScenarioFromGrid = useCallback(async () => {
    if (!voltProjectDir) return;
    const name = newScenarioName.trim();
    const scenarioId = scenarioSlug(name);
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      const entry = await saveProjectScenario(base, voltProjectDir, scenarioId, grid, name || undefined);
      setNewScenarioName("");
      await refreshProjectSummary();
      log("success", `Scenario ${entry.id} saved.`);
    } catch (error) {
      log("error", `Creating scenario failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [grid, log, newScenarioName, refreshProjectSummary, resolveApiBase, voltProjectDir]);

  const activateScenario = useCallback(async (scenarioId: string) => {
    if (!voltProjectDir) return;
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      setProjectSummary(await setActiveScenario(base, voltProjectDir, scenarioId));
      log("success", `Active scenario: ${scenarioId}.`);
    } catch (error) {
      log("error", `Could not set active scenario: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [log, resolveApiBase, voltProjectDir]);

  const removeScenario = useCallback(async (scenarioId: string) => {
    if (!voltProjectDir) return;
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      setProjectSummary(await deleteProjectScenario(base, voltProjectDir, scenarioId));
      log("success", `Scenario ${scenarioId} deleted.`);
    } catch (error) {
      log("error", `Could not delete scenario ${scenarioId}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [log, resolveApiBase, voltProjectDir]);

  const runProjectSearch = useCallback(async () => {
    const folder = voltProjectDir ?? projectFolder;
    const query = projectQuery.trim();
    if (!folder) {
      log("error", "Open a file inside a project folder to search its elements.");
      return;
    }
    if (!query) return;
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      setProjectSearch(await searchProject(base, folder, query));
    } catch (error) {
      log("error", `Project search failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [log, projectFolder, projectQuery, resolveApiBase, voltProjectDir]);

  const openSearchMatch = useCallback(
    async (match: ProjectSearchMatch) => {
      if (!match.scenario_id || !voltProjectDir || match.scenario_id === projectSummary?.active_scenario) {
        select(match.id);
        return;
      }
      setProjectBusy(true);
      try {
        const base = await resolveApiBase();
        const loaded = await loadProjectScenario(base, voltProjectDir, match.scenario_id);
        openTab(loaded, {
          filePath: `${voltProjectDir}/scenarios/${match.scenario_id}.volt.json`,
          fileName: `${match.scenario_id}.volt.json`,
        });
        select(match.id);
        log("success", `Scenario ${match.scenario_id} opened in a new tab.`);
      } catch (error) {
        log(
          "error",
          `Could not open scenario ${match.scenario_id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        setProjectBusy(false);
      }
    },
    [log, openTab, projectSummary?.active_scenario, resolveApiBase, select, voltProjectDir],
  );

  const installPackFromSource = useCallback(async () => {
    const source = packSource.trim();
    if (!source) {
      log("error", "Enter a pack source folder or .zip path first.");
      return;
    }
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      const results = await installPack(base, source, { root: voltProjectDir ?? undefined, force: packForce });
      for (const result of results) {
        log(
          "success",
          `Pack ${result.id}${result.version ? ` v${result.version}` : ""} ${result.status ?? "installed"}${result.backup ? " (previous version kept for rollback)" : ""}.`,
        );
      }
      await refreshProjectSummary();
      void refreshPacks();
    } catch (error) {
      log("error", `Pack install failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [log, packForce, packSource, refreshPacks, refreshProjectSummary, resolveApiBase, voltProjectDir]);

  const rollbackInstalledPack = useCallback(async () => {
    const rollbackId = projectSummary?.pack?.id || projectSummary?.installed_packs?.[0]?.id;
    if (!rollbackId) {
      log("error", "No installed pack to roll back.");
      return;
    }
    setProjectBusy(true);
    try {
      const base = await resolveApiBase();
      const result = await rollbackPack(base, rollbackId, voltProjectDir ?? undefined);
      log("success", `Pack ${result.id} rolled back${result.version ? ` to v${result.version}` : ""}.`);
      await refreshProjectSummary();
      void refreshPacks();
    } catch (error) {
      log("error", `Pack rollback failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setProjectBusy(false);
    }
  }, [log, projectSummary, refreshPacks, refreshProjectSummary, resolveApiBase, voltProjectDir]);

  const generateBom = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/bom`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id, ...(bomCurrency ? { currency: bomCurrency } : {}) }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail ?? `HTTP ${response.status}`);
      const totals = payload.totals ?? {};
      downloadTextFile(`voltengine-bom${bomCurrency ? `-${bomCurrency.toLowerCase()}` : ""}.json`, JSON.stringify(payload, null, 2), "application/json");
      log("success", `BOM: ${(payload.items ?? []).length} items · ${payload.currency ?? ""} ${totals.grand_total ?? "—"} (material ${totals.material ?? "—"} + installation ${totals.installation ?? "—"}).`);
    } catch (error) {
      log("error", `BOM failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [bomCurrency, grid, log, resolveApiBase]);

  const exportBomFile = useCallback(async (format: "xlsx" | "csv") => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/bom/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id, ...(bomCurrency ? { currency: bomCurrency } : {}), format }),
      });
      if (!response.ok) throw new Error(errorDetail(await response.json().catch(() => ({})), `HTTP ${response.status}`));
      downloadBlob(await response.blob(), `voltengine-bom${bomCurrency ? `-${bomCurrency.toLowerCase()}` : ""}.${format}`);
      log("success", `BOM downloaded (${format.toUpperCase()}${bomCurrency ? `, ${bomCurrency}` : ", pack default currency"}).`);
    } catch (error) {
      log("error", `BOM ${format.toUpperCase()} export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [bomCurrency, grid, log, resolveApiBase]);

  const downloadArcLabels = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/checks/arc-flash/labels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, edition: "2018", electrode_configuration: "VCB" }),
      });
      if (!response.ok) throw new Error(errorDetail(await response.json().catch(() => ({})), `HTTP ${response.status}`));
      downloadBlob(await response.blob(), "voltengine-arc-flash-labels.pdf");
      log("success", "NFPA 70E arc-flash labels downloaded (PDF).");
    } catch (error) {
      log("error", `Arc-flash label export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const downloadSld = useCallback(async (format: "svg" | "png") => {
    try {
      const { svg, width, height } = buildSldSvg(grid);
      if (format === "svg") {
        downloadTextFile("voltengine-sld.svg", svg, "image/svg+xml");
      } else {
        downloadBlob(await svgToPngBlob(svg, width, height), "voltengine-sld.png");
      }
      log("success", `Single-line diagram downloaded (${format.toUpperCase()}).`);
    } catch (error) {
      log("error", `SLD ${format.toUpperCase()} export failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [grid, log]);

  const downloadSldPdf = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const overlay = Boolean(grid.results?.load_flow);
      const response = await fetch(`${base}/sld/export-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, theme, overlay }),
      });
      if (!response.ok) throw new Error(errorDetail(await response.json().catch(() => ({})), `HTTP ${response.status}`));
      downloadBlob(await response.blob(), "voltengine-sld.pdf");
      log("success", `Single-line diagram downloaded (PDF${overlay ? ", load-flow overlay" : ""}).`);
    } catch (error) {
      log("error", `SLD PDF export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase, theme]);

  const exportReport = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/report/compliance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail ?? `HTTP ${response.status}`);
      }
      downloadTextFile("compliance-report.html", await response.text(), "text/html");
      log("success", "Compliance report downloaded (compliance-report.html).");
    } catch (error) {
      log("error", `Compliance report failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const exportReportPdf = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/report/compliance-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail ?? `HTTP ${response.status}`);
      }
      downloadBlob(await response.blob(), "compliance-report.pdf");
      log("success", "Compliance report downloaded (compliance-report.pdf).");
    } catch (error) {
      log("error", `PDF report failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const downloadDocx = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/report/docx`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id, ...(bomCurrency ? { currency: bomCurrency } : {}) }),
      });
      if (!response.ok) throw new Error(errorDetail(await response.json().catch(() => ({})), `HTTP ${response.status}`));
      downloadBlob(await response.blob(), "voltengine-report.docx");
      log("success", "DOCX report downloaded (voltengine-report.docx).");
    } catch (error) {
      log("error", `DOCX report failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [bomCurrency, grid, log, resolveApiBase]);

  const exportRaw = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/export/raw`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid }),
      });
      if (!response.ok) throw new Error(errorDetail(await response.json().catch(() => ({})), `HTTP ${response.status}`));
      downloadTextFile("voltengine.raw", await response.text(), "text/plain");
      log("success", "PSS/E RAW downloaded (voltengine.raw).");
    } catch (error) {
      log("error", `PSS/E RAW export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const exportDxf = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/export/dxf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid }),
      });
      if (!response.ok) throw new Error(errorDetail(await response.json().catch(() => ({})), `HTTP ${response.status}`));
      downloadTextFile("voltengine.dxf", await response.text(), "application/dxf");
      log("success", "SLD layout downloaded (voltengine.dxf, export only).");
    } catch (error) {
      log("error", `DXF export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const updatePackRate = useCallback(async () => {
    const packDir = ratePackDir.trim();
    const itemId = rateItemId.trim();
    if (!packDir || !itemId) {
      log("error", "Pack-rate update needs a pack directory and an item id.");
      return;
    }
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const active = packInfos.find((pack) => pack.id === (grid.standards_pack?.id ?? FALLBACK_PACKS[0].id));
      const currency = bomCurrency || active?.currencies?.[0] || "USD";
      const materialCost = Number(rateMaterialCost);
      const installationCost = Number(rateInstallationCost);
      const response = await fetch(`${base}/packs/rates/update`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pack_dir: packDir,
          currency,
          item_id: itemId,
          ...(rateMaterialCost.trim() !== "" && Number.isFinite(materialCost) ? { material_cost: materialCost } : {}),
          ...(rateInstallationCost.trim() !== "" && Number.isFinite(installationCost) ? { installation_cost: installationCost } : {}),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorDetail(payload, `HTTP ${response.status}`));
      const entry = (payload as { entry?: Record<string, unknown> }).entry ?? {};
      log("success", `Rate updated: ${itemId} (${currency}) · material ${String(entry.material_cost ?? "—")} · installation ${String(entry.installation_cost ?? "—")}.`);
    } catch (error) {
      log("error", `Pack-rate update failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [bomCurrency, grid.standards_pack?.id, log, packInfos, rateInstallationCost, rateItemId, rateMaterialCost, ratePackDir, resolveApiBase]);

  const runLibrary = useCallback(async (direction: "export" | "import") => {
    const packDir = ratePackDir.trim();
    const targetPath = libraryPath.trim();
    if (!packDir || !targetPath) {
      log("error", "Library export/import needs a pack directory (above) and a library file path.");
      return;
    }
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const endpoint = direction === "export" ? "/packs/library/export" : "/packs/library/import";
      const body = direction === "export"
        ? { pack_dir: packDir, out_path: targetPath, kind: libraryKind }
        : { pack_dir: packDir, in_path: targetPath, kind: libraryKind };
      const response = await fetch(`${base}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorDetail(payload, `HTTP ${response.status}`));
      log("success", direction === "export"
        ? `Library exported: ${String(payload.records ?? "—")} record(s) -> ${targetPath}.`
        : `Library imported into ${libraryKind}: ${String(payload.added ?? 0)} added · ${String(payload.updated ?? 0)} updated · ${String(payload.skipped ?? 0)} skipped.`);
    } catch (error) {
      log("error", `Library ${direction} failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [libraryKind, libraryPath, log, ratePackDir, resolveApiBase]);

  const runDashboard = useCallback(async () => {
    setBusy(true);
    log("info", "Compliance dashboard started.");
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/report/dashboard`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorDetail(payload, `HTTP ${response.status}`));
      const summary = summarizeAnalysis("dashboard", payload);
      setAnalysis({ title: "Compliance dashboard", action: "dashboard", payload, summary });
      setActiveTab("Studies");
      log(payload.overall === "fail" ? "error" : "success", summary[0] ?? "Dashboard finished.");
    } catch (error) {
      log("error", `Dashboard failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const searchCatalog = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/packs/catalog-search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id,
          query: catalogQuery,
          ...(catalogKind ? { kind: catalogKind } : {}),
          limit: 50,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorDetail(payload, `HTTP ${response.status}`));
      const hits = Array.isArray(payload.hits) ? (payload.hits as Record<string, unknown>[]) : [];
      setCatalogHits(hits);
      log("success", `Catalog search: ${hits.length} hit(s) in ${String(payload.pack_id ?? "pack")}.`);
    } catch (error) {
      log("error", `Catalog search failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [catalogKind, catalogQuery, grid.standards_pack?.id, log, resolveApiBase]);

  const resolvedTargetBusId = useCallback(() => {
    if (targetBusId) return targetBusId;
    if (selected?.kind === "bus") return selected.element.id;
    const ids = (grid.buses ?? []).map((bus) => bus.id);
    return ids[ids.length - 1] ?? "";
  }, [grid.buses, selected, targetBusId]);

  const updateLineConstantsField = (key: keyof LineConstantsForm, value: number | null) => {
    setLineConstants((current) => ({ ...current, [key]: value }));
  };
  const updateLineConstantsPosition = (index: number, axis: 0 | 1, value: number) => {
    setLineConstants((current) => ({
      ...current,
      positions: current.positions.map((p, i) => (i === index ? [axis === 0 ? value : p[0], axis === 1 ? value : p[1]] : p)),
    }));
  };

  const runAnalysis = useCallback(async (action: StudyActionId) => {
    const label = STUDY_ACTIONS.find((item) => item.id === action)?.label ?? action;
    setBusy(true);
    log("info", `${label} started.`);
    try {
      const base = await resolveApiBase();
      const request = buildStudyRequest(action, grid, grid.standards_pack?.id ?? FALLBACK_PACKS[0].id, {
        fault: faultType,
        faultCase,
        targetBusId: resolvedTargetBusId(),
        motorKva: Number(motorKva) || 100,
        lineConstants,
      });
      const response = await fetch(`${base}${request.endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request.body),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorDetail(payload, `HTTP ${response.status}`));
      setSolverStatus("ready");
      if (action === "scale_loads") {
        replaceGrid(payload as Grid, { filePath: currentFilePath, fileName: currentFileName });
        log("success", "Loads scaled ×1.5 — use Undo (Ctrl Z) to revert.");
        return;
      }
      const summary = summarizeAnalysis(action, payload);
      setAnalysis({ title: label, action, payload, summary });
      setActiveTab("Studies");
      log("success", summary[0] ?? `${label} finished.`);
    } catch (error) {
      setSolverStatus("offline");
      log("error", `${label} failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [currentFileName, currentFilePath, faultCase, faultType, grid, lineConstants, log, motorKva, replaceGrid, resolveApiBase, resolvedTargetBusId]);

  const relays = grid.relays ?? [];
  const coordinationPairs = grid.coordination_pairs ?? [];

  const addRelay = useCallback(() => {
    const bus = relayBus || busChoices[0] || "";
    if (!bus) {
      log("error", "Add a busbar before adding a relay.");
      return;
    }
    const id = nextId(grid, "relay");
    const relay: Relay = {
      id,
      name: id,
      bus,
      ct_primary_a: Number(relayCt) || 400,
      ct_secondary_a: 5,
      curve: relayCurve,
      pickup_a: Number(relayPickup) || 200,
      tms: Number(relayTms) || 0.5,
    };
    updateGrid((model) => ({ ...model, relays: [...(model.relays ?? []), relay] }));
    setTccReport(null);
    log("info", `Relay ${id} added at ${bus} (pickup ${relay.pickup_a} A, TMS ${relay.tms}).`);
  }, [busChoices, grid, log, relayBus, relayCt, relayCurve, relayPickup, relayTms, updateGrid]);

  const updateRelay = useCallback((relayId: string, patch: Partial<Relay>) => {
    updateGrid((model) => ({
      ...model,
      relays: (model.relays ?? []).map((item) => (item.id === relayId ? { ...item, ...patch } : item)),
    }));
    setTccReport(null);
  }, [updateGrid]);

  const removeRelay = useCallback((relayId: string) => {
    updateGrid((model) => ({
      ...model,
      relays: (model.relays ?? []).filter((item) => item.id !== relayId),
      coordination_pairs: (model.coordination_pairs ?? []).filter(
        (pair) => pair.upstream_relay !== relayId && pair.downstream_relay !== relayId,
      ),
    }));
    setTccReport(null);
  }, [updateGrid]);

  const addCoordinationPair = useCallback(() => {
    const upstream = pairUpstream || relays[relays.length - 1]?.id || "";
    const downstream = pairDownstream || relays[0]?.id || "";
    if (!upstream || !downstream) {
      log("error", "Add at least two relays before creating a coordination pair.");
      return;
    }
    if (upstream === downstream) {
      log("error", "Upstream and downstream relays must differ.");
      return;
    }
    const id = nextId(grid, "pair");
    const pair: CoordinationPair = {
      id,
      upstream_relay: upstream,
      downstream_relay: downstream,
      required_cti_s: Number(pairCti) || 0.3,
    };
    updateGrid((model) => ({ ...model, coordination_pairs: [...(model.coordination_pairs ?? []), pair] }));
    setTccReport(null);
    log("info", `Coordination pair ${id}: ${downstream} → ${upstream} (CTI ≥ ${pair.required_cti_s} s).`);
  }, [grid, log, pairCti, pairDownstream, pairUpstream, relays, updateGrid]);

  const removeCoordinationPair = useCallback((pairId: string) => {
    updateGrid((model) => ({
      ...model,
      coordination_pairs: (model.coordination_pairs ?? []).filter((item) => item.id !== pairId),
    }));
    setTccReport(null);
  }, [updateGrid]);

  const runTcc = useCallback(async () => {
    setTccBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/checks/tcc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorDetail(payload, `HTTP ${response.status}`));
      const report = payload as TccReport;
      setTccReport(report);
      const failing = report.pairs.filter((pair) => !pair.pass).length;
      log(
        report.all_pairs_pass ? "success" : "error",
        report.pairs.length
          ? `TCC coordination ${report.all_pairs_pass ? "passes" : `fails (${failing} of ${report.pairs.length} pairs)`}.`
          : "TCC curves computed (no coordination pairs defined).",
      );
    } catch (error) {
      log("error", `TCC coordination failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setTccBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const applyCable = useCallback((lineId: string, report: CableSizingReport) => {
    const row = report.rows.find((item) => item.line_id === lineId);
    if (!row?.proposed_cable) return;
    const proposed = row.proposed_cable;
    updateGrid((model) => applyCableProposal(model, lineId, proposed));
    setAnalysis((current) =>
      current ? { ...current, summary: [`Applied ${proposed.size_mm2} mm² cable to ${lineId} (${proposed.catalog_ref ?? "custom"}) — undo with Ctrl Z, then re-run Auto-size cables.`] } : current,
    );
    log("success", `Applied ${proposed.size_mm2} mm² cable (${proposed.catalog_ref ?? "custom"}) to ${lineId}.`);
  }, [log, updateGrid]);

  const exportXlsx = useCallback(async () => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/results/export-xlsx`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, pack_id: grid.standards_pack?.id ?? FALLBACK_PACKS[0].id }),
      });
      if (!response.ok) {
        throw new Error(errorDetail(await response.json().catch(() => ({})), `HTTP ${response.status}`));
      }
      downloadBlob(await response.blob(), "voltengine-results.xlsx");
      log("success", "Results workbook downloaded (voltengine-results.xlsx).");
    } catch (error) {
      log("error", `XLSX export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const importRawFile = useCallback(async (file: File) => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const text = await file.text();
      const response = await fetch(`${base}/import/raw`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorDetail(payload, `HTTP ${response.status}`));
      const imported = payload.grid as Grid;
      replaceGrid(imported, { filePath: null, fileName: file.name });
      select(null);
      const warnings = Array.isArray(payload.warnings) ? payload.warnings.length : 0;
      log("success", `Imported ${file.name}: ${(imported.buses ?? []).length} buses, ${(imported.transformers ?? []).length} transformers, ${warnings} warning(s).`);
      try {
        const positions = await elkLayoutPositions(imported);
        replaceGrid(applyElkLayout(imported, positions), { filePath: null, fileName: file.name });
        log("success", "Auto-layout (ELK) applied.");
      } catch (layoutError) {
        log("error", `ELK layout failed: ${layoutError instanceof Error ? layoutError.message : String(layoutError)}`);
      }
      } catch (error) {
        log("error", `RAW import failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        setBusy(false);
      }
  }, [log, replaceGrid, resolveApiBase, select]);

  const autoLayout = useCallback(async () => {
    setBusy(true);
    try {
      const positions = await elkLayoutPositions(grid);
      replaceGrid(applyElkLayout(grid, positions));
      log("success", "Auto-layout (ELK) applied.");
    } catch (error) {
      log("error", `ELK layout failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, replaceGrid]);

  const compareWithFile = useCallback(async (file: File) => {
    setBusy(true);
    try {
      const base = await resolveApiBase();
      const otherGrid = JSON.parse(await file.text()) as unknown;
      const response = await fetch(`${base}/grid/compare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grid, other_grid: otherGrid }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorDetail(payload, `HTTP ${response.status}`));
      const summary = summarizeAnalysis("compare", payload);
      setAnalysis({ title: `Compare vs ${file.name}`, action: "compare", payload, summary });
      setActiveTab("Studies");
      log("success", summary[0] ?? "Compare finished.");
    } catch (error) {
      log("error", `Compare failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }, [grid, log, resolveApiBase]);

  const runMcpTool = useCallback(async (action: McpToolAction) => {
    log("info", `MCP tool ${action} invoked.`);
    switch (action) {
      case "list_packs": {
        await refreshPacks();
        for (const pack of packInfos) {
          log("info", `${pack.id}${pack.version ? ` v${pack.version}` : ""}${pack.sha256 ? ` #${pack.sha256.slice(0, 8)}` : ""}${pack.currencies?.length ? ` · ${pack.currencies.join("/")}` : ""}`);
        }
        break;
      }
      case "run_load_flow": void runStudy("load-flow"); break;
      case "run_short_circuit": void runStudy("short-circuit"); break;
      case "generate_bom": void generateBom(); break;
      case "export_compliance_report": void exportReport(); break;
      case "check_model":
      case "run_contingency":
      case "run_time_series":
      case "run_opf":
      case "pv_curve":
      case "qv_curve":
      case "run_dynamics":
      case "harmonic_scan":
      case "motor_starting":
      case "arc_flash":
      case "breaker_duty":
        void runAnalysis(action); break;
    }
  }, [exportReport, generateBom, log, packInfos, refreshPacks, runAnalysis, runStudy]);

  useEffect(() => {
    void setWindowTitle(formatWindowTitle(currentFileName, grid.id, dirty));
  }, [currentFileName, dirty, grid.id]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    let pollTimer: number | undefined;
    let intervalTimer: number | undefined;

    const init = async () => {
      if (isTauri()) {
        const startupError = await getSidecarError();
        if (startupError && !cancelled) {
          terminatedRef.current = true;
          setSolverStatus("offline");
          log("error", startupError);
        }
        unlisten = await onSidecarTerminated((payload) => {
          if (!cancelled) {
            terminatedRef.current = true;
            setSolverStatus("offline");
            log("error", payload.message);
          }
        });
      }

      const base = await getApiBase();
      if (cancelled) return;
      setApiBase(base);

      const check = async (): Promise<boolean> => {
        try {
          const response = await fetch(`${base}/health`);
          if (cancelled) return false;
          if (response.ok) {
            setSolverStatus("ready");
            return true;
          }
        } catch {
          // handled below
        }
        return false;
      };

      const tauriMode = isTauri();
      const startedAt = Date.now();
      const pollStartup = async () => {
        if (cancelled || terminatedRef.current) return;
        const ok = await check();
        if (cancelled || terminatedRef.current) return;
        if (ok) {
          intervalTimer = window.setInterval(() => {
            void check().then((healthy) => {
              if (!healthy && !cancelled) setSolverStatus("offline");
            });
          }, 15000);
          return;
        }
        if (tauriMode && Date.now() - startedAt < 60000) {
          pollTimer = window.setTimeout(() => { void pollStartup(); }, 500);
        } else {
          setSolverStatus("offline");
          intervalTimer = window.setInterval(() => {
            void check().then((healthy) => {
              if (!healthy && !cancelled) setSolverStatus("offline");
            });
          }, 15000);
        }
      };

      void pollStartup();
    };

    void init();
    return () => {
      cancelled = true;
      if (pollTimer !== undefined) window.clearTimeout(pollTimer);
      if (intervalTimer !== undefined) window.clearInterval(intervalTimer);
      if (unlisten) unlisten();
    };
  }, [log]);

  const addElement = useCallback((kind: ElementKind, position?: { x: number; y: number }) => {
    const busIds = (grid.buses ?? []).map((bus) => bus.id);
    const firstBus = busIds[0];
    if (kind !== "bus" && !firstBus) {
      log("error", "Add a busbar before adding electrical equipment.");
      return;
    }
    updateGrid((model) => {
      const id = nextId(model, kind === "external_grid" ? "grid" : kind);
      const layout = position ? { layout: position } : {};
      if (kind === "bus") return { ...model, buses: [...(model.buses ?? []), { id, name: `Bus ${id.slice(4)}`, vn_kv: 0.4, ...layout }] };
      if (kind === "line") return busIds.length >= 2 ? addLine(model, busIds[0], busIds[1]) : model;
      if (kind === "external_grid") return { ...model, external_grids: [...(model.external_grids ?? []), { id, name: "External Grid", bus: firstBus!, vm_pu: 1, s_sc_max_mva: 250, rx_max: 0.1, ...layout }] };
      if (kind === "transformer") {
        const lowBus = busIds[1] ?? firstBus!;
        return { ...model, transformers: [...(model.transformers ?? []), { id, name: "Transformer", hv_bus: firstBus!, lv_bus: lowBus, sn_mva: 1, vn_hv_kv: 11, vn_lv_kv: 0.4, vk_percent: 5, vkr_percent: 1.1, ...layout }] };
      }
      if (kind === "load") return { ...model, loads: [...(model.loads ?? []), { id, name: "Load", bus: firstBus!, p_mw: 0.1, q_mvar: 0.03, ...layout }] };
      if (kind === "pv") return { ...model, static_generators: [...(model.static_generators ?? []), { id, name: "Solar PV", bus: firstBus!, kind: "pv", p_mw: 0.1, q_mvar: 0, ...layout }] };
      if (kind === "generator") return { ...model, generators: [...(model.generators ?? []), { id, name: "Generator", bus: firstBus!, p_mw: 0.1, sn_mva: 0.2, ...layout }] };
      if (kind === "storage") return { ...model, storages: [...(model.storages ?? []), { id, name: "Battery BESS", bus: firstBus!, p_mw: 0, max_e_mwh: 1, ...layout }] };
      if (kind === "shunt") return { ...model, shunts: [...(model.shunts ?? []), { id, name: "Capacitor bank", bus: firstBus!, q_mvar: -0.05, ...layout }] };
      const line = model.lines?.[0];
      const transformer = model.transformers?.[0];
      if (line) {
        const breaker: Switch = { id, name: "Circuit breaker", kind: "CB", bus: line.from_bus, element_type: "line", element: line.id, closed: true, rated_breaking_ka: 36, rated_making_ka: 75.6 };
        return { ...model, switches: [...(model.switches ?? []), breaker] };
      }
      if (transformer) {
        const breaker: Switch = { id, name: "Circuit breaker", kind: "CB", bus: transformer.hv_bus, element_type: "transformer", element: transformer.id, closed: true, rated_breaking_ka: 36, rated_making_ka: 75.6 };
        return { ...model, switches: [...(model.switches ?? []), breaker] };
      }
      if (busIds.length > 1) {
        const breaker: Switch = { id, name: "Bus coupler", kind: "CB", bus: busIds[0], element_type: "bus", element: busIds[1], closed: true };
        return { ...model, switches: [...(model.switches ?? []), breaker] };
      }
      return model;
    });
    log("info", `${palette.find((item) => item.kind === kind)?.label ?? kind} added.`);
  }, [grid, log, updateGrid]);

  const rotateSelected = useCallback(() => {
    if (!selected) return;
    updateGrid((model) => {
      const rotate = (layout: { rotation?: 0 | 90 | 180 | 270 } | undefined) => ({
        ...layout,
        rotation: (((layout?.rotation ?? 0) + 90) % 360) as 0 | 90 | 180 | 270,
      });
      switch (selected.kind) {
        case "bus": return { ...model, buses: patchItem(model.buses, selected.element.id, { layout: rotate(model.buses?.find((item) => item.id === selected.element.id)?.layout) }) };
        case "external_grid": return { ...model, external_grids: patchItem(model.external_grids, selected.element.id, { layout: rotate(model.external_grids?.find((item) => item.id === selected.element.id)?.layout) }) };
        case "transformer": return { ...model, transformers: patchItem(model.transformers, selected.element.id, { layout: rotate(model.transformers?.find((item) => item.id === selected.element.id)?.layout) }) };
        case "load": return { ...model, loads: patchItem(model.loads, selected.element.id, { layout: rotate(model.loads?.find((item) => item.id === selected.element.id)?.layout) }) };
        case "pv": return { ...model, static_generators: patchItem(model.static_generators, selected.element.id, { layout: rotate(model.static_generators?.find((item) => item.id === selected.element.id)?.layout) }) };
        case "generator": return { ...model, generators: patchItem(model.generators, selected.element.id, { layout: rotate(model.generators?.find((item) => item.id === selected.element.id)?.layout) }) };
        case "storage": return { ...model, storages: patchItem(model.storages, selected.element.id, { layout: rotate(model.storages?.find((item) => item.id === selected.element.id)?.layout) }) };
        case "shunt": return { ...model, shunts: patchItem(model.shunts, selected.element.id, { layout: rotate(model.shunts?.find((item) => item.id === selected.element.id)?.layout) }) };
        case "line":
        case "switch": return model;
      }
    });
  }, [selected, updateGrid]);

  const removeSelected = useCallback(() => {
    if (selectedId) {
      updateGrid((model) => deleteElement(model, selectedId));
      log("info", `Removed ${selected?.element.id ?? selectedAnnotation?.id ?? selectedId}.`);
      select(null);
    }
  }, [log, select, selected, selectedAnnotation, selectedId, updateGrid]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const editing = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName));
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key.toLowerCase() === "o") { event.preventDefault(); triggerOpen(); }
      else if (modifier && event.shiftKey && event.key.toLowerCase() === "s") { event.preventDefault(); void save(true); }
      else if (modifier && event.key.toLowerCase() === "s") { event.preventDefault(); void save(false); }
      else if (modifier && event.key.toLowerCase() === "k") { event.preventDefault(); setCommandOpen((open) => !open); }
      else if (modifier && event.key.toLowerCase() === "z") { event.preventDefault(); undo(); }
      else if (modifier && event.key.toLowerCase() === "y") { event.preventDefault(); redo(); }
      else if (!editing && event.key === "F5") { event.preventDefault(); void runStudy("load-flow"); }
      else if (!editing && event.key === "F6") { event.preventDefault(); void runStudy("short-circuit"); }
      else if (!editing && event.key === "Delete") { event.preventDefault(); removeSelected(); }
      else if (!editing && event.key.toLowerCase() === "r") { rotateSelected(); }
      else if (event.key === "Escape") setCommandOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [redo, removeSelected, rotateSelected, runStudy, save, triggerOpen, undo]);

  const loadBenchmark = async (name: string) => {
    try {
      const base = await resolveApiBase();
      const response = await fetch(`${base}/benchmarks/${name}`);
      if (!response.ok) throw new Error(`Benchmark request returned HTTP ${response.status}`);
      replaceGrid(await response.json() as Grid, { filePath: null, fileName: `${name}.volt.json` });
      select(null);
      log("success", `Loaded ${name} benchmark.`);
    } catch (error) {
      log("error", `Could not load benchmark: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const resultRows = useMemo(() => {
    if (!results) return [];
    const rows: ResultRow[] = resultKind === "short_circuit"
      ? Object.entries(results.short_circuit ?? {}).map(([id, value]) => ({ id, type: "Bus · SC", values: [`${value.ikss_ka.toFixed(2)} kA`, value.ip_ka == null ? "—" : `${value.ip_ka.toFixed(2)} kA`] }))
      : [
          ...Object.entries(results.buses ?? {}).map(([id, value]) => ({ id, type: "Bus", values: [`${value.vm_pu.toFixed(3)} p.u.`, `${value.p_mw?.toFixed(3) ?? "—"} MW`] })),
          ...Object.entries(results.lines ?? {}).map(([id, value]) => ({ id, type: "Line", values: [`${value.loading_percent.toFixed(1)}%`, `${value.i_ka.toFixed(3)} kA`] })),
          ...Object.entries(results.transformers ?? {}).map(([id, value]) => ({ id, type: "Transformer", values: [`${value.loading_percent.toFixed(1)}%`, `${value.i_ka.toFixed(3)} kA`] })),
        ];
    return [...rows].sort((a, b) => {
      const left = sortKey === "type" ? a.type : sortKey === "value" ? a.values[0] : a.id;
      const right = sortKey === "type" ? b.type : sortKey === "value" ? b.values[0] : b.id;
      return left.localeCompare(right, undefined, { numeric: true }) * (sortAscending ? 1 : -1);
    });
  }, [results, resultKind, sortAscending, sortKey]);

  const violations = results?.violations ?? [];
  const analysisTable = analysis ? extractTable(analysis.payload) : null;
  const cableReport: CableSizingReport | null =
    analysis?.action === "cable_sizing" ? (analysis.payload as CableSizingReport) : null;
  const packId = grid.standards_pack?.id ?? FALLBACK_PACKS[0].id;
  const activePack = packInfos.find((pack) => pack.id === packId);
  const packCurrencies = activePack?.currencies?.length ? activePack.currencies : ["USD", "EUR", "BDT", "GBP", "INR", "AED"];

  const sheetTable = (title: string, kind: ElementKind, columns: Array<[string, string]>) => (
    <div className="sheet-block" key={kind}>
      <div className="sheet-title">{title} <span>{records(grid, kind).length}</span></div>
      <div className="results-table-wrap sheet-wrap"><table><thead><tr><th>Element</th>{columns.map(([, label]) => <th key={label}>{label}</th>)}</tr></thead><tbody>
        {records(grid, kind).map((element) => (
          <tr key={element.id} onClick={() => select(element.id)}>
            <td className="mono">{elementName(element)}<small className="sheet-id"> {element.id}</small></td>
            {columns.map(([key]) => (
              <td key={key}><input className="sheet-input" type="number" step="any" defaultValue={String(objectRecord(element)[key] ?? "")} onClick={(event) => event.stopPropagation()} onBlur={(event) => updateGrid((model) => updateProperty(model, kind, element.id, key, event.target.value))} /></td>
            ))}
          </tr>
        ))}
        {records(grid, kind).length === 0 && <tr><td colSpan={columns.length + 1} className="empty-row">No {title.toLowerCase()} in this grid.</td></tr>}
      </tbody></table></div>
    </div>
  );

  return (
    <div className="app-shell">
      <header className="titlebar">
        <div className="titlebar-brand" data-tauri-drag-region onDoubleClick={() => void windowToggleMaximize()}>
          <img className="brand-logo logo-light" src="/logo-mark-light.png" alt="" aria-hidden="true" />
          <img className="brand-logo logo-dark" src="/logo-mark-dark.png" alt="" aria-hidden="true" />
          <strong>VoltEngine</strong>
          <span className="crumb-sep">/</span><span className="crumb-label">SLD Editor</span>
        </div>
        <nav className="app-menus" aria-label="Application menus">
          <details className="app-menu">
            <summary>File</summary>
            <div className="menu-dropdown">
              <button onClick={(e) => { closeDetails(e.currentTarget); triggerOpen(); }}>Open VoltGrid… <kbd>Ctrl O</kbd></button>
              <button onClick={(e) => { closeDetails(e.currentTarget); void save(false); }}>Save <kbd>Ctrl S</kbd></button>
              <button onClick={(e) => { closeDetails(e.currentTarget); void save(true); }}>Save As… <kbd>Ctrl ⇧ S</kbd></button>
              {benchmarks.map((name) => <button key={name} onClick={(e) => { closeDetails(e.currentTarget); void loadBenchmark(name); }}>Load benchmark · {name}</button>)}
            </div>
          </details>
          <details className="app-menu">
            <summary>Edit</summary>
            <div className="menu-dropdown">
              <button onClick={(e) => { closeDetails(e.currentTarget); undo(); }}>Undo <kbd>Ctrl Z</kbd></button>
              <button onClick={(e) => { closeDetails(e.currentTarget); redo(); }}>Redo <kbd>Ctrl Y</kbd></button>
              <button disabled={!selected && !selectedAnnotation} onClick={(e) => { closeDetails(e.currentTarget); removeSelected(); }}>Delete selected <kbd>Del</kbd></button>
              <button disabled={!selected} onClick={(e) => { closeDetails(e.currentTarget); rotateSelected(); }}>Rotate symbol <kbd>R</kbd></button>
            </div>
          </details>
          <details className="app-menu">
            <summary>View</summary>
            <div className="menu-dropdown">
              <button onClick={(e) => { closeDetails(e.currentTarget); setModeTab("home"); }}>Home</button>
              <button onClick={(e) => { closeDetails(e.currentTarget); setModeTab("sld"); }}>SLD Editor</button>
              <button onClick={(e) => { closeDetails(e.currentTarget); setModeTab("annotations"); }}>Annotations</button>
              <button onClick={(e) => { closeDetails(e.currentTarget); setActiveTab("Studies"); setModeTab("sld"); }}>Studies panel</button>
              <button onClick={(e) => { closeDetails(e.currentTarget); setActiveTab("Data"); setModeTab("sld"); }}>Spreadsheet (Data)</button>
              <button onClick={(e) => { closeDetails(e.currentTarget); setTheme(theme === "light" ? "dark" : "light"); }}>{theme === "light" ? "Switch to dark theme" : "Switch to light theme"}</button>
              <button onClick={(e) => { closeDetails(e.currentTarget); setCommandOpen(true); }}>Command palette <kbd>Ctrl K</kbd></button>
            </div>
          </details>
          <details className="app-menu">
            <summary>Help</summary>
            <div className="menu-dropdown">
              <div className="menu-item-text"><span>Keyboard shortcuts</span></div>
              <div className="menu-note">Ctrl O Open · Ctrl S Save · Ctrl ⇧ S Save As<br />Ctrl K Command palette · Ctrl Z/Y Undo/Redo<br />F5 Load flow · F6 Short circuit · R Rotate<br />Del Delete selected · Esc Close palette</div>
              <button onClick={(e) => { closeDetails(e.currentTarget); setCommandOpen(true); }}>Open command palette <kbd>Ctrl K</kbd></button>
            </div>
          </details>
        </nav>
        <div className="titlebar-center" data-tauri-drag-region onDoubleClick={() => void windowToggleMaximize()}>
          <button className="titlebar-search" onClick={() => setCommandOpen(true)} aria-label="Search and commands (Control K)">
            <span>Search or run a command…</span><kbd>Ctrl K</kbd>
          </button>
        </div>
        <div className="titlebar-actions">
          <span className={`solver-pill ${solverStatus === "ready" ? "online" : solverStatus}`} role="status"><i />{solverStatus === "starting" ? "Starting solver…" : solverStatus === "ready" ? "Solver ready" : "Solver offline"}</span>
          <button className="primary-button" disabled={busy} onClick={() => void runStudy("load-flow")}>Run Load Flow <kbd>F5</kbd></button>
          <details className="gear-menu">
            <summary aria-label="Settings">⚙</summary>
            <div className="menu-dropdown right">
              <button onClick={(e) => { closeDetails(e.currentTarget); setTheme(theme === "light" ? "dark" : "light"); }}>{theme === "light" ? "Theme: Light — switch to dark" : "Theme: Dark — switch to light"}</button>
              <button onClick={(e) => { closeDetails(e.currentTarget); setCommandOpen(true); }}>Command palette <kbd>Ctrl K</kbd></button>
            </div>
          </details>
        </div>
        {isTauri() && <div className="window-controls">
          <button className="win-btn" aria-label="Minimise" onClick={() => void windowMinimize()}><svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><path d="M1 5.5h9" stroke="currentColor" strokeWidth="1.2" /></svg></button>
          <button className="win-btn" aria-label={windowMaximized ? "Restore" : "Maximise"} onClick={() => void windowToggleMaximize()}>
            {windowMaximized
              ? <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><rect x="1" y="3" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.1" /><path d="M3 3V1h7v7H8" fill="none" stroke="currentColor" strokeWidth="1.1" /></svg>
              : <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><rect x="1.5" y="1.5" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.1" /></svg>}
          </button>
          <button className="win-btn win-close" aria-label="Close" onClick={() => void windowClose()}><svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><path d="M1.5 1.5l8 8m0-8l-8 8" stroke="currentColor" strokeWidth="1.2" /></svg></button>
        </div>}
      </header>
      <nav className="mode-tabs" aria-label="Modes">
        <button className={`mode-tab${modeTab === "home" ? " active" : ""}`} onClick={() => setModeTab("home")}>Home</button>
        <button className={`mode-tab${modeTab === "sld" ? " active" : ""}`} onClick={() => setModeTab("sld")}>SLD Editor</button>
        <button className="mode-tab" onClick={() => { setModeTab("sld"); setActiveTab("Studies"); scrollToId("sec-analysis"); }}>Studies</button>
        <button className="mode-tab" disabled={busy} onClick={() => { setModeTab("sld"); void runStudy("short-circuit"); }}>Short Circuit</button>
        <button className="mode-tab" onClick={() => { setModeTab("sld"); scrollToId("sec-setup"); }}>Standards</button>
        <button className={`mode-tab${modeTab === "annotations" ? " active" : ""}`} onClick={() => setModeTab("annotations")}>Annotations</button>
        <button className="mode-tab" onClick={() => { setModeTab("sld"); scrollToId("sec-outputs"); }}>Reports</button>
        <button className="mode-tab" onClick={() => setModeTab("home")}>Benchmarks</button>
      </nav>
      <div className="grouped-toolbar">
        <section className="toolbar-group" aria-label="Tools">
          <span className="toolbar-group-title">Tools</span>
          <div className="toolbar-row">
            <button className="toolbar-btn" onClick={triggerOpen}>Open</button>
            <button className="toolbar-btn" onClick={() => void save(false)}>Save</button>
            <button className="toolbar-btn" onClick={undo}>Undo</button>
            <button className="toolbar-btn" onClick={redo}>Redo</button>
            <button className="toolbar-btn" disabled={!selected && !selectedAnnotation} onClick={removeSelected}>Delete</button>
          </div>
        </section>
        <section className="toolbar-group" aria-label="Equipment">
          <span className="toolbar-group-title">Equipment</span>
          <div className="toolbar-row toolbar-equip">{palette.map(({ kind, label }) => <button className="toolbar-equip-item" key={kind} draggable onDragStart={(event) => {
            event.dataTransfer.setData("application/voltengine-element", kind);
            event.dataTransfer.effectAllowed = "move";
          }} onClick={() => addElement(kind)} title={`Click or drag to add ${label}`}>
            <span className={`symbol-frame symbol-${kind}`}><SymbolIcon kind={kind} size={30} /></span><span>{label}</span>
          </button>)}</div>
        </section>
        <section className="toolbar-group" aria-label="Analysis">
          <span className="toolbar-group-title">Analysis</span>
          <div className="toolbar-row">
            <button className="toolbar-btn accent-outline" disabled={busy} onClick={() => void runStudy("load-flow")}>Run Load Flow</button>
            <button className="toolbar-btn" disabled={busy} onClick={() => void runStudy("short-circuit")}>Short Circuit</button>
            <select className="toolbar-select" aria-label="Fault type" value={faultType} onChange={(event) => setFaultType(event.target.value as FaultType)} title="Fault type for short-circuit, duty and motor-start studies">
              <option value="3ph">3-phase</option><option value="1ph">1-phase</option><option value="2ph">2-phase</option>
            </select>
            <select className="toolbar-select" aria-label="Fault case" value={faultCase} onChange={(event) => setFaultCase(event.target.value as FaultCase)} title="Maximum or minimum fault level case">
              <option value="max">Max fault</option><option value="min">Min fault</option>
            </select>
          </div>
        </section>
        <section className="toolbar-group" aria-label="Export">
          <span className="toolbar-group-title">Export</span>
          <div className="toolbar-row">
            <button className="toolbar-btn" disabled={busy} onClick={() => void generateBom()} title="Bill of materials + costing from the active Standards Pack rates">BOM</button>
            <button className="toolbar-btn" disabled={busy} onClick={() => void exportReport()} title="Compliance report (HTML) from the active Standards Pack template">Report</button>
            <button className="toolbar-btn" disabled={busy} onClick={() => void exportReportPdf()} title="Compliance report (PDF) from the active Standards Pack template">PDF</button>
            <button className="toolbar-btn" disabled={busy} onClick={() => void downloadDocx()} title="Engineering report (DOCX) from the active Standards Pack rates">DOCX</button>
            <button className="toolbar-btn" disabled={busy} onClick={() => void exportRaw()} title="PSS/E RAW v36 text export">RAW</button>
            <button className="toolbar-btn" disabled={busy} onClick={() => void exportXlsx()} title="Study results workbook (.xlsx): load flow + short circuit">XLSX</button>
            <button className="toolbar-btn" onClick={() => void downloadSld("svg")} title="Single-line diagram (.svg)">SLD SVG</button>
            <button className="toolbar-btn" onClick={() => void downloadSld("png")} title="Single-line diagram (.png, 2x)">SLD PNG</button>
            <button className="toolbar-btn" disabled={busy} onClick={() => void downloadSldPdf()} title="Single-line diagram (PDF, server-rendered; load-flow overlay when results exist)">SLD PDF</button>
            <button className="toolbar-btn" disabled={busy} onClick={() => void autoLayout()} title="Auto-layout with ELK">Auto-layout</button>
          </div>
        </section>
        <section className="toolbar-group" aria-label="Help">
          <span className="toolbar-group-title">Help</span>
          <div className="toolbar-row">
            <button className="toolbar-btn" onClick={() => setCommandOpen(true)}>Commands <kbd>Ctrl K</kbd></button>
            <button className="toolbar-btn" onClick={() => setTheme(theme === "light" ? "dark" : "light")}>{theme === "light" ? "Dark theme" : "Light theme"}</button>
            <div className="symbol-toggle" role="group" aria-label="Symbol style">
              <button aria-pressed={symbolStyle === "iec"} onClick={() => setSymbolStyle("iec")} title="IEC 60617 symbols">IEC 60617</button>
              <button aria-pressed={symbolStyle === "ieee"} onClick={() => setSymbolStyle("ieee")} title="IEEE 315 symbols">IEEE 315</button>
            </div>
          </div>
        </section>
      </div>
      <input ref={fileInput} hidden type="file" accept=".json,.volt.json" onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) void handleOpenedFile(file);
        event.currentTarget.value = "";
      }} />
      <div className="workspace">
        <aside className="left-panel">
          <section className="project-card">
            <div className="eyebrow">PROJECT</div>
            <div className="project-name">{grid.name || grid.id}</div>
            <div className="project-meta">{grid.frequency_hz ?? 50} Hz <span>·</span> {grid.sn_mva ?? 100} MVA base</div>
            <div className="count-grid">{[
              ["Buses", grid.buses?.length], ["Branches", (grid.lines?.length ?? 0) + (grid.transformers?.length ?? 0)],
              ["Loads", grid.loads?.length], ["Sources", (grid.external_grids?.length ?? 0) + (grid.generators?.length ?? 0) + (grid.static_generators?.length ?? 0)],
            ].map(([label, count]) => <div key={label}><b>{count ?? 0}</b><span>{label}</span></div>)}</div>
          </section>
          <nav className="stepper" aria-label="Project sections">
            {[["Setup", "sec-setup"], ["Model", "sec-model"], ["Analysis", "sec-analysis"], ["Outputs", "sec-outputs"], ["Project Git", "sec-git"], ["MCP Tools", "sec-mcp"]].map(([label, id], index) => (
              <button key={id} onClick={() => { const el = document.getElementById(id); if (el instanceof HTMLDetailsElement) el.open = true; scrollToId(id); }}><span className="step-n">{index + 1}</span>{label}</button>
            ))}
          </nav>
          <section className="pack-manager-section" id="sec-setup">
            <div className="section-heading"><span>STANDARDS PACKS</span><button className="mini-button" onClick={() => void refreshPacks()} title="Re-read packs from the solver">↻</button></div>
            <div className="pack-list">{packInfos.map((pack) => (
              <button key={pack.id} className={`pack-row ${pack.id === packId ? "active" : ""}`} onClick={() => applyPack(pack)}>
                <span className="pack-row-title">{pack.title}</span>
                <span className="pack-row-meta">{pack.id}{pack.version ? ` · v${pack.version}` : ""}{pack.frequency_hz ? ` · ${pack.frequency_hz} Hz` : ""}{pack.sha256 ? ` · #${pack.sha256.slice(0, 8)}` : ""}{pack.currencies?.length ? ` · ${pack.currencies.join("/")}` : ""}</span>
              </button>
            ))}</div>
            <div className="pack-manager-note">{packsFromSolver ? "Loaded from solver · click to activate" : "Solver offline — built-in list"}{activePack?.sha256 ? ` · active #${activePack.sha256.slice(0, 8)}` : ""}</div>
            <label className="study-field"><span>Catalog search</span><input value={catalogQuery} onChange={(event) => setCatalogQuery(event.target.value)} placeholder="e.g. 95 mm² cable, MCCB, Dyn11…" onKeyDown={(event) => { if (event.key === "Enter") void searchCatalog(); }} /></label>
            <label className="study-field"><span>Catalog kind</span><select value={catalogKind} onChange={(event) => setCatalogKind(event.target.value)}><option value="">All kinds</option>{["cables", "transformers", "breakers", "inverters", "generators", "storage", "shunts"].map((kind) => <option key={kind} value={kind}>{kind}</option>)}</select></label>
            <div className="study-file-actions">
              <button disabled={busy} onClick={() => void searchCatalog()}>Search catalog</button>
            </div>
            {catalogHits.length > 0 && <div>{catalogHits.map((hit, index) => (
              <button key={`${String(hit.id ?? "hit")}-${index}`} className="pack-row" title={JSON.stringify(hit)} onClick={() => select(hit.id as string)}>
                <span className="pack-row-title">{String(hit.id ?? "—")}</span>
                <span className="pack-row-meta">{String(hit.kind ?? "")} · {String(hit.name ?? "")}</span>
              </button>))}</div>}
            {catalogHits.length === 0 && <div className="pack-manager-note">Search the active pack catalog (cables, transformers, breakers…); click a hit to select it in the project if it matches an element id.</div>}
          </section>
          <details className="project-section side-details" id="sec-project" open>
            <summary className="section-heading"><span>Project</span><span className="eyebrow">{voltProjectDir ? "Folder" : "No folder"}</span></summary>
            {!voltProjectDir && <div className="pack-manager-note">Open a file inside a .volt project folder to browse scenarios.</div>}
            {voltProjectDir && !projectSummary && <>
              <div className="pack-manager-note">Not a VoltEngine project yet.</div>
              <div className="project-actions">
                <button disabled={projectBusy} onClick={() => void createProject()}>Create project</button>
              </div>
            </>}
            {voltProjectDir && projectSummary && <div className="project-explorer">
              <div className="project-name-small">{projectSummary.name}</div>
              <div className="project-pack-line">{projectSummary.pack.id
                ? <>Pack pin: <span className="mono">{projectSummary.pack.id}</span>{projectSummary.pack.version ? ` · v${projectSummary.pack.version}` : ""}{projectSummary.pack.sha256 ? ` · #${projectSummary.pack.sha256.slice(0, 8)}` : ""}</>
                : "No pack pinned"}</div>
              <div className="project-scenarios">
                {projectSummary.scenarios.map((scenario) => {
                  const isActive = scenario.id === projectSummary.active_scenario;
                  return <div className="project-scenario-row" key={scenario.id}>
                    <div className="project-scenario-main">
                      <span className="project-scenario-name">{scenario.name || scenario.id}{isActive && <span className="project-active-marker">active</span>}</span>
                      <span className="project-scenario-meta">{scenario.error
                        ? <span className="project-scenario-error">{scenario.error}</span>
                        : `${scenario.buses ?? 0} buses · ${scenario.loads ?? 0} loads · ${scenario.lines ?? 0} lines · ${scenario.transformers ?? 0} transformers`}</span>
                    </div>
                    <div className="project-scenario-buttons">
                      <button disabled={projectBusy} onClick={() => void openProjectScenario(scenario.id)}>Open</button>
                      {!isActive && <button disabled={projectBusy} onClick={() => void activateScenario(scenario.id)}>Set active</button>}
                      <button disabled={projectBusy || projectSummary.scenarios.length <= 1} onClick={() => void removeScenario(scenario.id)}>Delete</button>
                    </div>
                  </div>;
                })}
                {projectSummary.scenarios.length === 0 && <div className="pack-manager-note">No scenarios yet — save the current grid as the first one below.</div>}
              </div>
              <div className="project-actions">
                <button disabled={projectBusy || !projectSummary.active_scenario} onClick={() => void saveToActiveScenario()}>Save grid to active scenario</button>
                <button disabled={projectBusy} onClick={() => void refreshProjectSummary()}>Refresh</button>
              </div>
              <div className="project-new-scenario">
                <input type="text" placeholder="New scenario name" value={newScenarioName} onChange={(event) => setNewScenarioName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void createScenarioFromGrid(); }} aria-label="New scenario name" />
                <button disabled={projectBusy} onClick={() => void createScenarioFromGrid()}>New scenario</button>
              </div>
            </div>}
            <form
              className="project-search"
              onSubmit={(event) => {
                event.preventDefault();
                void runProjectSearch();
              }}
            >
              <input
                id="project-search-input"
                type="text"
                placeholder="Search project elements"
                value={projectQuery}
                onChange={(event) => setProjectQuery(event.target.value)}
                aria-label="Search project elements"
              />
              <button type="submit" disabled={projectBusy}>Search</button>
            </form>
            {projectSearch && <div className="project-search-results">
              {projectSearch.matches.length === 0 && <div className="project-search-empty">No matches for “{projectSearch.query}”.</div>}
              {projectSearch.matches.slice(0, 15).map((match, index) => (
                <button
                  type="button"
                  className="project-search-row"
                  key={`${match.scenario_id ?? ""}-${match.list}-${match.id}-${index}`}
                  onClick={() => void openSearchMatch(match)}
                >
                  {match.scenario_id ?? "current"} · {match.list} · {match.id} — {match.name || match.id}
                </button>
              ))}
              {(projectSearch.truncated || projectSearch.matches.length > 15) && <div className="project-search-more">+ more matches — refine your query</div>}
            </div>}
            <div className="pack-install-block">
              <div className="pack-install-title">Standards pack</div>
              <div className="pack-install-row">
                <input type="text" placeholder="Pack folder or .zip path" value={packSource} onChange={(event) => setPackSource(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void installPackFromSource(); }} aria-label="Pack source path" />
              </div>
              <label className="pack-force-label"><input type="checkbox" checked={packForce} onChange={(event) => setPackForce(event.target.checked)} /> Replace existing (force)</label>
              <div className="project-actions">
                <button disabled={projectBusy || !packSource.trim()} onClick={() => void installPackFromSource()}>Install pack</button>
                <button disabled={projectBusy || !(projectSummary?.pack.id || projectSummary?.installed_packs?.[0]?.id)} onClick={() => void rollbackInstalledPack()}>Roll back</button>
              </div>
              {projectSummary?.installed_packs?.length ? <div className="pack-manager-note">Installed: {projectSummary.installed_packs.map((pack) => pack.id).join(", ")}</div> : null}
            </div>
          </details>
          <details className="git-section side-details" id="sec-git">
            <summary className="section-heading"><span>Project Git</span><span className="eyebrow">{projectFolder ? "Folder" : "No file path"}</span></summary>
            <div className="git-status-line">{gitStatusLine(gitStatus)}</div>
            {projectFolder ? <div className="git-actions">
              <button disabled={gitBusy || gitStatus?.is_repo} onClick={() => void gitInit()}>Init repo</button>
              <button disabled={gitBusy || !gitStatus?.is_repo} onClick={() => void gitCommit()}>Commit snapshot</button>
            </div> : <div className="pack-manager-note">Open or save a file in the desktop app to version its folder with Git.</div>}
            {projectFolder && <div className="git-branch-controls">
              <div className="git-branch-row">
                <select
                  value={gitBranchToSwitch}
                  disabled={gitBusy || !gitBranches || gitBranches.branches.length === 0}
                  onChange={(event) => setSelectedGitBranch(event.target.value)}
                  aria-label="Git branch"
                >
                  {(gitBranches?.branches ?? []).map((branch) => (
                    <option key={branch.name} value={branch.name}>{branch.name}{branch.current ? " (current)" : ""}</option>
                  ))}
                </select>
                <button disabled={gitBusy || !gitBranchToSwitch} onClick={() => void switchGitBranch()}>Switch</button>
              </div>
              <div className="git-branch-row">
                <input
                  type="text"
                  placeholder="New branch name"
                  value={newBranchName}
                  onChange={(event) => setNewBranchName(event.target.value)}
                  onKeyDown={(event) => { if (event.key === "Enter") void createBranch(); }}
                  aria-label="New branch name"
                />
                <button disabled={gitBusy || !newBranchName.trim()} onClick={() => void createBranch()}>Create branch</button>
              </div>
              <div className="git-actions">
                <button disabled={gitBusy || !gitStatus?.is_repo} onClick={() => void showGitDiff()}>Show changes vs HEAD</button>
              </div>
            </div>}
            {gitDiff && <div className="git-diff">
              {gitDiff.files.length === 0 && gitDiff.new_files.length === 0 && <div className="git-diff-empty">No changes vs HEAD.</div>}
              {gitDiff.files.map((fileEntry, fileIndex) => (
                <div className="git-diff-file" key={`${fileEntry.file}-${fileIndex}`}>
                  <div className="git-diff-file-name">{fileEntry.file}{fileEntry.deleted ? " (deleted)" : ""}</div>
                  {fileEntry.diff?.summary && <div className="git-diff-summary">{fileEntry.diff.summary}</div>}
                  {fileEntry.deleted && <div className="git-diff-row">Deleted file</div>}
                  {!fileEntry.deleted && fileEntry.diff && <>
                    {Object.entries(fileEntry.diff.grid_changes ?? {}).map(([field, change]) => (
                      <div className="git-diff-row" key={`grid-${field}`}>{field}: {formatDiffValue(change.old)} → {formatDiffValue(change.new)}</div>
                    ))}
                    {(fileEntry.diff.added ?? []).map((entry, index) => (
                      <button type="button" className="git-diff-row" key={`added-${entry.list}-${entry.id}-${index}`} onClick={() => select(entry.id)}>
                        {entry.id} ({entry.list}): added{entry.name ? ` — ${entry.name}` : ""}
                      </button>
                    ))}
                    {(fileEntry.diff.removed ?? []).map((entry, index) => (
                      <div className="git-diff-row" key={`removed-${entry.list}-${entry.id}-${index}`}>
                        {entry.id} ({entry.list}): removed{entry.name ? ` — ${entry.name}` : ""}
                      </div>
                    ))}
                    {(fileEntry.diff.changed ?? []).flatMap((entry, entryIndex) => {
                      const changes = Object.entries(entry.changes ?? {});
                      if (changes.length === 0) {
                        return [
                          <button type="button" className="git-diff-row" key={`changed-${entry.list}-${entry.id}-${entryIndex}`} onClick={() => select(entry.id)}>
                            {entry.id} ({entry.list}): (moved)
                          </button>,
                        ];
                      }
                      return changes.map(([param, change]) => (
                        <button type="button" className="git-diff-row" key={`changed-${entry.list}-${entry.id}-${entryIndex}-${param}`} onClick={() => select(entry.id)}>
                          {entry.id} ({entry.list}): {param} {formatDiffValue(change.old)} → {formatDiffValue(change.new)}{entry.moved ? " (moved)" : ""}
                        </button>
                      ));
                    })}
                  </>}
                </div>
              ))}
              {gitDiff.new_files.map((file, index) => (
                <div className="git-diff-row" key={`new-${file}-${index}`}>New file: {file}</div>
              ))}
            </div>}
          </details>
          <details className="mcp-section side-details" id="sec-mcp">
            <summary className="section-heading"><span>Automation · MCP</span><span className="eyebrow">volt-mcp</span></summary>
            <div className="tool-list">{MCP_TOOLS.map((tool) => (
              <div key={tool.name} className="tool-row">
                <div><div className="tool-name">{tool.name}</div><div className="tool-desc">{tool.description}</div></div>
                <button disabled={busy} onClick={() => void runMcpTool(tool.name)}>Run</button>
              </div>
            ))}</div>
            <div className="pack-manager-note">Same tools are exposed to external agents by the <span className="tool-inline">volt-mcp</span> stdio MCP server.</div>
          </details>
          <section className="studies-section" id="sec-analysis">
            <div className="section-heading"><span>Studies &amp; checks</span></div>
            <div className="study-controls">
              <label className="study-field"><span>Target bus</span><select value={resolvedTargetBusId()} onChange={(event) => setTargetBusId(event.target.value)}>{busChoices.map((id) => <option key={id} value={id}>{id}</option>)}</select></label>
              <label className="study-field"><span>Motor (kVA)</span><input type="number" step="any" min="0" value={motorKva} onChange={(event) => setMotorKva(event.target.value)} /></label>
            </div>
            <div className="tool-list">{STUDY_ACTIONS.map((study) => (
              <div key={study.id} className="tool-row">
                <div><div className="tool-name study-name">{study.label}</div><div className="tool-desc">{study.description}</div></div>
                <button disabled={busy} onClick={() => void runAnalysis(study.id)}>Run</button>
              </div>
            ))}</div>
            <div className="study-controls">
              <label className="study-field"><span>Kind</span>
                <select value={lineConstants.kind} onChange={(event) => setLineConstants({ ...lineConstants, kind: event.target.value as LineConstantsForm["kind"] })}>
                  <option value="overhead">overhead</option>
                  <option value="cable">cable</option>
                </select>
              </label>
              <button className="toolbar-btn" onClick={() => setLineConstants(LINE_CONSTANT_PRESETS.overhead)}>Preset: 11 kV ACSR</button>
              <button className="toolbar-btn" onClick={() => setLineConstants(LINE_CONSTANT_PRESETS.cable)}>Preset: 95 mm² XLPE</button>
            </div>
            {lineConstants.kind === "overhead" ? (
              <div className="study-controls">
                {lineConstantNumberField("Frequency (Hz)", lineConstants.frequency_hz, (next) => updateLineConstantsField("frequency_hz", next))}
                {lineConstantNumberField("Conductor radius (m)", lineConstants.conductor_radius_m, (next) => updateLineConstantsField("conductor_radius_m", next))}
                {lineConstantNumberField("GMR (m)", lineConstants.gmr_m, (next) => updateLineConstantsField("gmr_m", next))}
                {lineConstantNumberField("Resistance (Ω/km)", lineConstants.resistance_ohm_per_km, (next) => updateLineConstantsField("resistance_ohm_per_km", next))}
                {lineConstantNumberField("Earth resistivity (Ω·m)", lineConstants.earth_resistivity_ohm_m, (next) => updateLineConstantsField("earth_resistivity_ohm_m", next))}
                {lineConstantNumberField("Temperature (°C)", lineConstants.temperature_c, (next) => updateLineConstantsField("temperature_c", next))}
                {lineConstantNumberField("Reference temp (°C)", lineConstants.reference_temperature_c, (next) => updateLineConstantsField("reference_temperature_c", next))}
                {lineConstantNumberField("Temp coefficient (1/°C)", lineConstants.temp_coefficient_per_c, (next) => updateLineConstantsField("temp_coefficient_per_c", next))}
                {lineConstants.positions.map((_, index) => (
                  <span key={index}>
                    {lineConstantNumberField(`Phase ${index + 1} x (m)`, lineConstants.positions[index]?.[0] ?? null, (next) => updateLineConstantsPosition(index, 0, next ?? (lineConstants.positions[index]?.[0] ?? 0)))}
                    {lineConstantNumberField(`Phase ${index + 1} y (m)`, lineConstants.positions[index]?.[1] ?? null, (next) => updateLineConstantsPosition(index, 1, next ?? (lineConstants.positions[index]?.[1] ?? 0)))}
                  </span>
                ))}
              </div>
            ) : (
              <div className="study-controls">
                {lineConstantNumberField("Frequency (Hz)", lineConstants.frequency_hz, (next) => updateLineConstantsField("frequency_hz", next))}
                {lineConstantNumberField("Conductor area (mm²)", lineConstants.conductor_area_mm2, (next) => updateLineConstantsField("conductor_area_mm2", next))}
                {lineConstantNumberField("Insulation thickness (m)", lineConstants.insulation_thickness_m, (next) => updateLineConstantsField("insulation_thickness_m", next))}
                {lineConstantNumberField("Relative permittivity", lineConstants.relative_permittivity, (next) => updateLineConstantsField("relative_permittivity", next))}
                {lineConstantNumberField("Resistance at reference (Ω/km)", lineConstants.resistance_ohm_per_km_at_reference, (next) => updateLineConstantsField("resistance_ohm_per_km_at_reference", next))}
                {lineConstantNumberField("Temperature (°C)", lineConstants.temperature_c, (next) => updateLineConstantsField("temperature_c", next))}
                {lineConstantNumberField("Reference temp (°C)", lineConstants.reference_temperature_c, (next) => updateLineConstantsField("reference_temperature_c", next))}
                {lineConstantNumberField("Temp coefficient (1/°C)", lineConstants.temp_coefficient_per_c, (next) => updateLineConstantsField("temp_coefficient_per_c", next))}
              </div>
            )}
            <div className="study-file-actions">
              <button disabled={busy} onClick={() => rawInput.current?.click()}>Import PSS/E RAW…</button>
              <button disabled={busy} onClick={() => compareInput.current?.click()}>Compare with file…</button>
            </div>
            <input ref={rawInput} hidden type="file" accept=".raw,.txt" onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importRawFile(file);
              event.currentTarget.value = "";
            }} />
            <input ref={compareInput} hidden type="file" accept=".json,.volt.json" onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void compareWithFile(file);
              event.currentTarget.value = "";
            }} />
            <div className="pack-manager-note">Results open in the Studies tab below. Fault type/case in the Analysis toolbar group drives SC, duty and motor studies.</div>
          </section>
          <section className="pack-manager-section" id="sec-outputs">
            <div className="section-heading"><span>Outputs</span><span className="eyebrow">from active pack</span></div>
            <label className="study-field"><span>BOM currency</span><select value={bomCurrency} onChange={(event) => setBomCurrency(event.target.value)}><option value="">Pack default</option>{packCurrencies.map((currency) => <option key={currency} value={currency}>{currency}</option>)}</select></label>
            <div className="study-file-actions">
              <button disabled={busy} onClick={() => void generateBom()}>Bill of materials</button>
              <button disabled={busy} onClick={() => void exportBomFile("xlsx")}>BOM (XLSX)</button>
              <button disabled={busy} onClick={() => void exportBomFile("csv")}>BOM (CSV)</button>
              <button disabled={busy} onClick={() => void exportReport()}>Report (HTML)</button>
              <button disabled={busy} onClick={() => void runDashboard()} title="Pass/fail checks from the active pack rules (load flow + short circuit)">Dashboard</button>
              <button disabled={busy} onClick={() => void exportReportPdf()}>Report (PDF)</button>
              <button disabled={busy} onClick={() => void downloadDocx()}>Report (DOCX)</button>
              <button disabled={busy} onClick={() => void exportRaw()}>PSS/E RAW</button>
              <button disabled={busy} onClick={() => void exportDxf()} title="SLD layout as DXF (export only)">DXF</button>
              <button disabled={busy} onClick={() => void exportXlsx()}>Results (XLSX)</button>
            </div>
            <label className="study-field"><span>Pack dir</span><input value={ratePackDir} onChange={(event) => setRatePackDir(event.target.value)} placeholder="Pack directory path on this machine" /></label>
            <label className="study-field"><span>Rate item id</span><input value={rateItemId} onChange={(event) => setRateItemId(event.target.value)} placeholder="Rate-card item id" /></label>
            <label className="study-field"><span>Material cost</span><input type="number" step="any" value={rateMaterialCost} onChange={(event) => setRateMaterialCost(event.target.value)} /></label>
            <label className="study-field"><span>Installation cost</span><input type="number" step="any" value={rateInstallationCost} onChange={(event) => setRateInstallationCost(event.target.value)} /></label>
            <div className="study-file-actions">
              <button disabled={busy || !ratePackDir.trim() || !rateItemId.trim()} onClick={() => void updatePackRate()}>Update rate</button>
            </div>
            <div className="pack-manager-note">Updates one rate-card item in the pack directory on the solver machine (BOM currency above, else the pack default). The pack list does not expose server paths, so enter the directory explicitly.</div>
            <label className="study-field"><span>Library file</span><input value={libraryPath} onChange={(event) => setLibraryPath(event.target.value)} placeholder="Path to .json/.csv library file" /></label>
            <label className="study-field"><span>Library kind</span><select value={libraryKind} onChange={(event) => setLibraryKind(event.target.value)}>{["cables", "transformers", "breakers", "inverters"].map((kind) => <option key={kind} value={kind}>{kind}</option>)}</select></label>
            <div className="study-file-actions">
              <button disabled={busy || !ratePackDir.trim() || !libraryPath.trim()} onClick={() => void runLibrary("export")}>Export library</button>
              <button disabled={busy || !ratePackDir.trim() || !libraryPath.trim()} onClick={() => void runLibrary("import")}>Import library</button>
            </div>
            <div className="pack-manager-note">Team catalog library (JSON/CSV): export writes the pack's records; import merges validated records into that catalog (existing ids skipped).</div>
          </section>
          <section className="palette-section" id="sec-model">
            <div className="section-heading"><span>Symbols</span><span className="eyebrow">IEC 60617 · drag to canvas</span></div>
            <div className="palette-grid">{palette.map(({ kind, label }) => <button className="palette-item" key={kind} draggable onDragStart={(event) => {
              event.dataTransfer.setData("application/voltengine-element", kind);
              event.dataTransfer.effectAllowed = "move";
            }} onClick={() => addElement(kind)} title={`Click or drag to add ${label}`}>
              <span className={`symbol-frame symbol-${kind}`}><SymbolIcon kind={kind} size={32} /></span><span>{label}</span>
            </button>)}</div>
          </section>
          <div className="sidebar-footer">VoltGrid v1.0 · local project file</div>
        </aside>
        <main className="center-panel">
          <div className="canvas-tabs" role="tablist" aria-label="Canvas views">
            <button className={`canvas-tab${modeTab === "home" ? " active" : ""}`} onClick={() => setModeTab("home")}>Overview</button>
            <button className={`canvas-tab${modeTab !== "home" ? " active" : ""}`} onClick={() => setModeTab(annotationsMode ? "annotations" : "sld")}><span className="tab-file-dot" />{currentFileName || "untitled.volt.json"}</button>
            <button className={`canvas-tab${modeTab !== "home" && activeTab === "Results" && resultKind === "load_flow" ? " active" : ""}`} onClick={() => { setModeTab("sld"); setActiveTab("Results"); if (resultKind !== "load_flow") void runStudy("load-flow"); }}>Load Flow</button>
            <button className={`canvas-tab${modeTab !== "home" && activeTab === "Results" && resultKind === "short_circuit" ? " active" : ""}`} onClick={() => { setModeTab("sld"); setActiveTab("Results"); if (resultKind !== "short_circuit") void runStudy("short-circuit"); }}>Short Circuit</button>
            <button className="canvas-tab" disabled={busy} onClick={() => void generateBom()}>BOM</button>
            <button className={`canvas-tab${modeTab !== "home" && activeTab === "Data" ? " active" : ""}`} onClick={() => { setModeTab("sld"); setActiveTab("Data"); }}>Data</button>
          </div>
          <div className="workspace-tabs" role="tablist" aria-label="Workspace tabs">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              const label = isActive
                ? currentFileName ?? grid.name ?? grid.id
                : tab.fileName ?? tab.grid.name ?? tab.grid.id;
              const isDirty = isActive ? dirty : tab.dirty;
              return (
                <div className={`workspace-tab${isActive ? " active" : ""}`} key={tab.id} role="presentation">
                  <button
                    type="button"
                    className="workspace-tab-main"
                    role="tab"
                    aria-selected={isActive}
                    title={tab.filePath ?? label}
                    onClick={() => switchTab(tab.id)}
                  >
                    {isDirty && <span className="workspace-tab-dot" aria-label="Unsaved changes">●</span>}
                    <span className="workspace-tab-label">{label}</span>
                  </button>
                  <button
                    type="button"
                    className="workspace-tab-close"
                    aria-label={`Close ${label}`}
                    title="Close tab"
                    onClick={(event) => {
                      event.stopPropagation();
                      closeTab(tab.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
            <button type="button" className="workspace-tab-new" onClick={duplicateCurrentIntoTab}>+ New tab</button>
          </div>
          {modeTab === "home" ? (
            <div className="home-view">
              <div className="home-head">
                <span className="eyebrow">Overview</span>
                <h1>{grid.name || grid.id}</h1>
                <p>{currentFileName || "Unsaved grid"} · {grid.frequency_hz ?? 50} Hz · {grid.sn_mva ?? 100} MVA base{dirty ? " · unsaved changes" : ""}</p>
              </div>
              <div className="home-grid">
                <section className="home-card">
                  <h2>Project</h2>
                  <div className="home-counts">
                    <div><b>{grid.buses?.length ?? 0}</b><span>Buses</span></div>
                    <div><b>{(grid.lines?.length ?? 0) + (grid.transformers?.length ?? 0)}</b><span>Branches</span></div>
                    <div><b>{grid.loads?.length ?? 0}</b><span>Loads</span></div>
                    <div><b>{(grid.external_grids?.length ?? 0) + (grid.generators?.length ?? 0) + (grid.static_generators?.length ?? 0)}</b><span>Sources</span></div>
                  </div>
                  <div className="home-status-line" style={{ marginTop: 10 }}><span>{grid.annotations?.length ?? 0} annotation(s)</span><button className="mini-button" onClick={() => setModeTab("annotations")}>Open annotations</button></div>
                </section>
                <section className="home-card">
                  <h2>Solver &amp; standards pack</h2>
                  <div className="home-status-line"><span className={`pill ${solverStatus === "ready" ? "good" : solverStatus === "starting" ? "neutral" : "bad"}`}>{solverStatus === "ready" ? "Solver ready" : solverStatus === "starting" ? "Solver starting…" : "Solver offline"}</span></div>
                  <div className="home-row"><span>Active pack</span><span className="mono">{activePack?.title ?? packId}</span></div>
                  <div className="home-row"><span>Pack version</span><span className="mono">{activePack?.version ?? "—"}</span></div>
                  <div className="home-row"><span>Frequency</span><span className="mono">{activePack?.frequency_hz ?? grid.frequency_hz ?? 50} Hz</span></div>
                  <div className="home-row"><span>Checksum</span><span className="mono">{activePack?.sha256 ? `#${activePack.sha256.slice(0, 8)}` : packsFromSolver ? "—" : "built-in list"}</span></div>
                  <div className="home-actions" style={{ marginTop: 10 }}><button className="toolbar-btn" onClick={() => void refreshPacks()}>Re-read packs</button></div>
                </section>
                <section className="home-card">
                  <h2>Latest study</h2>
                  {results ? <>
                    <div className="home-status-line"><span className={`pill ${results.converged ? "good" : "bad"}`}>{resultKind === "load_flow" ? "Load flow" : "Short circuit"} {results.converged ? "converged" : "not converged"}</span></div>
                    <div className="home-row"><span>Violations</span><span className="mono">{violations.length}</span></div>
                    <div className="home-row"><span>Solver time</span><span className="mono">{elapsedLabel}</span></div>
                    <div className="home-row"><span>Pack</span><span className="mono">{[results.pack_id, results.pack_version].filter(Boolean).join(" · ") || "—"}</span></div>
                  </> : <>
                    <div className="home-status-line"><span className="pill neutral">No study results yet</span></div>
                    <p className="home-sub">Run a load flow to see bus voltages, branch loading and standards violations.</p>
                  </>}
                  <div className="home-actions" style={{ marginTop: 10 }}>
                    <button className="toolbar-btn accent-outline" disabled={busy} onClick={() => void runStudy("load-flow")}>Run Load Flow</button>
                    <button className="toolbar-btn" disabled={busy} onClick={() => void runStudy("short-circuit")}>Short Circuit</button>
                  </div>
                </section>
                <section className="home-card">
                  <h2>Quick actions</h2>
                  <div className="home-actions">
                    <button className="toolbar-btn" onClick={triggerOpen}>Open…</button>
                    <button className="toolbar-btn" onClick={() => void save(false)}>Save</button>
                    <button className="toolbar-btn" disabled={busy} onClick={() => void generateBom()}>BOM</button>
                    <button className="toolbar-btn" disabled={busy} onClick={() => void exportReportPdf()}>Report PDF</button>
                    <button className="toolbar-btn" disabled={busy} onClick={() => void exportXlsx()}>Results XLSX</button>
                    <button className="toolbar-btn" onClick={() => { setModeTab("sld"); setActiveTab("Data"); }}>Spreadsheet</button>
                  </div>
                </section>
                <section className="home-card">
                  <h2>Benchmarks</h2>
                  {benchmarks.map((name) => <div className="home-row" key={name}><span className="mono">{name}</span><button onClick={() => void loadBenchmark(name)}>Load</button></div>)}
                </section>
                <section className="home-card">
                  <h2>Annotations</h2>
                  <div className="home-big">{grid.annotations?.length ?? 0}</div>
                  <p className="home-sub">Free-text notes pinned to the diagram, saved inside the project file.</p>
                  <div className="home-actions" style={{ marginTop: 10 }}>
                    <button className="toolbar-btn" onClick={addNote}>Add note</button>
                    <button className="toolbar-btn" onClick={() => setModeTab("annotations")}>Manage notes</button>
                  </div>
                </section>
              </div>
            </div>
          ) : <>
            {annotationsMode && <div className="annotation-hint"><span>Annotation mode — double-click a note to edit it, drag to move. Notes save with the project file.</span><button onClick={addNote}>+ Add note</button></div>}
            <ReactFlowProvider><SldCanvas onDropElement={addElement} /></ReactFlowProvider>
            <div className="canvas-caption">
              <span className="caption-counts">{grid.buses?.length ?? 0} buses · {(grid.lines?.length ?? 0) + (grid.transformers?.length ?? 0)} branches · {results ? `${violations.length} model violation${violations.length === 1 ? "" : "s"}` : "model check not run"} · {grid.frequency_hz ?? 50} Hz · {grid.annotations?.length ?? 0} note{(grid.annotations?.length ?? 0) === 1 ? "" : "s"}</span>
              <span className="canvas-legend"><span><i className="legend-dot normal-dot" />Normal</span><span><i className="legend-dot warning-dot" />Warning</span><span><i className="legend-dot critical-dot" />Critical</span></span>
            </div>
          </>}
        </main>
        <aside className="right-panel">
          <div className="panel-title">Properties <span>{selectedAnnotation ? selectedAnnotation.id : selected ? selected.element.id : "No selection"}</span></div>
          {selectedAnnotation ? <div className="inspector-content">
            <div className="selected-card"><div><b>Annotation</b><small>{selectedAnnotation.id} · {Math.round(selectedAnnotation.x ?? 0)}, {Math.round(selectedAnnotation.y ?? 0)}</small></div></div>
            <div className="property-list">
              <label className="property-field"><span>Note text</span>
                <textarea defaultValue={selectedAnnotation.text ?? ""} aria-label="Annotation text" onBlur={(event) => { if (event.target.value !== (selectedAnnotation.text ?? "")) updateGrid((model) => setAnnotationText(model, selectedAnnotation.id, event.target.value)); }} />
              </label>
            </div>
            <button className="delete-button" onClick={removeSelected}>Delete note <kbd>Del</kbd></button>
          </div> : selected ? <div className="inspector-content">
            <div className="selected-card"><span className={`symbol-frame symbol-${selected.kind}`}><SymbolIcon kind={selected.kind} size={34} /></span><div><b>{elementName(selected.element)}</b><small>{selected.kind.replace("_", " ")} · {selected.element.id}</small></div></div>
            <div className="property-list">{properties.map((spec) => {
              const chooseBus = ["bus", "from_bus", "to_bus", "hv_bus", "lv_bus"].includes(spec.key);
              const isBoolean = typeof spec.value === "boolean";
              return <label className="property-field" key={spec.key}><span>{spec.label}{spec.unit && <small>{spec.unit}</small>}</span>
                {chooseBus ? <select value={String(spec.value)} onChange={(event) => updateGrid((model) => updateProperty(model, selected.kind, selected.element.id, spec.key, event.target.value))}>{busChoices.map((id) => <option key={id} value={id}>{id}</option>)}</select>
                  : isBoolean ? <select value={String(spec.value)} onChange={(event) => updateGrid((model) => updateProperty(model, selected.kind, selected.element.id, spec.key, event.target.value))}><option value="true">Closed</option><option value="false">Open</option></select>
                    : <div className="input-unit"><input type={typeof spec.value === "number" ? "number" : "text"} step="any" value={String(spec.value)} onChange={(event) => updateGrid((model) => updateProperty(model, selected.kind, selected.element.id, spec.key, event.target.value))} /><small>{spec.unit}</small></div>}
              </label>;
            })}</div>
            <button className="inspector-action" onClick={rotateSelected}>Rotate symbol <kbd>R</kbd></button>
            <button className="delete-button" onClick={removeSelected}>Delete element <kbd>Del</kbd></button>
          </div> : <div className="empty-inspector"><span>◇</span><b>Select an element</b><p>Choose an equipment symbol on the diagram to inspect and edit its properties.</p></div>}
          {annotationsMode && !selectedAnnotation && <div className="annotation-list">
            <div className="section-heading"><span>Annotations</span><button className="mini-button" onClick={addNote}>+ Add note</button></div>
            {(grid.annotations ?? []).length === 0 && <div className="pack-manager-note">No notes yet. Add one, then drag it on the canvas and double-click to edit.</div>}
            {(grid.annotations ?? []).map((note) => (
              <div className="annotation-list-item" key={note.id}>
                <span className="ann-meta">{note.id} · {Math.round(note.x ?? 0)}, {Math.round(note.y ?? 0)}</span>
                <textarea defaultValue={note.text ?? ""} aria-label={`Annotation ${note.id}`} onBlur={(event) => { if (event.target.value !== (note.text ?? "")) updateGrid((model) => setAnnotationText(model, note.id, event.target.value)); }} />
                <button onClick={() => { select(note.id); setModeTab("annotations"); }}>Select on canvas</button>
                <button onClick={() => updateGrid((model) => deleteElement(model, note.id))}>Delete note</button>
              </div>
            ))}
          </div>}
        </aside>
      </div>
      <section className="bottom-drawer">
        <div className="drawer-tabs">{(["Results", "Problems", "Console", "Studies", "TCC", "Data"] as const).map((tab) => <button className={activeTab === tab ? "active" : ""} key={tab} onClick={() => setActiveTab(tab)}>{tab}{tab === "Problems" && violations.length > 0 && <span className="tab-count">{violations.length}</span>}{tab === "Studies" && analysis && <span className="tab-count study-dot">●</span>}{tab === "TCC" && tccReport && !tccReport.all_pairs_pass && <span className="tab-count">!</span>}</button>)}
          <span className={`study-status ${results?.converged ? "good" : results ? "bad" : ""}`}>{results ? `${resultKind === "load_flow" ? "Load flow" : "Short circuit"} ${results.converged ? "converged" : "not converged"} · ${elapsedLabel}` : "No study results"}</span>
          {results && (results.pack_id || results.pack_version) && <span className="study-pack">{[results.pack_id, results.pack_version].filter(Boolean).join(" · ")}</span>}
        </div>
        <div className="drawer-content">
          {activeTab === "Results" && <div className="results-table-wrap"><table><thead><tr>{[["type", "Element"], ["id", "ID"], ["value", resultKind === "short_circuit" ? "Ik''" : "Value"], ["extra", resultKind === "short_circuit" ? "Ip" : "Current"]].map(([key, title]) => <th key={key} onClick={() => {
            if (key !== "extra") { setSortAscending(sortKey === key ? !sortAscending : true); setSortKey(key); }
          }}>{title}{sortKey === key ? sortAscending ? " ↑" : " ↓" : ""}</th>)}</tr></thead><tbody>
              {resultRows.map((row) => <tr key={`${row.type}-${row.id}`} onClick={() => select(row.id)}><td>{row.type}</td><td className="mono">{row.id}</td><td className="mono">{row.values[0]}</td><td className="mono">{row.values[1]}</td></tr>)}
              {!results && <tr><td colSpan={4} className="empty-row">Run a study to see bus voltages, branch loading and short-circuit current.</td></tr>}
              {results && resultRows.length === 0 && <tr><td colSpan={4} className="empty-row">The solver returned no result rows.</td></tr>}
            </tbody></table></div>}
          {activeTab === "Problems" && <div className="problem-list">{violations.length ? violations.map((problem, index) => <button key={`${problem.element}-${problem.rule}-${index}`} className={`problem-row ${problem.severity}`} onClick={() => select(problem.element)}><span className="problem-level">{problem.severity}</span><b>{problem.element}</b><span>{problem.message}</span></button>) : <div className="drawer-empty">{results ? "No violations reported." : "Run a study to inspect standards violations."}</div>}</div>}
          {activeTab === "Console" && <div className="console-list">{logs.map((entry, index) => <div className={`console-line ${entry.level}`} key={`${entry.time}-${index}`}><time>{entry.time}</time><span>{entry.text}</span></div>)}</div>}
          {activeTab === "Studies" && (analysis
            ? <div className="analysis-wrap">
                <div className="analysis-head"><b>{analysis.title}</b><ul className="analysis-summary">{analysis.summary.map((line, index) => <li key={index}>{line}</li>)}</ul>{analysis.action === "arc_flash" && <button className="toolbar-btn" disabled={busy} onClick={() => void downloadArcLabels()}>NFPA 70E labels (PDF)</button>}</div>
                {analysisTable && <div className="results-table-wrap analysis-table"><table><thead><tr>{analysisTable.columns.map((col) => <th key={col}>{col}</th>)}</tr></thead><tbody>
                  {analysisTable.rows.slice(0, 200).map((row, index) => <tr key={index}>{analysisTable.columns.map((col) => <td className="mono" key={col}>{formatCell(row[col])}</td>)}</tr>)}
                </tbody></table></div>}
                {cableReport && <div className="cable-table-wrap"><table><thead><tr><th>Line</th><th>Load (A)</th><th>Current cable</th><th>Ampacity (A)</th><th>Drop %</th><th>SC min (mm²)</th><th>Proposal</th><th>Status</th><th></th></tr></thead><tbody>
                  {cableReport.rows.map((row) => (
                    <tr key={row.line_id} onClick={() => select(row.line_id)}>
                      <td className="mono">{row.line_id}</td>
                      <td className="mono">{row.current_a != null ? Math.round(row.current_a) : "—"}</td>
                      <td className="mono">{row.current_cable.size_mm2 > 0 ? `${row.current_cable.size_mm2} mm²` : row.current_cable.catalog_ref ?? "custom"}</td>
                      <td className="mono">{row.current_checks ? `${Math.round(row.current_checks.ampacity_a)}${row.current_checks.ampacity_ok ? "" : " !"}` : "—"}</td>
                      <td className="mono">{row.current_checks?.drop_percent != null ? row.current_checks.drop_percent.toFixed(2) : "—"}</td>
                      <td className="mono">{row.current_checks?.min_sc_mm2 != null ? Math.round(row.current_checks.min_sc_mm2) : "—"}</td>
                      <td className="mono">{row.proposed_cable ? `${row.proposed_cable.size_mm2} mm² (${row.proposed_cable.catalog_ref ?? "custom"})` : "—"}</td>
                      <td><span className={`pill ${row.status === "ok" ? "good" : row.status === "undersized" ? "bad" : "neutral"}`}>{row.status}</span></td>
                      <td>{row.proposed_cable && <button className="mini-button" onClick={(event) => { event.stopPropagation(); applyCable(row.line_id, cableReport); }}>Apply</button>}</td>
                    </tr>
                  ))}
                </tbody></table>
                {cableReport.notes && <div className="cable-notes">{cableReport.notes.map((note, index) => <p key={index}>{note}</p>)}</div>}
                </div>}
                <details className="analysis-json"><summary>Raw JSON</summary><pre>{JSON.stringify(analysis.payload, null, 2)}</pre></details>
              </div>
            : <div className="drawer-empty">Run an advanced study from the left panel (or MCP Tools) — contingency, time series, OPF, PV/QV, dynamics, harmonics, motor starting, arc flash and breaker duty land here.</div>)}
          {activeTab === "TCC" && <div className="tcc-wrap">
            <div className="tcc-head">
              <div>
                <b>Time–current coordination</b>
                <span>IEC 60255 / IEEE C37.112 inverse-time curves. Each pair is checked at the downstream relay bus fault current (assumed to flow through both relays); a relay does not trip at or below pickup.</span>
              </div>
              <button className="toolbar-btn accent-outline" disabled={tccBusy || relays.length === 0} onClick={() => void runTcc()}>{tccBusy ? "Running…" : "Run coordination"}</button>
            </div>
            <div className="tcc-form">
              <label><span>Bus</span><select value={relayBus || busChoices[0] || ""} onChange={(event) => setRelayBus(event.target.value)}>{busChoices.map((id) => <option key={id} value={id}>{id}</option>)}</select></label>
              <label><span>CT primary (A)</span><input type="number" step="any" min="1" value={relayCt} onChange={(event) => setRelayCt(event.target.value)} /></label>
              <label><span>Pickup (A)</span><input type="number" step="any" min="1" value={relayPickup} onChange={(event) => setRelayPickup(event.target.value)} /></label>
              <label><span>Curve</span><select value={relayCurve} onChange={(event) => setRelayCurve(event.target.value)}>{RELAY_CURVES.map((curve) => <option key={curve.id} value={curve.id}>{curve.label}</option>)}</select></label>
              <label><span>TMS</span><input type="number" step="0.05" min="0.05" value={relayTms} onChange={(event) => setRelayTms(event.target.value)} /></label>
              <button className="toolbar-btn" onClick={addRelay}>Add relay</button>
            </div>
            {relays.length === 0
              ? <div className="drawer-empty">No protection relays yet. Add one per protective device (feeder, transformer LV, MCC incomer…), then pair downstream → upstream devices and run coordination.</div>
              : <div className="tcc-relays">{relays.map((relay) => (
                  <div className="tcc-relay-row" key={relay.id}>
                    <span className="tcc-relay-id mono">{relay.id}</span>
                    <span className="tcc-relay-bus">{relay.bus}</span>
                    <select aria-label={`Curve for ${relay.id}`} value={relay.curve ?? "iec_standard_inverse"} onChange={(event) => updateRelay(relay.id, { curve: event.target.value })}>{RELAY_CURVES.map((curve) => <option key={curve.id} value={curve.id}>{curve.label}</option>)}</select>
                    <label className="tcc-slider"><span>Pickup {relay.pickup_a ?? 200} A</span><input type="range" min={10} max={Math.max(5000, relay.pickup_a ?? 0)} step={10} defaultValue={relay.pickup_a ?? 200} onPointerUp={(event) => updateRelay(relay.id, { pickup_a: Number(event.currentTarget.value) })} onBlur={(event) => updateRelay(relay.id, { pickup_a: Number(event.currentTarget.value) })} /></label>
                    <label className="tcc-slider"><span>TMS {(relay.tms ?? 0.5).toFixed(2)}</span><input type="range" min={0.05} max={2} step={0.05} defaultValue={relay.tms ?? 0.5} onPointerUp={(event) => updateRelay(relay.id, { tms: Number(event.currentTarget.value) })} onBlur={(event) => updateRelay(relay.id, { tms: Number(event.currentTarget.value) })} /></label>
                    <button className="mini-button" onClick={() => removeRelay(relay.id)}>Remove</button>
                  </div>
                ))}</div>}
            {relays.length >= 2 && <div className="tcc-form">
              <label><span>Downstream</span><select value={pairDownstream || relays[0].id} onChange={(event) => setPairDownstream(event.target.value)}>{relays.map((relay) => <option key={relay.id} value={relay.id}>{relay.id}</option>)}</select></label>
              <label><span>Upstream</span><select value={pairUpstream || relays[relays.length - 1].id} onChange={(event) => setPairUpstream(event.target.value)}>{relays.map((relay) => <option key={relay.id} value={relay.id}>{relay.id}</option>)}</select></label>
              <label><span>Required CTI (s)</span><input type="number" step="0.05" min="0.05" value={pairCti} onChange={(event) => setPairCti(event.target.value)} /></label>
              <button className="toolbar-btn" onClick={addCoordinationPair}>Add pair</button>
            </div>}
            {coordinationPairs.length > 0 && <div className="tcc-pairs">{coordinationPairs.map((pair) => (
              <span className="tcc-pair-chip" key={pair.id}>{pair.downstream_relay} → {pair.upstream_relay} · CTI ≥ {pair.required_cti_s ?? 0.3} s <button className="mini-button" onClick={() => removeCoordinationPair(pair.id)}>×</button></span>
            ))}</div>}
            {tccReport && tccDomains ? <div className="tcc-result">
              <svg className="tcc-plot" viewBox="0 0 720 360" role="img" aria-label="Time-current characteristic plot">
                {Array.from({ length: Math.floor(tccDomains.x.max) - Math.ceil(tccDomains.x.min) + 1 }, (_, i) => Math.ceil(tccDomains.x.min) + i).map((dec) => {
                  const x = 44 + ((dec - tccDomains.x.min) / (tccDomains.x.max - tccDomains.x.min)) * 632;
                  const value = Math.pow(10, dec);
                  return <g key={`x${dec}`}><line x1={x} y1={44} x2={x} y2={316} className="tcc-gridline" /><text x={x} y={336} textAnchor="middle" className="tcc-axis-label">{value >= 1000 ? `${value / 1000}k` : value}</text></g>;
                })}
                {Array.from({ length: Math.floor(tccDomains.y.max) - Math.ceil(tccDomains.y.min) + 1 }, (_, i) => Math.ceil(tccDomains.y.min) + i).map((dec) => {
                  const y = 44 + (1 - (dec - tccDomains.y.min) / (tccDomains.y.max - tccDomains.y.min)) * 272;
                  const value = Math.pow(10, dec);
                  return <g key={`y${dec}`}><line x1={44} y1={y} x2={676} y2={y} className="tcc-gridline" /><text x={38} y={y + 4} textAnchor="end" className="tcc-axis-label">{value >= 1000 ? `${value / 1000}k` : value}</text></g>;
                })}
                {tccReport.relays.map((row, index) => (
                  <path key={row.id} d={curvePath(tccReport.curves[row.id] ?? [], tccDomains, 720, 360, 44)} fill="none" stroke={TCC_PLOT_COLORS[index % TCC_PLOT_COLORS.length]} strokeWidth={2} />
                ))}
                <text x={360} y={356} textAnchor="middle" className="tcc-axis-title">Fault current (A)</text>
                <text x={14} y={180} textAnchor="middle" className="tcc-axis-title" transform="rotate(-90 14 180)">Operating time (s)</text>
              </svg>
              <div className="tcc-legend">
                {tccReport.relays.map((row, index) => (
                  <span key={row.id}><i style={{ background: TCC_PLOT_COLORS[index % TCC_PLOT_COLORS.length] }} /><b>{row.id}</b> {row.name !== row.id ? `(${row.name}) ` : ""}@{row.bus} · pickup {row.pickup_a} A · TMS {row.tms} — {row.fault_current_a != null ? `${Math.round(row.fault_current_a)} A → ${row.operating_time_s != null ? `${row.operating_time_s.toFixed(3)} s` : "no trip (below pickup)"}` : "no fault current"}</span>
                ))}
              </div>
              {tccReport.pairs.length > 0 && <div className="tcc-table-wrap"><table><thead><tr><th>Downstream → Upstream</th><th>Fault bus</th><th>Downstream (s)</th><th>Upstream (s)</th><th>Margin (s)</th><th>Required (s)</th><th>Status</th></tr></thead><tbody>
                {tccReport.pairs.map((pair) => <tr key={pair.id}><td className="mono">{pair.downstream_relay} → {pair.upstream_relay}</td><td className="mono">{pair.fault_bus}</td><td className="mono">{pair.downstream_time_s != null ? pair.downstream_time_s.toFixed(3) : "—"}</td><td className="mono">{pair.upstream_time_s != null ? pair.upstream_time_s.toFixed(3) : "—"}</td><td className="mono">{pair.margin_s != null ? pair.margin_s.toFixed(3) : "—"}</td><td className="mono">{pair.required_cti_s.toFixed(2)}</td><td><span className={`pill ${pair.pass ? "good" : "bad"}`}>{pair.pass ? "PASS" : "FAIL"}</span></td></tr>)}
              </tbody></table></div>}
            </div> : <div className="drawer-empty">{relays.length ? "Press “Run coordination” to plot the relay curves and check CTI margins." : ""}</div>}
          </div>}
          {activeTab === "Data" && <div className="data-wrap">
            <div className="data-note">Spreadsheet bulk edit — click a cell, type, then Tab/Enter to commit. Changes apply to the diagram grid (undo with Ctrl Z).</div>
            {sheetTable("Buses", "bus", [["vn_kv", "kV"]])}
            {sheetTable("Transformers", "transformer", [["sn_mva", "MVA"], ["vk_percent", "vk %"], ["vkr_percent", "vkr %"]])}
            {sheetTable("Lines / cables", "line", [["length_km", "km"], ["r_ohm_per_km", "R Ω/km"], ["x_ohm_per_km", "X Ω/km"], ["max_i_ka", "Imax kA"]])}
            {sheetTable("Loads", "load", [["p_mw", "P MW"], ["q_mvar", "Q Mvar"]])}
            {sheetTable("PV / static gens", "pv", [["p_mw", "P MW"], ["q_mvar", "Q Mvar"], ["sn_mva", "MVA"]])}
          </div>}
        </div>
      </section>
      <footer className="statusbar">
        <div className="status-left">
          <span className={`status-dot ${solverStatus === "ready" ? "online" : solverStatus === "starting" ? "starting" : ""}`} />
          <span>{solverStatus === "starting" ? "Solver starting…" : solverStatus === "ready" ? "Solver ready" : "Solver offline"}</span>
          <span className="status-sep">|</span>
          <span>{activePack?.title ?? packId}{activePack && !/\(\d+\s*Hz\)\s*$/.test(activePack.title) ? ` (${activePack.frequency_hz ?? grid.frequency_hz ?? 50} Hz)` : ""}</span>
        </div>
        <div className="status-right">
          <span>{grid.annotations?.length ?? 0} note{(grid.annotations?.length ?? 0) === 1 ? "" : "s"}</span>
          <button className="mini-button" onClick={() => setTheme(theme === "light" ? "dark" : "light")} title="Toggle theme">{theme === "light" ? "Light" : "Dark"} theme</button>
          <span>{dirty ? "Unsaved changes" : "Saved"}</span>
        </div>
      </footer>
      {commandOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setCommandOpen(false); }}><div className="command-dialog"><div className="command-title">Command palette <kbd>Ctrl K</kbd></div>
        <button onClick={() => { setCommandOpen(false); void runStudy("load-flow"); }}>▶ Run Load Flow <kbd>F5</kbd></button>
        <button onClick={() => { setCommandOpen(false); void runStudy("short-circuit"); }}>⚡ Run Short Circuit <kbd>F6</kbd></button>
        <button onClick={() => { setCommandOpen(false); triggerOpen(); }}>Open VoltGrid <kbd>Ctrl O</kbd></button>
        <button onClick={() => { setCommandOpen(false); void save(false); }}>Save VoltGrid <kbd>Ctrl S</kbd></button>
        <button onClick={() => { setCommandOpen(false); void save(true); }}>Save VoltGrid As… <kbd>Ctrl Shift S</kbd></button>
        <button onClick={() => { setCommandOpen(false); void generateBom(); }}>Bill of materials (BOM)</button>
        <button onClick={() => { setCommandOpen(false); void exportBomFile("xlsx"); }}>Export BOM workbook (XLSX)</button>
        <button onClick={() => { setCommandOpen(false); void exportBomFile("csv"); }}>Export BOM (CSV)</button>
        <button onClick={() => { setCommandOpen(false); void downloadSld("svg"); }}>Export SLD (SVG)</button>
        <button onClick={() => { setCommandOpen(false); void downloadSld("png"); }}>Export SLD (PNG)</button>
        <button onClick={() => { setCommandOpen(false); void downloadSldPdf(); }}>Export SLD as PDF</button>
        <button onClick={() => { setCommandOpen(false); void autoLayout(); }}>Auto-layout (ELK)</button>
        <button onClick={() => { setCommandOpen(false); void exportReport(); }}>Export compliance report</button>
        <button onClick={() => { setCommandOpen(false); void exportReportPdf(); }}>Export compliance report (PDF)</button>
        <button onClick={() => { setCommandOpen(false); void downloadDocx(); }}>Export report (DOCX)</button>
        <button onClick={() => { setCommandOpen(false); void exportRaw(); }}>Export PSS/E RAW</button>
        <button onClick={() => { setCommandOpen(false); void exportXlsx(); }}>Export results workbook (XLSX)</button>
        <button onClick={() => { setCommandOpen(false); void runAnalysis("check_model"); }}>Run model check</button>
        <button onClick={() => { setCommandOpen(false); setActiveTab("TCC"); }}>Open TCC coordination tab</button>
        <button onClick={() => { setCommandOpen(false); void runTcc(); }}>Run protection coordination (TCC)</button>
        <button onClick={() => { setCommandOpen(false); void runAnalysis("run_contingency"); }}>Run contingency (N-1)</button>
        <button onClick={() => { setCommandOpen(false); setActiveTab("Studies"); }}>Open Studies tab</button>
        <button onClick={() => { setCommandOpen(false); setActiveTab("Data"); }}>Open spreadsheet (Data tab)</button>
        <button onClick={() => { setCommandOpen(false); rawInput.current?.click(); }}>Import PSS/E RAW…</button>
        <button disabled={!projectFolder} onClick={() => { setCommandOpen(false); void gitCommit(); }}>Commit Git snapshot</button>
        <button disabled={!projectFolder || gitBusy} onClick={() => { setCommandOpen(false); void showGitDiff(); }}>Git: show changes vs HEAD</button>
        <button onClick={() => { setCommandOpen(false); try { document.getElementById("project-search-input")?.focus(); } catch { /* search box unavailable */ } }}>Search project elements…</button>
        <button disabled={!voltProjectDir || !projectSummary?.active_scenario || projectBusy} onClick={() => { setCommandOpen(false); void saveToActiveScenario(); }}>Save grid to active project scenario</button>
        <button disabled={!voltProjectDir || projectBusy} onClick={() => { setCommandOpen(false); void createProject(); }}>Create project from current folder</button>
        <button onClick={() => { setCommandOpen(false); setModeTab("home"); }}>Go to Home overview</button>
        <button onClick={() => { setCommandOpen(false); addNote(); }}>Add annotation note</button>
        <button onClick={() => { setCommandOpen(false); setTheme(theme === "light" ? "dark" : "light"); }}>Toggle light/dark theme</button>
        <button onClick={() => { setCommandOpen(false); const next = symbolStyle === "iec" ? "ieee" : "iec"; setSymbolStyle(next); log("info", `Symbol set: ${next === "iec" ? "IEC 60617" : "IEEE 315"}.`); }}>Toggle IEC/IEEE symbol set</button>
        <button onClick={() => { setCommandOpen(false); undo(); }}>Undo <kbd>Ctrl Z</kbd></button>
        <button onClick={() => { setCommandOpen(false); redo(); }}>Redo <kbd>Ctrl Y</kbd></button>
      </div></div>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<ErrorBoundary><App /></ErrorBoundary>);
