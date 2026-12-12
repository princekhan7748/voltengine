# VoltEngine — Remaining Tasks

> Working gap list derived from the PRD, roadmap, PSS/E benchmark and a live audit of the packaged desktop app.
> **Last updated:** 2026-12-12 · **Baseline:** `main` @ `1868c2b` (repo: `The-Studio-of-Sadiq/VoltEngine`, pre-alpha `v0.1.0-alpha.1`).
> **Sources:** `docs/VoltEngine_Execution_Plan_Features_UI-UX_Specification.md` §4, `docs/03_Tech_Stack_and_Components/01_Layer_by_Layer_Feature_Spec.md`, `docs/05_Business_and_Roadmap/02_6Month_Roadmap.md`, `docs/research/psse-feature-benchmark.md`, GitHub issue #1 (closed).
>
> **How to use:** mark items `[x]` only with test/release evidence. Keep the status board in `HANDOFF.md` in sync. Do not claim a feature in marketing until its validation item (§7) is also done.

---

## 1. Current state (do not redo)

**Closed in the first pre-alpha release (`v0.1.0-alpha.1`):**

- [x] **P0 — add/select crash.** Two WebView2 feedback loops fixed: position write-back now only from `onNodeDragStop`/`onSelectionDragStop`; selection now from `onNodeClick`/`onEdgeClick` (no `onSelectionChange` feedback). Added `ErrorBoundary` recovery panel. `1fc34e5`. Verified: add bus/load/transformer/note, select, drag, load benchmark — zero exceptions.
- [x] **P1 — benchmark 500 in packaged sidecar.** `benchmarks.py` now sets `_cases.pp_dir = pandapower.pp_dir` (PyInstaller `pandapower.__init__` path bug). `build-sidecar.ps1` smoke-tests all four benchmarks. `1fc34e5`. Bundled `/benchmarks/ieee9` → 200.
- [x] **P2/P3 — mini-map, frequency duplication, elapsed rounding, truthful Saved state.** `d278044`, with tests.
- [x] Sidecar rebuilt (132.91 MiB) and NSIS installer rebuilt (135.5 MiB); installer attached to the GitHub prerelease.
- [x] Core **147 passed**, web **32 passed**, web lint/build pass.
- [x] Repo transferred to `The-Studio-of-Sadiq/VoltEngine`; release history now lives there. Issue #1 closed.

**Audit context:** this repo has a credible deterministic core and a modern UI, but it is **not yet an ETAP/PSS®E peer**. The work below is about closing depth, workflow, validation and release maturity — not about adding more screening-level engines.

---

## 2. PRD MVP scorecard (18 bullets in the spec table)

Legend: `[x]` done · `[~]` partial · `[ ]` missing.

| # | Layer / MVP requirement | Status | Evidence / remaining gap |
|---|---|---|---|
| 1 | `.volt` project directory format (scenarios, packs) | [x] | `project/project.py`: `<name>.volt/` (project.json, scenarios/, reports/, packs/), atomic writes, single-file compat via `load_grid_any`. |
| 2 | Multi-tab workspace: SLD, Data Grid, TCC, Terminal | [~] | SLD + Data + TCC + workspace tabs done; Python/script terminal still missing (B5 remainder). |
| 3 | Git branch, commit, visual JSON parameter diff | [x] | Branches + parameter diff core and web viewer (session 7). |
| 4 | Standards Pack Manager install/switch from repo | [x] | Install/update/validate/rollback from a local repo-checkout folder or .zip (`packs/installer.py`, `/packs/install|rollback|backups`), version/hash aware, backups kept; switch via existing pack dropdown. No network fetch — source is a local clone/folder. |
| 5 | Global `Ctrl+K` command palette | [x] | Implemented. |
| 6 | 100% offline desktop runtime | [x] | Tauri + local sidecar; no network dependency. |
| 7 | Switchable IEC 60617 / IEEE 315 symbol libraries (2W/3W, motors, breakers, BESS…) | [~] | IEC/IEEE switcher done (session 8): `SymbolStyle` in store (persisted `voltengine-symbols`, default IEC), toolbar toggle + palette entry; differing glyphs for CB/LBS/DS, motor-load (circle+M), IEEE side-by-side 2W transformer, bus node dot. Still missing: 3W transformer, CT/PT/fuse elements (no such schema element types); transformer handles unchanged in IEEE (accepted simplification). |
| 8 | Orthogonal snap-to-port routing + live connectivity validation | [~] | Topology validation done (session 8): `model_check.dangling_bus/open_switch/islanded_generation` (core tests). Routing = React Flow smooth-step edges + grid snap (no dedicated SS7-style router). |
| 9 | Live result badges (p.u., %, kA) | [x] | Verified on canvas. |
| 10 | SVG / PDF vector SLD exports | [x] | SVG+PNG from canvas (`model/sldExport.ts`, session 7). PDF done (session 8): `reporting/sld_pdf.py` (reportlab, light/dark theme, optional load-flow overlay, A4/A3 auto-fit), `POST /sld/export-pdf`, web "SLD PDF" button + palette entry; `test_sld_pdf.py` 4 passed. |
| 11 | Balanced AC/DC Newton-Raphson load flow | [x] | AC (pandapower NR) + DC load flow core (`solvers/dc_load_flow.py`, session 7) with web Study action (session 8, `dc_load_flow` in `model/studies.ts`). |
| 12 | IEC 60909 + ANSI short circuit + breaker interrupting duty | [~] | IEC validated; ANSI now has decrement interrupting duty (screening fit, A6); duty table exists. |
| 13 | Automated cable sizing + voltage-drop checks | [x] | Done (session 7, A5): auto cable selection with ampacity/drop/SC checks + apply. |
| 14 | Zero-reentry BOM, multi-currency (USD/EUR/GBP/INR/BDT/AED), Excel/CSV | [x] | E1 currencies (session 7), E3 XLSX/CSV with grouped cable schedule + switchgear (session 7), E7 coverage/warnings (session 8); editable rates E2 (session 8/9). |
| 15 | Compliance reports from active pack templates | [x] | HTML + PDF for IEC/ANSI/BNBC (xhtml2pdf, not WeasyPrint). |
| 16 | Global IEC/ANSI baseline catalog, extensible via pack JSON, runtime validation | [~] | JSON catalogs (52 cables/16 transformers/15 breakers in IEC pack, ANSI+BNBC packs); F1 decision: JSON retained over SQLite (`docs/catalog-decision.md`); web browse/search UI done (session 9). SQLite deferred to documented revisit triggers. |
| 17 | Multi-language fault/overload/non-convergence explainer | [ ] | No LLM backend or chat panel. |
| 18 | Prompt-to-substation SLD generation with verification loop | [ ] | MCP tools only; no LangGraph/agent. |

