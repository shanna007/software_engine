# SE Workflow Execution Plan: Design Spec: Multi-Agent SE Workflow Workbench

> **North Star Goal**: Build a general, customizable SE workflow orchestration engine that ingests any product Design Spec, runs a PM Agent for modular development task decomposition, compiles a verified Twin-Graph DAG, and visualizes live execution with deterministic recovery checkpoints.

## 1. Workflow Customization Profile
- Template Preset: `fullstack_se`
- Human Contract Gate: `true`
- Security Pass: `false`
- Independent QA Audit: `true`
- Max Parallel Workers: `3`
- Budget Cap (USD): `$2.50`

## 2. PM Agent Task Decomposition
- Mode: `structural_pm`
- Narrative: PM Agent analyzed "Design Spec: Multi-Agent SE Workflow Workbench" using template "fullstack_se" (4 explicit Design Spec modules -> 3 parallel P2 task slices, maxWorkers=3). Human sign-off gate enabled before parallel mutations. Streamlined integration without standalone security pass.

| Slice | Layer | Role | File Scope | FR Refs | Planning Rationale |
| --- | --- | --- | --- | --- | --- |
| P2.T1 | contract | worker | `src/core/**, renderer/src/**` | FR-01, FR-02, FR-05 | Parse Design Spec sections, extract architecture modules, and generate parallel WBS task slices with traceability refs.<br>+ Interactive DirectUI Topology Workbench: Render phase containers, live execution DAG, token/cost telemetry, and one-click WBS/Mermaid plan exports. [Layer=contract, Scope=src/core/**, renderer/src/**]. Follow DDD canonical terms (EnrollmentTicket, JournalEntry, ReworkLoop). |
| P2.T2 | backend | worker | `src/engines/**` | FR-01, FR-03 | Schedule ready frontier nodes, run deterministic shell gates, self-check invariants, and execute bounded fail-rewind checkpoints. [Layer=backend, Scope=src/engines/**]. Follow DDD canonical terms (EnrollmentTicket, JournalEntry, ReworkLoop). |
| P2.T3 | frontend | worker | `src/store/**` | FR-01, FR-04 | Persist workflows, DDD ubiquitous glossary, Ebbinghaus cognitive re-hydration capsules, and engineering constitution guardrails. [Layer=frontend, Scope=src/store/**]. Follow DDD canonical terms (EnrollmentTicket, JournalEntry, ReworkLoop). |

## 3. Orchestrated Twin-Graph WBS Nodes
| Code | Phase | Kind | Capability | Role | Trace Refs | Rationale |
| --- | --- | --- | --- | --- | --- | --- |
| START | Phase 1 · Design Spec & Contract Plan | start | control:plane | lead | FR-01 | Establishes deterministic root state and initial Git rollback anchor. |
| P1.T1 | Phase 1 · Design Spec & Contract Plan | task | native-api | lead | FR-01, FR-02, FR-03, FR-04, FR-05 | Defining shared contracts upfront prevents merge conflicts across PM-decomposed parallel tasks. |
| P1.GATE | Phase 1 · Design Spec & Contract Plan | human_gate | human:reviewer | lead | FR-01 | Enforces human-in-the-loop sign-off prior to multi-worker code mutations. |
| P1.CKPT | Phase 1 -> Phase 2 Physical Checkpoint | checkpoint | control:plane | lead | FR-01 | Anchors an immutable Git commit before Phase 2 parallel workers mutate the worktree. |
| P2.T1 | Phase 2 · Parallel PM Task Execution | task | native-api | worker | FR-01, FR-02, FR-05 | Parse Design Spec sections, extract architecture modules, and generate parallel WBS task slices with traceability refs.<br>+ Interactive DirectUI Topology Workbench: Render phase containers, live execution DAG, token/cost telemetry, and one-click WBS/Mermaid plan exports. [Layer=contract, Scope=src/core/**, renderer/src/**]. Follow DDD canonical terms (EnrollmentTicket, JournalEntry, ReworkLoop). |
| P2.T2 | Phase 2 · Parallel PM Task Execution | task | native-api | worker | FR-01, FR-03 | Schedule ready frontier nodes, run deterministic shell gates, self-check invariants, and execute bounded fail-rewind checkpoints. [Layer=backend, Scope=src/engines/**]. Follow DDD canonical terms (EnrollmentTicket, JournalEntry, ReworkLoop). |
| P2.T3 | Phase 2 · Parallel PM Task Execution | task | native-api | worker | FR-01, FR-04 | Persist workflows, DDD ubiquitous glossary, Ebbinghaus cognitive re-hydration capsules, and engineering constitution guardrails. [Layer=frontend, Scope=src/store/**]. Follow DDD canonical terms (EnrollmentTicket, JournalEntry, ReworkLoop). |
| P2.D1 | Phase 2 · Parallel PM Task Execution | decision | control:plane | lead | FR-01 | Avoids unnecessary latency for standard changes while routing complex diffs through extended hardening. |
| P2.STD | Phase 2 · Parallel PM Task Execution | task | native-api | worker | FR-01 | Fast integration branch when extended hardening path is not triggered. |
| P2.EXT | Phase 2 · Parallel PM Task Execution | task | native-api | evaluator | FR-05 | Explicit alternate conditional branch selectable during risk-heavy iterations. |
| P2.JOIN | Phase 2 · Parallel PM Task Execution | join | control:plane | lead | FR-01, FR-02, FR-03, FR-04, FR-05 | Guarantees no verification gate executes against partially completed slices. |
| P2.CKPT | Phase 2 -> Phase 3 Physical Checkpoint | checkpoint | control:plane | evaluator | FR-01, FR-02, FR-03, FR-04, FR-05 | Separates worker implementation state from Phase 3 shell gates and rewind boundaries. |
| P3.GATE | Phase 3 · Verification & Recovery | gate_shell | tool:shell | evaluator | AC-01, AC-02, AC-03 | Objective exit-code gate prevents self-grading before QA review. |
| P3.SC | Phase 3 · Verification & Recovery | selfcheck | tool:shell | evaluator | AC-01, AC-02, AC-03 | Catches terminology drift and incomplete acceptance evidence early. |
| P3.QA | Phase 3 · Verification & Recovery | qa_audit | native-api | evaluator | AC-01, AC-02, AC-03 | Independent evaluator verdict separates pass commit checkpoint from bounded fail-rewind. |
| P3.CKPT | Phase 3 · Verification & Recovery | checkpoint | control:plane | evaluator | AC-01 | Persists recoverable milestone snapshot on verified pass. |
| P3.RST | Phase 3 · Verification & Recovery | restore | control:plane | evaluator | AC-01 | Preserves debug artifacts in rescue branch while deterministically retrying up to maxReworkIterations. |
| DONE | Phase 3 · Verification & Recovery | done | control:plane | lead | AC-01, AC-02, AC-03 | Terminal sink asserting full specification closure. |

## 4. Visualized Execution DAG (Mermaid)
```mermaid
flowchart LR
  n0["START: Workflow Start #47; lead #47; control:plane"]
  n1["P1.T1: Lock Interfaces #38; Shared Schemas #47; lead #47; native-api"]
  n2["P1.GATE: Human Contract #38; Plan Sign-Off #47; lead #47; human:reviewer"]
  n3["P1.CKPT: Phase 1 基线物理检查点 #47; lead #47; control:plane"]
  n4["P2.T1: SpecParser #38; PM Decomposer #47; worker #47; native-api"]
  n5["P2.T2: Orchestrator #38; Certifier #47; worker #47; native-api"]
  n6["P2.T3: SQLite Persistence #38; Governance #47; worker #47; native-api"]
  n7{"P2.D1: Execution Profile Router #47; lead #47; control:plane"}
  n8["P2.STD: Standard Integration #38; Docs #47; worker #47; native-api"]
  n9["P2.EXT: Extended Contract #38; Stress Pass #47; evaluator #47; native-api"]
  n10["P2.JOIN: Phase 2 Join Barrier #47; lead #47; control:plane"]
  n11["P2.CKPT: Phase 2 集成物理检查点 #47; evaluator #47; control:plane"]
  n12["P3.GATE: Deterministic Shell Gate #47; evaluator #47; tool:shell"]
  n13["P3.SC: Diff, AC #38; DDD Drift Check #47; evaluator #47; tool:shell"]
  n14["P3.QA: Independent QA Audit #47; evaluator #47; native-api"]
  n15["P3.CKPT: Physical Git Checkpoint #47; evaluator #47; control:plane"]
  n16["P3.RST: Bounded Rescue Rewind #47; evaluator #47; control:plane"]
  n17["DONE: Certified Release Complete #47; lead #47; control:plane"]
  n0 -->|"init"| n1
  n1 -->|"approve"| n2
  n2 -->|"anchor"| n3
  n3 -->|"fork-1"| n4
  n3 -->|"fork-2"| n5
  n3 -->|"fork-3"| n6
  n4 -->|"route"| n7
  n7 -->|"standard"| n8
  n7 -->|"extended"| n9
  n5 -->|"sync"| n10
  n6 -->|"sync"| n10
  n8 -->|"sync"| n10
  n9 -->|"sync"| n10
  n10 -->|"checkpoint"| n11
  n11 -->|"verify"| n12
  n12 -->|"exit 0"| n13
  n12 -->|"gate fail"| n16
  n13 -->|"audit"| n14
  n14 -->|"pass"| n15
  n14 -->|"qa fail"| n16
  n16 -.->|"rework"| n12
  n15 -->|"certify"| n17
```

## 5. 可执行任务分配 / Actionable task assignments

| Task | Agent role / Capability | Input | Output | Dependencies (edge type) | Verification | Human gate |
| --- | --- | --- | --- | --- | --- | --- |
| START: Workflow Start | lead / control:plane (control) | Confirmed Design Specification (Markdown) + Target Git Repository | Baseline Commit Anchor | — | FR-01: echo Verification gate passed | — |
| P1.T1: Lock Interfaces &amp; Shared Schemas | lead / native-api (agent) | Baseline Commit Anchor | Verified Shared Contracts | START (dep) | FR-01: echo Verification gate passed; FR-02: echo Verification gate passed; FR-03: echo Verification gate passed; FR-04: echo Verification gate passed; FR-05: echo Verification gate passed | — |
| P1.GATE: Human Contract &amp; Plan Sign-Off | lead / human:reviewer (human) | Verified Shared Contracts | Human Approval Token | P1.T1 (dep) | FR-01: echo Verification gate passed | 需操作员确认 / Operator decision required |
| P1.CKPT: Phase 1 基线物理检查点 | lead / control:plane (control) | Human Approval Token | Phase 1 Git Baseline SHA | P1.GATE (dep) | FR-01: echo Verification gate passed | — |
| P2.T1: SpecParser &amp; PM Decomposer | worker / native-api (agent) | Phase 1 Git Baseline SHA | SpecParser &amp; PM Decomposer Diff | P1.CKPT (dep) | FR-01: echo Verification gate passed; FR-02: echo Verification gate passed; FR-05: echo Verification gate passed | — |
| P2.T2: Orchestrator &amp; Certifier | worker / native-api (agent) | Phase 1 Git Baseline SHA | Orchestrator &amp; Certifier Diff | P1.CKPT (dep) | FR-01: echo Verification gate passed; FR-03: echo Verification gate passed | — |
| P2.T3: SQLite Persistence &amp; Governance | worker / native-api (agent) | Phase 1 Git Baseline SHA | SQLite Persistence &amp; Governance Diff | P1.CKPT (dep) | FR-01: echo Verification gate passed; FR-04: echo Verification gate passed | — |
| P2.D1: Execution Profile Router | lead / control:plane (control) | Primary Slice Output | Routing Decision (standard &#124; extended) | P2.T1 (dep) | FR-01: echo Verification gate passed | — |
| P2.STD: Standard Integration &amp; Docs | worker / native-api (agent) | Primary Slice Output | Standard Integration Diff | P2.D1 (pass: standard) | FR-01: echo Verification gate passed | — |
| P2.EXT: Extended Contract &amp; Stress Pass | evaluator / native-api (agent) | Primary Slice Output | Extended Verification Notes | P2.D1 (pass: extended) | FR-05: echo Verification gate passed | — |
| P2.JOIN: Phase 2 Join Barrier | lead / control:plane (control) | All Phase 2 Active Branch Artifacts | Unified Ready-to-Verify Snapshot | P2.T2 (dep); P2.T3 (dep); P2.STD (dep); P2.EXT (dep) | FR-01: echo Verification gate passed; FR-02: echo Verification gate passed; FR-03: echo Verification gate passed; FR-04: echo Verification gate passed; FR-05: echo Verification gate passed | — |
| P2.CKPT: Phase 2 集成物理检查点 | evaluator / control:plane (control) | Unified Ready-to-Verify Snapshot | Phase 2 Integrated Git Commit SHA | P2.JOIN (dep) | FR-01: echo Verification gate passed; FR-02: echo Verification gate passed; FR-03: echo Verification gate passed; FR-04: echo Verification gate passed; FR-05: echo Verification gate passed | — |
| P3.GATE: Deterministic Shell Gate | evaluator / tool:shell (tool) | Phase 2 Integrated Git Commit SHA | Gate Exit Code &amp; Logs | P2.CKPT (dep); P3.RST (loop) | echo Verification gate passed | — |
| P3.SC: Diff, AC &amp; DDD Drift Check | evaluator / tool:shell (tool) | Gate Exit Code &amp; Logs | Diff &amp; DDD Evidence Manifest | P3.GATE (pass) | 节点完成记录 / Node completion evidence | — |
| P3.QA: Independent QA Audit | evaluator / native-api (agent) | Diff &amp; DDD Evidence Manifest | Fail-Closed JSON Audit Verdict | P3.SC (dep) | 节点完成记录 / Node completion evidence | — |
| P3.CKPT: Physical Git Checkpoint | evaluator / control:plane (control) | Pass Audit Verdict | Git Commit SHA &amp; Tag | P3.QA (pass) | 节点完成记录 / Node completion evidence | — |
| P3.RST: Bounded Rescue Rewind | evaluator / control:plane (control) | Fail Audit / Gate Error | Rescue Branch Ref &amp; Re-armed Frontier | P3.GATE (fail); P3.QA (fail) | 节点完成记录 / Node completion evidence | — |
| DONE: Certified Release Complete | lead / control:plane (control) | Git Commit SHA &amp; Tag | Implemented &amp; Tested Source Changes + Verification &amp; Audit Bundle | P3.CKPT (dep) | 节点完成记录 / Node completion evidence | — |

## 6. 执行顺序与条件 / Execution order & conditions

同一批可并行，受资源槽位约束。pass/fail 按结果选择，loop 为有界返工，不是普通前置依赖。
Nodes in a batch may run concurrently within resource limits. Pass/fail edges are conditional; loop edges are bounded rework.

1. START (lead / control:plane)
2. P1.T1 (lead / native-api)
3. P1.GATE (lead / human:reviewer)
4. P1.CKPT (lead / control:plane)
5. P2.T1 (worker / native-api) · P2.T2 (worker / native-api) · P2.T3 (worker / native-api)
6. P2.D1 (lead / control:plane)
7. P2.STD (worker / native-api) · P2.EXT (evaluator / native-api)
8. P2.JOIN (lead / control:plane)
9. P2.CKPT (evaluator / control:plane)
10. P3.GATE (evaluator / tool:shell)
11. P3.SC (evaluator / tool:shell)
12. P3.QA (evaluator / native-api)
13. P3.CKPT (evaluator / control:plane) · P3.RST (evaluator / control:plane)
14. DONE (lead / control:plane)

## 7. 人工门禁与验收 / Human gates & acceptance

- P1.GATE: Human Contract & Plan Sign-Off — Verified Shared Contracts
- AC-01: `echo Typecheck and unit verification gate passed`; command: echo Typecheck and unit verification gate passed
- AC-02: Every functional requirement maps to at least one Twin-Graph task node and appears in exported WBS Markdown.; command: echo Verification gate passed
- AC-03: DDD terminology checker flags forbidden aliases when strict DDD check is enabled.; command: echo Verification gate passed

无模型时的合成执行与 echo 命令仅验证编排机制；业务交付须配置真实执行能力、项目测试和验收证据。
Synthetic execution and echo commands only verify orchestration. Product delivery requires real executors, project tests and acceptance evidence.