**Score:** 10 done · 6 partial · 2 missing.

---

## 3. Remaining MVP work

### A. Protection & safety (highest commercial value)

- [~] **A1. TCC engine + coordination.** IEC 60255 + IEEE C37.112 curves, relay/fuse/MCCB, log-log plot, pickup/TMS sliders, CTI ≥ 0.30 s check. Acceptance: worked coordination example matches hand calc; UI renders and flags failures. — Relay curves + coordination done (session 7): `checks/tcc.py`, `POST /checks/tcc`, web TCC tab; IEC SI M=10 TMS=0.5 ≈ 1.485 s hand calc in `core/tests/test_tcc.py`; E2E PASS verdict renders. Fuse/MCCB curve data still missing (see F3). Simplification documented in code: downstream-bus fault current assumed through both relays.
- [x] **A2. Protection model in VoltGrid.** Additive schema for relays, CT ratios, curves, settings, coordination pairs; regenerate JSON schema/TS types; migration tests for old files. — Done (session 7): `Relay`/`CoordinationPair` on VoltGrid, schema+TS regenerated, unknown-bus refs rejected, backward-compat tests pass.
- [x] **A3. IEEE 1584-2018 arc flash.** Electrode configuration, gap, working distance, arcing current, incident energy, boundary, PPE category, labels. Replace or edition-switch the current **2002 screening** implementation (`checks/arc_flash.py`). Do not claim 2018 until validated. — Model done (session 7): `checks/arc_flash_2018.py` (all 5 electrode configurations, enclosure correction, average + reduced arcing-current cases, Lee above 15 kV, PPE category), edition-switch on `POST /checks/arc-flash` (default stays 2002), MCP pass-through, web study requests 2018. Validated against IEEE 1584-2018 Annex D.2 within 0.1% (Iarc,600 32.443 vs 32.449 kA; E 53.114 vs 53.156 J/cm²; AFB 2668 vs 2669 mm) plus an independent published 480 V walkthrough; `core/tests/test_arc_flash_2018.py` 11 passed. Clearing times from TCC curves added (session 7): `clearing_from_tcc: true` derives per-bus clearing (relay curve + breaker time) via `checks/tcc.py::clearing_times_from_relays`; labels are A4.
- [x] **A4. Arc-flash warning sticker generator** (PDF/SVG) for switchgear. — Done (session 7): `reporting/labels.py` + `POST /checks/arc-flash/labels` renders a 2-column PDF label sheet (boundary, incident energy, PPE category + minimum arc rating, governing case, qualified-person disclaimer) via xhtml2pdf; web Studies tab button downloads it after a 2018 run. Tests: labels endpoint (%PDF + attachment name), E2E label download.
- [x] **A5. Automatic cable sizing.** Ampacity + voltage drop + SC withstand, propose next size, apply with diff/undo. — Done (session 7): `checks/cable_sizing.py` + `POST /checks/cable-sizing` (LF+SC run server-side, candidates from pack cable catalogue family), web Studies action with current-vs-proposal table and Apply (store undo). Hand calcs + endpoint tests in `core/tests/test_cable_sizing.py` (163 core passed); E2E factory feeder ok. Limitation documented in report notes: no extra installation derating beyond pack rating.
- [~] **A6. ANSI C37.010 decrement/interrupting duty** and remove the "approximation only" limitation; validate against a worked example. — Decrement duty implemented (session 7): Zbus source split (local machine fraction per bus), C37.010-style machine decrement fit at contact parting (default 3 cycles, payload-tunable), asymmetry multiplying factor, thermal `ith` with DC-decay factor; `interrupting_ka`/`local_generation_fraction` added to results (additive schema change, regenerated). `test_ansi_decrement.py` 6 passed (remote-only = asymmetry only, machine-only = full decrement, mixed split, parting-time monotonicity). Still a screening fit, not a full C37.010 network reduction with per-machine curves — limitation narrowed, not removed.
- [x] **A7. Earthing/ground-grid check** (BNBC 1 Ω context) if in scope for target customers. — Done (session 7): `checks/earthing.py` screening (Sverak grid R, Dwight rod R, parallel combination, rods-needed count, 1 Ω default target), `POST /checks/earthing`, hand-calc tests in `test_earthing_tcc_clearing.py`. Screening only — no touch/step ratings.

### B. IDE / project workflow

- [x] **B1. `.volt` project directory format** (`project.json`, scenarios, pack pin, reports) with single-file compatibility. — Done (session 7): `project/project.py` + `/project/init|summary|scenario/*|pack/pin`; `core/tests/test_project_format.py`.
- [x] **B2. Project explorer** in the left sidebar (files/scenarios/packs), not just one implicit file. — Done (session 7): Project section in sidebar (scenarios open/set-active/delete/save/new, reports+packs in summary, create-project state), `model/project.ts` + 21 web tests.
- [x] **B3. Git branch + visual diff viewer** (parameter-level diff, canvas highlight of changed elements, commit from UI). — Done (session 7): core branches + `diff_grids`/`diff_against_ref` (`test_git_diff.py`); web Git section branch select/switch/create + diff-vs-HEAD panel whose changed/added rows select the element on canvas; commit-from-UI pre-existing.
- [x] **B4. Pack manager install/update** from `voltengine-standards` repo with validation, version pinning and rollback. — Done (session 7): `packs/installer.py` (`install_pack` folder/zip/folder-of-packs, manifest + entry-point validation, trial load, force-gated replace, `.backups/` rollback), project pack pin in `project.json`, web install/rollback controls. Source is a local checkout folder/zip (no network). Tests in `test_project_format.py`.
- [~] **B5. TCC tab + Python/script terminal** in the workspace drawer. — TCC tab done (session 7); Python/script terminal still missing.
- [x] **B6. Multi-tab workspace** — open multiple grids/scenarios side by side. — Done (session 7): store workspace tabs (`openTab`/`switchTab`/`closeTab`, snapshot-on-switch, dirty dots, `store.test.ts` tab tests), tab bar above canvas, project-scenario/search matches can open in a new tab. One canvas shows the active tab (no split panes).
- [x] **B7. Project-level search** and command-palette actions for the new workflow. — Done (session 7): core `search_project` (ids/names/annotation text across scenarios, `/project/search`) + web search box in Project section (click match → open scenario tab + select element), palette entries for search/Git-diff/project actions.

### C. SLD / canvas

- [~] **C1. IEEE Std 315 symbol set + IEC/IEEE switcher.** — Switcher + differing glyphs done (session 8, delegated web unit, lead-verified): `SymbolStyle` in `store.ts` persisted to localStorage (`voltengine-symbols`, default `"iec"`), toolbar toggle + palette command; `diagram.tsx` `SymbolIcon` renders IEC vs IEEE CB/LBS/DS, IEEE side-by-side transformer (handles unchanged — accepted simplification), motor-load circle+M; `FlowNodeData.subtype`/`FlowEdgeData.subtype` threaded from `gridToFlow`. Limitations: symbol style is not passed to the server PDF endpoint (PDF always uses IEC-style glyphs drawn in reportlab); no CT/PT/fuse/disconnect node types (schema has none).
- [~] **C2. Missing equipment graphics:** 3-winding transformer, motor, CT/PT, fuse, disconnect, busbar variants. — Motor-load glyph + bus node dot done (session 8, same batch as C1). 3-winding transformer, CT/PT, fuse, disconnect and busbar variants still missing — the VoltGrid schema has no such element types, so this needs schema additions first.
- [~] **C3. Orthogonal snap-to-port routing + connectivity/topology validation** (dangling bus, island warning, open breaker). — Topology validation done (session 8): `checks/model_check.py` gains `model_check.dangling_bus`, `model_check.open_switch`, `model_check.islanded_generation` (blocked sets from open switches); `core/tests/test_model_check.py` 15 passed. Orthogonal routing remains React Flow smooth-step + grid snap (no dedicated router).
- [x] **C4. SVG / PDF SLD vector export** (theme-aware, optional result overlays, print layout). — SVG+PNG done (session 7): `model/sldExport.ts` builds a schematic SVG from the canvas layout (bus bars, transformer/generator/load/storage symbols, line labels, annotations), toolbar/palette downloads, PNG at 2x via canvas; unit tests + E2E pass. PDF done (session 8): `reporting/sld_pdf.py` (reportlab; buses/transformers/external grids/generators/static gens/BESS/loads/shunts/switches/annotations/edges/labels; `theme="light"|"dark"`; optional load-flow overlay from `grid.results["load_flow"]`; A4 landscape, A3 if scale < 0.25) + `POST /sld/export-pdf` (`application/pdf`, `voltengine-sld.pdf`) + web "SLD PDF" button/palette entry; `core/tests/test_sld_pdf.py` 4 passed.
- [~] **C5. DXF import/export** via `ezdxf` (Phase 2, but needed for MEP handoff). — Partial (session 9): DXF **export** done — `reporting/dxf_export.py` (ezdxf, extra `dxf`), layered SLD (VE-BUS/LINE/EQUIPMENT/TEXT/ANNOTATION), `POST /export/dxf`, web DXF button; `test_dxf_export.py` 4 passed. DXF import not implemented (documented in module docstring).
- [x] **C6. ELK.js auto-layout** for imported PSS/E RAW; current custom layout is only a placeholder comparison. — Done (session 8): `elkjs` 0.12.2 layered layout (`apps/web/src/model/elkLayout.ts`, pure graph builder + positions, unit-tested), applied automatically after RAW import and via toolbar/palette "Auto-layout (ELK)"; lead-verified lint + 89 tests + build + 15 E2E. Server placeholder layout remains as pre-ELK positions only.
- [~] **C7. Large-network canvas performance** — viewport culling/virtualization, 1k+ node target. — Partial: `onlyRenderVisibleElements` enabled on the canvas (session 8). Measured (session 9, Playwright C7 test): 1000-bus radial grid (1028 elements) first node 32 ms, canvas stable 1.5 s, 60.5 fps average frame time 16.5 ms over 3 s idle; E2E gate asserts load <60 s and >5 fps. Pan/zoom/drag interaction latency at 1k nodes not separately measured.

### D. Analysis depth

- [x] **D1. DC load flow.** — Core done (session 7): `solvers/dc_load_flow.py` (P=Bθ, slack balance, branch flows) + `POST /studies/dc-load-flow`, hand-checked 2-bus in `test_dc_sensitivities_line_constants.py`. Web Study action added (session 8): `dc_load_flow` in `model/studies.ts` with branch-flow summarizer.
- [~] **D2. OpenDSS 3-phase unbalanced power flow** + IEEE 519 harmonic compliance (current harmonics is a screening scan). — Core+endpoint+web done (session 8/9): `solvers/opendss_lf.py` (3-phase unbalanced LF, per-phase pu from own bus bases, Dyn connections from vector group, Vsource slack) + `solvers/ieee519.py` (519 Table-2 limits/TDD) + `POST /studies/opendss` + `POST /studies/ieee519` + web study actions with summaries (96 web tests); LV vm matches pandapower within 0.5% on a Dyn11 case, factory grid converges. Delegate's first module failed on factory (unknown `%Xs`, no Vsource) — lead rewrote it after empirical property probing. Delta-wye angle sign differs from pandapower convention (documented in module).
- [~] **D3. PyPSA 8760-hour DER/BESS techno-economic optimization + hosting capacity.** — Core+endpoint+web done (session 9): `solvers/pypsa_opt.py` (lazy PyPSA 1.2 import, extra `pypsa` incl. `pandas>=2.2,<3` pin — pandas 3 breaks pandapower; verified), hourly LP dispatch (grid/gens/PV/wind profiles, StorageUnit BESS, lines/trafos as branches), deterministic synthesised profiles when none supplied, curtailment post-computed; `hosting_capacity()` bisection (must-take PV, no 100%+ branch, no curtailment) — factory `bus-04kv` = 1.545 MW additional PV at 168 h. `POST /studies/pypsa-der` + `/studies/hosting-capacity` + web actions (8760 h / 168 h). Caveats documented in module (active-power LP only, representative week for hosting, expandable-storage capital cost is annualised).
- [~] **D4. ANDES RMS transient stability** with saved event scenarios (fault/clear/trip), plots, GPL isolation. Current dynamics = classical swing only. — Core+endpoint+web done (session 8/9, delegated `ses_d96227f12`, lead-verified): `solvers/dynamics_andes.py` (GPL-isolated lazy import, optional extra `dynamics`), GENCLS machines + Fault/Toggle events (fault z/clear, line/transformer trip), `POST /studies/dynamics-andes` + web study action (fault at target bus, tf=10 s); tests: stable fault separation 14.6°, long fault unstable at 454° (`test_dynamics_andes.py` 5 passed). Saved event scenarios / time-series plots in UI pending.
- [x] **D5. Sensitivity analysis** (dV/dQ, flow sensitivities) from the Jacobian. — Core done (session 7): PTDF flow sensitivities from DC B′ inverse + finite-difference dV/dP/dQ around AC LF (`solvers/sensitivities.py`, `/studies/sensitivities/{flow,voltage}`), signs/cap hand-checked. Web actions added (session 8): `flow_sensitivities` + `voltage_sensitivities` in `model/studies.ts` with PTDF / dV-dQ table extraction.
- [~] **D6. N-1-1 / corrective actions / security-constrained OPF.** Current N-1 and OPF are basic. — SCOPF core+web done (session 8/9): `solvers/scopf.py::run_scopf` (base OPF dispatch → N-1 screening → PTDF corrective redispatch with balanced preventive rebalance, damped steps + undamped polish near limit → optional N-1-1 screen), `POST /studies/scop-f`, web "SCOPF (N-1 secure OPF)" study action; `core/tests/test_scopf.py` 2 passed. Method is a heuristic corrective-redispatch loop, not a full LP SCOPF.
- [~] **D7. Line-constants calculator** (tower/cable geometry → R/X/B). — Core done (session 7): `solvers/line_constants.py` (overhead GMD + Carson zero-seq + potential-coefficient capacitance; concentric cable), `POST /studies/line-constants`, hand-value tests. Web form pending.
- [~] **D8. RAW export + CGMES import** (RAW import exists). — Partial: RAW v36 export core done (session 8, `solvers/raw_export.py` mirroring the PSS®E savnw dialect; savnw round-trip LF within 1e-3 pu, factory within 3e-3 due to nominal-voltage mismatch folding into WINDV1; importer latent bug fixed — header SBASE now honoured instead of hard-coded 100 MVA) + `POST /export/raw` endpoint (notes as `@!` comments) + web RAW button (session 9). CGMES import not started.

### E. BOM / reporting

- [x] **E1. Currency completeness:** GBP, INR, AED with per-pack rate tables and a currency selector. — Done (session 7): GBP/INR/AED cards generated from each pack's USD card at a documented indicative FX snapshot (GBP 1.27 USD/GBP, INR 86/USD, AED 3.6725 peg; every item's source_note says "replace with local supplier quotation"), packs validated + registry relocked; web BOM currency selector (Outputs section). `core/tests/test_bom_export.py` asserts all packs offer GBP/INR/AED with the USD key set and GBP totals follow the FX snapshot.
- [~] **E2. Editable rate cards** persisted per project/pack (no more constants). — Core+endpoint+web done (session 8/9): `packs/rates_editor.py::update_rate` (validated against resolved catalog, atomic write) + `POST /packs/rates/update` + web editor in Outputs (pack dir / item id / material + installation cost; pack dir is a text input — `GET /packs` exposes no path, documented in UI); `test_rates_editor.py` 3 passed.
- [x] **E3. BOM XLSX/CSV export** with grouped cable schedule and switchgear quantities. — Done (session 7): `reporting/bom_export.py` + `POST /bom/export` (XLSX sheets BOM / Cable schedule (grouped by catalog_ref, meters incl. parallel) / Switchgear & equipment / Totals; CSV flat items + totals), web Outputs buttons + command palette. Tests: `core/tests/test_bom_export.py` 5 passed (factory cable schedule 160 m), E2E GBP XLSX download passes.
- [x] **E4. Compliance dashboard** loading pass/fail checks from `rules.yaml` with one-click report. — Done (session 9): `reporting/dashboard.py::build_dashboard` (topology, bus-voltage band, thermal, LV voltage-drop, breaker duty from IEC SC, conditional triggers — incl. BNBC `total_load_kw > 50` substation-review warning and IEC transformer-loading check — plus documented-limit pointers for earthing/TCC/harmonics/arc-flash studies), `POST /report/dashboard`, web Dashboard button → Studies tab with checks table and one-click HTML/PDF report beside it. Evidence: factory+IEC 6 pass/3 not-evaluated; factory+BNBC WARNING (600 kW load); overloaded feeder FAIL (3 fail). `test_dashboard.py` 6 passed.
- [~] **E5. Report contents:** SLD image, LF, SC, cable schedule, arc-flash labels; DOCX export. — Partial: DOCX report core done (session 8, `reporting/docx_report.py` — matplotlib SLD schematic, LF/SC tables reusing compliance row builders, cable schedule from BOM or catalogued lines, arc-flash table, violations; `test_docx_report.py` 2 passed) + `POST /report/docx` endpoint + web DOCX button/palette (session 9). Arc-flash labels (A4 PDF) separate.
- [~] **E6. Regional filing templates** (BNBC/RAJUK/DPDC/DESCO first; EU/CEA/GCC later). — Partial (session 9): BNBC filing template done — `pack-bd-bnbc` overrides the inherited IEC compliance template with a BNBC 2020 filing format (criteria block: voltage drop ≤2.5% Sec 1.3.9.2(a), 230/400 V Sec 1.1.4, >50 kW substation Sec 1.3.18.1, earthing ~1 Ω Sec 1.3.32.7; load schedule, SC duties, non-compliances), used by HTML+PDF report endpoints; regression test `test_bnbc_filing_template`. RAJUK/DPDC/DESCO-specific formats and EU/CEA/GCC not started.
- [x] **E7. BOM coverage** for every element; explicit unknown/uncosted warnings. — Done (session 8): `reporting/bom.py::generate_bom` now covers generators, storages and shunts alongside lines/transformers/switches/static gens, returns per-collection `coverage` (considered/priced/skipped) and a `warnings` list (uncosted elements by name, catalog-type mismatches, zero-priced refs, out-of-scope buses/loads/external grids); XLSX Totals sheet shows coverage + warning detail. `test_bom_export.py` 6 passed.

### F. Equipment arsenal

- [~] **F1. Catalog storage decision:** implement the PRD's SQLite catalog or formally amend the PRD to JSON packs; add browse/search UI and runtime Pydantic validation. — Partial (session 8/9): decision recorded in `docs/catalog-decision.md` — JSON packs retained (git-versioned, SHA-256 registry-locked, schema-validated at load; SQLite deferred with explicit revisit triggers). `volt-pack search <query> [--pack] [--kind]` added (`packs/cli.search_catalog`, 5 tests). Web browse/search UI done (session 9): catalog search box + kind filter + hit list in the Standards Pack section backed by `POST /packs/catalog-search` (server-side pack resolution, 404 unknown pack). Runtime Pydantic validation already at pack load.
- [ ] **F2. Manufacturer presets:** Energypac, Adex, Walton, ABB, Schneider, Siemens, Havells, Sungrow, Huawei.
- [ ] **F3. Relay/fuse/MCCB tripping-curve data + engine** (data-only today).
- [x] **F4. Custom/private library import-export** (JSON/CSV), team catalogs. — Done (session 9): `packs/library.py` — export pack catalog records to JSON (envelope with provenance) or CSV; import validates via `CatalogRecord`, merges by id atomically (skip existing unless overwrite); `POST /packs/library/export|import` + web controls in Outputs; `core/tests/test_pack_library.py` 3 passed.
- [ ] **F5. Datasheet attachments** per component.
- [ ] **F6. Catalog breadth and verification** (audit values, add missing ranges).

### G. AI copilot (MCP exists; the agent does not)

- [ ] **G1. LLM backend + chat panel** (LiteLLM / Ollama / vLLM / BYOK; offline option).
- [~] **G2. Neuro-symbolic explainer** for non-convergence, overloads and voltage drop (English + Bangla) using solver logs + graph. — Rule-based core done (session 9, no LLM): `checks/explainer.py::explain_grid` (LF + model-check violations → templated causes/actions for low/high voltage, thermal overload, LV drop, breaker duty, non-convergence, topology; EN + Bengali script), `POST /checks/explain`, web "Explain issues" study action. BNBC pack `bn.json` mojibake fixed + registry relocked. Not LLM narration (G1) — deterministic templates only.
- [ ] **G3. Prompt-to-topology generator** with RAG + pandapower convergence check before canvas insertion.
- [ ] **G4. Auto-fix/sizing agent** with diff preview and explicit apply.
- [ ] **G5. Natural-language report narrator.**
- [ ] **G6. Per-pack RAG corpus + citations.**
- [~] **G7. Expand MCP tools** to add/edit components, search the library, manage scenarios. — Partial (session 9): read-side tools added (17 → 20): `search_catalog`, `explain_issues` (EN/BN), `compliance_dashboard`, tested via JSON-RPC `handle_message`. Mutating add/edit/scenario tools not added (trust-boundary decision, documented).

### H. Platform, release & QA

- [ ] **H1. Cross-platform sidecar + desktop builds** (macOS, Linux) and CI matrix.
- [ ] **H2. Code-signed installer + auto-update + versioning.**
- [ ] **H3. Crash reporting** (opt-in) and error-boundary telemetry.
- [~] **H4. E2E release gate** (WebView2/Playwright): add/select/drag/delete, save/open, benchmark load, each study, BOM/report export. This would have caught P0. — Partial: Playwright against real API + built preview, **23 passed** (`apps/web/e2e/smoke.spec.ts`): add/select/drag/delete/undo, annotation, load flow, short circuit (F6), benchmark load, save/open round-trip, TCC, cable sizing, arc flash + labels PDF, BOM XLSX, SLD SVG + PDF, theme persistence, DOCX + RAW downloads, rates editor, OpenDSS/IEEE519/ANDES studies, 15-study sweep (model check, contingency, time series, OPF, DC LF, PTDF, voltage sensitivities, PV/QV curves, classical dynamics, harmonics, motor starting, areas, breaker duty, line constants), dashboard + compliance HTML, C7 1k-bus canvas measurement. PyPSA DER/hosting clicks excluded from sweep (8760 h / bisection too slow; listed-only asserted). Packaged WebView2 (Tauri) run still pending (only browser preview).
- [~] **H5. Performance/scale tests** (15/100/1k buses, study runtime, UI responsiveness). — Partial (`core/tests/test_perf_scale.py`): LF at 15/100/1000 buses with wall+elapsed budgets (5/10/60 s), IEC + ANSI SC at 100 buses (<15 s each). UI responsiveness measured (session 9): 1000-bus canvas stable in 1.5 s at 60.5 fps idle (C7 E2E). Study-runtime budgets beyond LF/SC not yet codified.
- [ ] **H6. Accessibility audit** (WCAG, keyboard-only canvas, screen reader).
- [ ] **H7. UI localization** (English/Bangla strings, not just pack locales).
- [ ] **H8. Docs/tutorials/sample projects/onboarding.**
- [~] **H9. Human pass on installer wizard and native Open/Save dialogs.** — Partial (session 9): NSIS installer rebuilt (**293.73 MiB**, sidecar 291.89 MB); silent install → launch (sidecar healthy on ephemeral port, ~20 s onefile extraction) → bundled standards verified → silent uninstall all PASS. Interactive wizard click-through and native dialog pass still pending (no GUI automation); code signing still external (H2).
- [~] **H10. Security hardening:** local API auth token, stricter file/MCP trust boundaries. — Partial (session 9): loopback bind (127.0.0.1) already default; optional shared-token gate added — env `VOLTENGINE_API_TOKEN` requires `X-VoltEngine-Token` on all but `/health` (constant-time compare, CORS preflight exempt), web fetch interceptor attaches token from `localStorage["voltengine-api-token"]`; `test_api_token_gate` covers 401/200 paths. Desktop sidecar does not enable a token by default (loopback posture); pack-rate update and project file endpoints remain local-trust-boundary (documented in endpoint docstrings).

---

## 4. Phase 2 items (months 7–24) — mostly still ahead

The repo has screening-grade experiments in several Phase 2 areas; none meet the spec.

| Phase 2 requirement | Current state |
|---|---|
| Yjs real-time collaboration, RBAC, on-prem containers | Missing |
| IEC 61970 CGMES import, ELK layout, full node-breaker switching | Missing (custom auto-layout only) |
| AutoCAD `.dxf` round-trip | Missing |
| OpenDSS unbalanced PF + IEEE 519 harmonics | Screening harmonic scan only |
| PyPSA 8,760 h + BESS techno-economic optimization | Missing (time series = load scaling snapshots) |
| IEEE 1584-2018 arc flash + NFPA 70E labels | 2002 screening estimate only |
| IEC 60255 / IEEE C37.112 TCC + LP coordination | Missing |
| ANDES RMS transient stability + event scenarios | Classical swing only |
| Manufacturer relay/fuse/MCCB curve library | Data stub (`relays_tcc.json`) |
| PSS/E RAW v35 / CGMES via VeraGridEngine | RAW import only |
| AI optimization, relay setting assistant, audit narrative, local LLM | Missing |
| Regional packs (EU ENTSO-E, India CEA, BNBC/SREDA/RSC, GCC DEWA/SEC) | IEC/ANSI/BNBC only |

---

## 5. Six-month roadmap status

| Month | Status | Remaining |
|---|---|---|
| 1 — schema + solver bridge + IEEE/RAW import | Done | Oracle validation (§7) |
| 2 — Tauri shell, SLD canvas, badges, Git | Mostly done | Project folder/explorer, Git branch/diff, pack install |
| 3 — equipment arsenal, VD + breaker checks | Partial | Catalog UI, SQLite decision, automatic cable sizing |
| 4 — AI assistant (LangGraph/MCP explainer, prompt→SLD) | Not done | G1–G7 |
| 5 — BOM, cost estimator, compliance reports | Partial | Currencies, editable rates, BOM Excel/CSV, dashboard |
| 6 — closed beta + field testing | Not started | Beta program, real RMG/solar audits, feedback loop |

---

## 6. Recently closed defects (issue #1) — keep as regression checks

- [x] **J1. Mini-map rendered empty** — fixed in `d278044` (node dimensions).
- [x] **J2. Frequency duplicated** in the status bar — fixed in `d278044`.
- [x] **J3. Raw float study time** — fixed in `d278044`.
- [x] **J4. False "Saved"** after a study — fixed in `d278044`.
- [x] **J5. P0/P1 fixes committed** (`1fc34e5`) and issue #1 closed.
- [x] **J6. `HANDOFF.md` updated** with fixes, tests and the pre-alpha release.

Add these four UI cases to the E2E regression suite (H4) so they stay fixed.

---

## 7. Validation & trust (blocking for any "head-on" claim)

- [~] **V1. PSS/E oracle harness:** run a corpus of RAW cases through both PSS/E 36.7 and VoltEngine; compare bus V/angle, branch flows, SC duties; store tolerances and diffs. — Partial: harness built (`tools/psse_oracle/`, recipe in its README); savnw (23 buses) **PASS** vs PSS®E 36.7.1 — worst |dV| 2.7e-6 p.u., worst |dAngle| 4.8e-5° (report in `tools/psse_oracle/evidence/`). Branch-flow and SC-duty comparison pending; corpus still one case. Side benefit: RAW importer now handles the real PSS®E v36 sequential dialect (section comments, IDE/IREG, 4-line transformer groups).
- [ ] **V2. ETAP worked examples** for LF, SC, TCC, arc flash (the owner has access to reference material).
- [ ] **V3. Independent formula review** of arc flash, protection and ANSI C37 implementations.
- [~] **V4. Numerical regression corpus** in CI (benchmarks + hand calcs + golden files). — Partial: golden corpus (savnw PSS®E golden in `core/tests/test_psse_oracle_golden.py` + `core/tests/fixtures/savnw.raw`) and GitHub Actions CI added (session 9, `.github/workflows/ci.yml`: core pytest with all extras, web lint/test/build, Playwright E2E jobs). First Actions run on push will confirm runner-green status.
- [ ] **V5. Confirm BNBC substation threshold** (50 kW text vs 80 kW notification) with the DISCO.
- [x] **V6. Pack data audit:** cable/transformer/breaker/relay values and units (33 kV cables already recomputed once). — Done (session 9): scripted audit + regression test `core/tests/test_pack_audit.py` (11 passed, 1 skipped): unique ids, cable family monotonicity + R/theory band (0.5–2.5×), X/C plausibility, trafo vkr<vk & vk∈[1.5,20]%, breaker making≥breaking, inverter efficiency band, every resolved-catalog id priced in every currency (BNBC inheritance resolved). 61 raw script flags triaged: 60 grouping artifacts (Cu/Al same-size pairs, THHN/XHHW equal ampacity), 1 inheritance false positive — zero data defects. Relay TCC catalog still empty (F3).

---

## 8. What "head-on with ETAP/PSS®E" would require

Do **not** use that positioning until all of these are true:

- [ ] Validated numerical parity on a public/owned corpus for the studies you claim.
- [ ] Protection coordination (TCC) and IEEE 1584-2018 arc flash with labels — no screening caveat.
- [ ] Cable/breaker auto-sizing and a deliverable-grade cable schedule.
- [ ] Project workflow: directories, scenarios, branch/diff, pack lifecycle.
- [ ] Regional compliance pack depth and manufacturer equipment libraries.
- [ ] Performance at utility scale (PSS/E: 10k–100k buses) and large distribution feeders (CYME class).
- [ ] Cross-platform, signed installers, auto-update, crash reporting, support/SLA, training material.
- [ ] Unbalanced distribution flow, 8760/PyPSA, RMS/EMT dynamics, CGMES/RAW export, scripting parity.
- [ ] A release QA gate (E2E) that makes white-screen regressions impossible to ship.

**Realistic current position:** a strong niche product for small/medium industrial LV/MV and Bangladesh/South Asia compliance — roughly **50–60 % of the target MVP**, and **20–30 % of full ETAP-scope depth**. It can win on UX, price, offline operation, open-core/MCP and the BOM→compliance workflow; it cannot yet win a head-to-head feature/validation bake-off.

---

## 9. Suggested order (next work units)

1. **Stabilize the wedge:** add the E2E release gate (H4) and a performance baseline; keep P0/P1/P2/P3 as regression checks.
2. **Make deliverables trustworthy:** TCC + coordination (A1/A2), arc flash 2018 (A3), auto cable sizing (A5), BOM currency/export (E1–E3).
3. **Make it a project tool:** `.volt` directory (B1), explorer (B2), Git diff (B3), pack install (B4), SLD export (C4).
4. **Validate:** PSS/E/ETAP oracle harness (V1–V2), CI regression corpus (V4).
5. **Then differentiate:** AI explainer + prompt-to-topology (G1–G3), OpenDSS/PyPSA (D2/D3), RMS (D4).
6. **Then scale:** cross-platform, signing/auto-update, performance, localization, support.

---

## 10. Verification commands

```powershell
# Core
.venv\Scripts\python -m pytest core -q -p no:cacheprovider

# Web
cd apps\web; npm run lint; npm test -- --run; npm run build

# Sidecar (runs load-flow + all four benchmarks smoke tests)
cd apps\desktop; npm run sidecar

# Desktop release + NSIS installer
cd apps\desktop; npm run build

# Release checks
apps\desktop\src-tauri\target\release\voltengine.exe
apps\desktop\src-tauri\target\release\bundle\nsis\VoltEngine_0.1.0_x64-setup.exe
```

Keep `HANDOFF.md` §6/§8 and this file updated when items land.
